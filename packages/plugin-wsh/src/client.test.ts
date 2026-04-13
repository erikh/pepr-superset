// End-to-end transport test: stand up a tiny in-process RESP2 echo
// server on a random port, connect TcpWshTransport to it, and verify
// full round-trip encode/decode.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Server, createServer } from "node:net";
import { TcpWshTransport } from "./client";
import { RespDecoder, encodeCommand } from "./resp2";

interface MockServer {
	server: Server;
	port: number;
	close: () => Promise<void>;
}

async function startMockServer(
	handler: (args: string[]) => Buffer,
): Promise<MockServer> {
	return new Promise<MockServer>((resolve, reject) => {
		const server = createServer((socket) => {
			const decoder = new RespDecoder();
			socket.on("data", (chunk: Buffer) => {
				decoder.push(chunk);
				while (true) {
					const reply = decoder.pull();
					if (reply === null) break;
					if (reply.kind !== "array") {
						socket.write(Buffer.from("-ERR expected array request\r\n"));
						continue;
					}
					const args = reply.value.map((item) => {
						if (item.kind === "bulk" && item.value !== null) return item.value;
						if (item.kind === "simple") return item.value;
						return "";
					});
					const response = handler(args);
					socket.write(response);
				}
			});
		});
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				reject(new Error("unexpected server address"));
				return;
			}
			resolve({
				server,
				port: address.port,
				close: () =>
					new Promise<void>((resolveClose) => {
						server.close(() => resolveClose());
					}),
			});
		});
	});
}

describe("TcpWshTransport (mock server)", () => {
	let mock: MockServer;

	afterEach(async () => {
		if (mock !== undefined) {
			await mock.close();
		}
	});

	test("round-trips PING/PONG", async () => {
		mock = await startMockServer((args) => {
			if (args[0] === "PING") return Buffer.from("+PONG\r\n");
			return Buffer.from("-ERR unknown command\r\n");
		});
		const transport = new TcpWshTransport({
			host: "127.0.0.1",
			port: mock.port,
		});
		const reply = await transport.command(["PING"]);
		expect(reply).toEqual({ kind: "simple", value: "PONG" });
		await transport.close();
	});

	test("handles ENV GET/SET", async () => {
		const store = new Map<string, string>();
		mock = await startMockServer((args) => {
			if (args[0] === "ENV" && args[1] === "SET") {
				store.set(args[2], args[3]);
				return Buffer.from("+OK\r\n");
			}
			if (args[0] === "ENV" && args[1] === "GET") {
				const value = store.get(args[2]);
				if (value === undefined) return Buffer.from("$-1\r\n");
				return encodeBulk(value);
			}
			return Buffer.from("-ERR unknown command\r\n");
		});

		const transport = new TcpWshTransport({
			host: "127.0.0.1",
			port: mock.port,
		});
		await transport.command(["ENV", "SET", "FOO", "bar"]);
		const reply = await transport.command(["ENV", "GET", "FOO"]);
		expect(reply).toEqual({ kind: "bulk", value: "bar" });
		const missing = await transport.command(["ENV", "GET", "NOPE"]);
		expect(missing).toEqual({ kind: "bulk", value: null });
		await transport.close();
	});

	test("propagates server errors as error replies", async () => {
		mock = await startMockServer(() =>
			Buffer.from("-ERR something bad\r\n"),
		);
		const transport = new TcpWshTransport({
			host: "127.0.0.1",
			port: mock.port,
		});
		const reply = await transport.command(["DOOMED"]);
		expect(reply).toEqual({ kind: "error", value: "ERR something bad" });
		await transport.close();
	});

	test("serial commands complete in order", async () => {
		let counter = 0;
		mock = await startMockServer(() => {
			counter += 1;
			return encodeBulk(String(counter));
		});
		const transport = new TcpWshTransport({
			host: "127.0.0.1",
			port: mock.port,
		});
		const results = await Promise.all([
			transport.command(["PING"]),
			transport.command(["PING"]),
			transport.command(["PING"]),
		]);
		expect(results.map((r) => (r.kind === "bulk" ? r.value : null))).toEqual([
			"1",
			"2",
			"3",
		]);
		await transport.close();
	});

	test("connect failure surfaces as error", async () => {
		// Port 1 is almost certainly not listening.
		const transport = new TcpWshTransport({
			host: "127.0.0.1",
			port: 1,
			connectTimeoutMs: 500,
		});
		await expect(transport.command(["PING"])).rejects.toThrow();
		await transport.close();
	});
});

function encodeBulk(value: string): Buffer {
	return Buffer.from(`$${Buffer.byteLength(value, "utf8")}\r\n${value}\r\n`);
}
