// Default `pty:spawn` hook handler for local workspaces.
//
// Wraps the existing terminal-host daemon path (TerminalHostClient) in a
// PtyHandle so that every pane creation — local or plugin-backed — flows
// through a single `registry.dispatch("pty:spawn", args)` call. A plugin
// that declares its own transport overrides this default for its workspaces;
// a plugin that wants to observe local PTY activity can wrap the returned
// handle by calling `next(args)` first and composing on top of it.
//
// Event plumbing: a single client listener dispatches `data` / `exit`
// events to the DaemonPtyHandle whose `paneId` matches the daemon
// `sessionId`. Multiple handles share one client subscription, so the
// client's EventEmitter doesn't grow listeners per-pane.

import type {
	HookArgs,
	HookHandler,
	PtyHandle,
} from "@pepr-ai/superset-plugin-api";
import { getDefaultShell } from "main/lib/terminal/env";
import {
	getTerminalHostClient,
	type TerminalHostClient,
} from "main/lib/terminal-host/client";
import type { CreateOrAttachResponse } from "main/lib/terminal-host/types";

type PtySpawnArgs = HookArgs<"pty:spawn">;

const TERMINATING_SIGNALS: ReadonlySet<string> = new Set([
	"SIGTERM",
	"SIGKILL",
	"SIGHUP",
]);

const handleRegistry = new Map<string, DaemonPtyHandle>();
let wiredClients = new Set<TerminalHostClient>();

function ensureClientEventsWired(client: TerminalHostClient): void {
	if (wiredClients.has(client)) return;
	wiredClients.add(client);

	client.on("data", (sessionId: string, data: string) => {
		const handle = handleRegistry.get(sessionId);
		if (handle !== undefined) {
			handle._dispatchData(data);
		}
	});
	client.on("exit", (sessionId: string, exitCode: number, signal?: number) => {
		const handle = handleRegistry.get(sessionId);
		if (handle !== undefined) {
			handleRegistry.delete(sessionId);
			handle._dispatchExit(exitCode, signal);
		}
	});
}

/**
 * PtyHandle backed by the local terminal-host daemon. Implements the
 * plugin API contract by routing `write` / `resize` / `kill` to the
 * shared TerminalHostClient and fanning `data` / `exit` events through
 * a single per-process subscription keyed by `paneId` (session id).
 */
export class DaemonPtyHandle implements PtyHandle {
	public readonly pid: number;
	public readonly response: CreateOrAttachResponse;

	private readonly dataCallbacks: Array<(data: string) => void> = [];
	private readonly exitCallbacks: Array<
		(event: { exitCode: number; signal?: number }) => void
	> = [];
	private exited = false;
	private exitEvent: { exitCode: number; signal?: number } = { exitCode: 0 };

	constructor(
		private readonly client: TerminalHostClient,
		private readonly paneId: string,
		response: CreateOrAttachResponse,
	) {
		this.response = response;
		this.pid = response.pid ?? -1;
		ensureClientEventsWired(client);
		handleRegistry.set(paneId, this);
	}

	/** @internal — fired by the module-level client dispatcher. */
	_dispatchData(data: string): void {
		for (const cb of this.dataCallbacks) {
			try {
				cb(data);
			} catch (error) {
				console.warn("[DaemonPtyHandle] data callback threw:", error);
			}
		}
	}

	/** @internal — fired by the module-level client dispatcher. */
	_dispatchExit(exitCode: number, signal?: number): void {
		if (this.exited) return;
		this.exited = true;
		this.exitEvent = { exitCode, signal };
		for (const cb of this.exitCallbacks) {
			try {
				cb(this.exitEvent);
			} catch (error) {
				console.warn("[DaemonPtyHandle] exit callback threw:", error);
			}
		}
	}

	write(data: string | Buffer): void {
		const payload = typeof data === "string" ? data : data.toString("utf8");
		this.client.writeNoAck({ sessionId: this.paneId, data: payload });
	}

