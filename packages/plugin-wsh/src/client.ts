// TCP client for wsh. Connects to a wsh RESP2 endpoint and exchanges
// request/reply frames serially.
//
// The client is deliberately simple:
//   - one connection per client instance
//   - commands are serialized (no pipelining) — good enough for the hook
//     dispatch pattern where each hook call is a single round-trip
//   - queueing ensures concurrent hook dispatches don't interleave

import { Socket, createConnection } from "node:net";
import { RespDecoder, type RespReply, encodeCommand } from "./resp2";

export interface WshTransport {
	command(args: (string | Buffer)[]): Promise<RespReply>;
	close(): Promise<void>;
}

export interface TcpTransportOptions {
	host: string;
	port: number;
	connectTimeoutMs?: number;
	commandTimeoutMs?: number;
}

interface PendingCommand {
	resolve: (reply: RespReply) => void;
	reject: (error: Error) => void;
	timeoutHandle: ReturnType<typeof setTimeout> | null;
}

export class TcpWshTransport implements WshTransport {
	private socket: Socket | null = null;
	private decoder = new RespDecoder();
	private readonly queue: PendingCommand[] = [];
	private connecting: Promise<void> | null = null;
	private closed = false;

	constructor(private readonly options: TcpTransportOptions) {}

	async command(args: (string | Buffer)[]): Promise<RespReply> {
		if (this.closed) {
			throw new Error("transport is closed");
		}
		await this.ensureConnected();
		const socket = this.socket;
		if (socket === null) {
			throw new Error("transport is not connected");
		}
		return new Promise<RespReply>((resolve, reject) => {
			const timeoutMs = this.options.commandTimeoutMs ?? 10_000;
			const pending: PendingCommand = {
				resolve,
				reject,
				timeoutHandle: setTimeout(() => {
					// Remove from queue; assume this command's reply will never come.
					// Subsequent commands can still work if the socket is still healthy.
					const index = this.queue.indexOf(pending);
					if (index >= 0) this.queue.splice(index, 1);
					reject(new Error(`wsh command timed out after ${timeoutMs}ms`));
				}, timeoutMs),
			};
			this.queue.push(pending);
			socket.write(encodeCommand(args));
		});
	}

	async close(): Promise<void> {
		this.closed = true;
		if (this.socket !== null) {
			this.socket.destroy();
			this.socket = null;
		}
		while (this.queue.length > 0) {
			const pending = this.queue.shift();
			if (pending !== undefined) {
				if (pending.timeoutHandle !== null) {
					clearTimeout(pending.timeoutHandle);
				}
				pending.reject(new Error("transport closed"));
			}
		}
	}

	private ensureConnected(): Promise<void> {
		if (this.socket !== null && !this.socket.destroyed) {
			return Promise.resolve();
		}
		if (this.connecting !== null) {
			return this.connecting;
		}
		this.connecting = new Promise<void>((resolve, reject) => {
			const socket = createConnection({
				host: this.options.host,
				port: this.options.port,
			});
			const connectTimeout = setTimeout(() => {
				socket.destroy();
				reject(
					new Error(
						`wsh connect timed out after ${this.options.connectTimeoutMs ?? 5000}ms`,
					),
				);
			}, this.options.connectTimeoutMs ?? 5000);

			socket.once("connect", () => {
				clearTimeout(connectTimeout);
				this.socket = socket;
				this.connecting = null;
				socket.on("data", (chunk: Buffer) => this.handleData(chunk));
				socket.on("error", (error) => this.handleError(error));
				socket.on("close", () => this.handleClose());
				resolve();
			});
			socket.once("error", (error) => {
				clearTimeout(connectTimeout);
				this.connecting = null;
				reject(error);
			});
		});
		return this.connecting;
	}

	private handleData(chunk: Buffer): void {
		this.decoder.push(chunk);
		while (true) {
			let reply: RespReply | null = null;
			try {
				reply = this.decoder.pull();
			} catch (error) {
				this.handleError(error instanceof Error ? error : new Error(String(error)));
				return;
			}
			if (reply === null) break;
			const pending = this.queue.shift();
			if (pending === undefined) {
				// Unsolicited reply. wsh is request/reply only so this is a
				// protocol violation — log and keep going.
				console.warn("[wsh] unsolicited reply:", reply);
				continue;
			}
			if (pending.timeoutHandle !== null) {
				clearTimeout(pending.timeoutHandle);
			}
			pending.resolve(reply);
		}
	}

	private handleError(error: Error): void {
		while (this.queue.length > 0) {
			const pending = this.queue.shift();
			if (pending !== undefined) {
				if (pending.timeoutHandle !== null) {
					clearTimeout(pending.timeoutHandle);
				}
				pending.reject(error);
			}
		}
		if (this.socket !== null) {
			this.socket.destroy();
			this.socket = null;
		}
	}

	private handleClose(): void {
		this.socket = null;
		while (this.queue.length > 0) {
			const pending = this.queue.shift();
			if (pending !== undefined) {
				if (pending.timeoutHandle !== null) {
					clearTimeout(pending.timeoutHandle);
				}
				pending.reject(new Error("wsh connection closed"));
			}
		}
	}
}