	async resize(cols: number, rows: number): Promise<void> {
		try {
			await this.client.resize({ sessionId: this.paneId, cols, rows });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.toLowerCase().includes("not found")) {
				return;
			}
			throw error;
		}
	}

	async kill(signal?: NodeJS.Signals | number): Promise<void> {
		const sigName =
			typeof signal === "number" || signal === undefined
				? "SIGTERM"
				: String(signal);

		if (TERMINATING_SIGNALS.has(sigName)) {
			try {
				await this.client.kill({ sessionId: this.paneId });
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (message.toLowerCase().includes("not found")) {
					return;
				}
				throw error;
			}
			return;
		}

		try {
			await this.client.signal({ sessionId: this.paneId, signal: sigName });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.toLowerCase().includes("not found")) {
				return;
			}
			throw error;
		}
	}

	onData(callback: (data: string) => void): void {
		this.dataCallbacks.push(callback);
	}

	onExit(
		callback: (event: { exitCode: number; signal?: number }) => void,
	): void {
		if (this.exited) {
			try {
				callback(this.exitEvent);
			} catch (error) {
				console.warn("[DaemonPtyHandle] exit callback threw:", error);
			}
			return;
		}
		this.exitCallbacks.push(callback);
	}
}

/**
 * Default `pty:spawn` handler. Calls `TerminalHostClient.createOrAttach`
 * with the session params encoded in the hook args' `options` and
 * returns a DaemonPtyHandle that owns subsequent operations on the
 * session.
 *
 * Required options: `paneId`. Terminal-host metadata (tabId,
 * workspaceName/Path, rootPath) is pulled from `options.env`
 * (SUPERSET_TAB_ID, SUPERSET_WORKSPACE_NAME, SUPERSET_WORKSPACE_PATH,
 * SUPERSET_ROOT_PATH) which `buildTerminalEnv` already populates.
 */
export async function spawnLocalPtyViaTerminalHost(
	args: PtySpawnArgs,
): Promise<PtyHandle> {
	const paneId = args.options.paneId;
	if (typeof paneId !== "string" || paneId.length === 0) {
		throw new Error("pty:spawn (local default): options.paneId is required");
	}

	const env: Record<string, string> = args.options.env ?? {};
	const client = getTerminalHostClient();
	await client.ensureConnected();

	const tabId = env.SUPERSET_TAB_ID ?? "";
	const workspaceName = env.SUPERSET_WORKSPACE_NAME || undefined;
	const workspacePath = env.SUPERSET_WORKSPACE_PATH || undefined;
	const rootPath = env.SUPERSET_ROOT_PATH || undefined;
	const shell = getDefaultShell();
	const hasExplicitCommand =
		typeof args.command === "string" &&
		args.command.length > 0 &&
		args.command !== shell;

	const response = await client.createOrAttach({
		sessionId: paneId,
		paneId,
		tabId,
		workspaceId: args.workspace.id,
		workspaceName,
		workspacePath,
		rootPath,
		cols: args.options.cols,
		rows: args.options.rows,
		cwd: args.options.cwd,
		env,
		shell,
		command: hasExplicitCommand ? args.command : undefined,
	});

	return new DaemonPtyHandle(client, paneId, response);
}

/** Typed handle registration for defaults.ts. */
export const localPtySpawnDefault: (args: PtySpawnArgs) => Promise<PtyHandle> =
	spawnLocalPtyViaTerminalHost;

/** Hook-handler wrapper (for cases that want the `(args, next)` shape). */
export function makeLocalPtySpawnHandler(): HookHandler<"pty:spawn"> {
	return async (args, _next) => spawnLocalPtyViaTerminalHost(args);
}

/** Test-only helper: clears the per-process handle registry and the
 *  set of wired clients, so each test can start from a clean slate. */
export function resetHandleRegistryForTest(): void {
	handleRegistry.clear();
	wiredClients = new Set<TerminalHostClient>();
}
