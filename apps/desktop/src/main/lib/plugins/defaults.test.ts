// Verifies that the built-in `pty:spawn` default is wired to the local
// terminal-host daemon and that `registry.dispatch("pty:spawn", ...)`
// returns a PtyHandle that routes write/resize/kill through the fake
// client. The real TerminalHostClient is never instantiated — we stub
// `getTerminalHostClient` at the module boundary and return a fake
// with the same surface area.

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { PtyHandle, WorkspaceContext } from "@pepr-ai/superset-plugin-api";
import type { CreateOrAttachResponse } from "main/lib/terminal-host/types";

// Fake TerminalHostClient that records write/resize/kill/signal calls
// and lets tests emit data/exit events to exercise the handle's event
// plumbing end-to-end.
class FakeTerminalHostClient extends EventEmitter {
	public createOrAttachCalls: unknown[] = [];
	public writes: unknown[] = [];
	public resizes: unknown[] = [];
	public kills: unknown[] = [];
	public signals: unknown[] = [];
	public connected = false;
	public createOrAttachImpl: () => Promise<CreateOrAttachResponse> = async () =>
		({
			isNew: true,
			pid: 1234,
			wasRecovered: false,
			snapshot: {
				snapshotAnsi: "",
				rehydrateSequences: "",
				cwd: null,
				modes: {},
				cols: 80,
				rows: 24,
				scrollbackLines: 0,
			},
		}) as unknown as CreateOrAttachResponse;

	async ensureConnected(): Promise<void> {
		this.connected = true;
	}

	async createOrAttach(request: unknown): Promise<CreateOrAttachResponse> {
		this.createOrAttachCalls.push(request);
		return this.createOrAttachImpl();
	}

	writeNoAck(request: unknown): void {
		this.writes.push(request);
	}

	async resize(request: unknown): Promise<{ success: true }> {
		this.resizes.push(request);
		return { success: true };
	}

	async kill(request: unknown): Promise<{ success: true }> {
		this.kills.push(request);
		return { success: true };
	}

	async signal(request: unknown): Promise<{ success: true }> {
		this.signals.push(request);
		return { success: true };
	}
}

const fakeClient = new FakeTerminalHostClient();

mock.module("main/lib/terminal-host/client", () => ({
	getTerminalHostClient: () => fakeClient,
	disposeTerminalHostClient: () => {},
}));

mock.module("main/lib/terminal/env", () => ({
	getDefaultShell: () => "/bin/bash",
	buildTerminalEnv: () => ({}),
}));

// git.ts is used by the real worktree:* defaults. We do not mock it:
// bun's `mock.module` is process-global, and git.test.ts imports
// real exports from the same module. The worktree:* dispatch tests
// below use plugin-handler short-circuits instead of spying on
// createWorktreeLocal, so the default never has to run.

const { registerBuiltInDefaults } = await import("./defaults");
const { HookRegistry } = await import("./registry");
const { DaemonPtyHandle, resetHandleRegistryForTest } = await import(
	"../terminal-host/spawn-local"
);

const LOCAL_WS: WorkspaceContext = {
	id: "ws-1",
	worktreeId: null,
	transport: "local",
	transportHost: null,
};

describe("built-in pty:spawn default", () => {
	beforeEach(() => {
		fakeClient.createOrAttachCalls = [];
		fakeClient.writes = [];
		fakeClient.resizes = [];
		fakeClient.kills = [];
		fakeClient.signals = [];
		fakeClient.removeAllListeners();
		fakeClient.connected = false;
		resetHandleRegistryForTest();
	});

	test("dispatch returns a DaemonPtyHandle backed by terminal-host client", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const handle = await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: {
				cols: 80,
				rows: 24,
				cwd: "/tmp",
				env: {
					SUPERSET_TAB_ID: "tab-1",
					SUPERSET_WORKSPACE_NAME: "ws-name",
					SUPERSET_WORKSPACE_PATH: "/work",
					SUPERSET_ROOT_PATH: "/work",
				},
				paneId: "pane-1",
			},
		});

		expect(handle).toBeInstanceOf(DaemonPtyHandle);
		expect(handle.pid).toBe(1234);
		expect(fakeClient.connected).toBe(true);
		expect(fakeClient.createOrAttachCalls).toHaveLength(1);
		const req = fakeClient.createOrAttachCalls[0] as {
			sessionId: string;
			paneId: string;
			tabId: string;
			workspaceId: string;
			workspaceName?: string;
		};
		expect(req.sessionId).toBe("pane-1");
		expect(req.paneId).toBe("pane-1");
		expect(req.tabId).toBe("tab-1");
		expect(req.workspaceId).toBe("ws-1");
		expect(req.workspaceName).toBe("ws-name");
	});

	test("default handler requires options.paneId", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		await expect(
			registry.dispatch("pty:spawn", {
				workspace: LOCAL_WS,
				command: "/bin/bash",
				commandArgs: [],
				options: { cols: 80, rows: 24 },
			}),
		).rejects.toThrow(/paneId/);
	});

	test("handle.write delegates to client.writeNoAck", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const handle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-w" },
		})) as PtyHandle;

		handle.write("hello\n");
		handle.write(Buffer.from("world\n"));

		expect(fakeClient.writes).toEqual([
			{ sessionId: "pane-w", data: "hello\n" },
			{ sessionId: "pane-w", data: "world\n" },
		]);
	});

	test("handle.resize delegates to client.resize", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const handle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-r" },
		})) as PtyHandle;

		await handle.resize(120, 40);
		expect(fakeClient.resizes).toEqual([
			{ sessionId: "pane-r", cols: 120, rows: 40 },
		]);
	});

	test("handle.kill routes SIGTERM to client.kill and SIGINT to client.signal", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const termHandle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-k1" },
		})) as PtyHandle;
		await termHandle.kill();
		expect(fakeClient.kills).toEqual([{ sessionId: "pane-k1" }]);

		const intHandle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-k2" },
		})) as PtyHandle;
		await intHandle.kill("SIGINT");
		expect(fakeClient.signals).toEqual([
			{ sessionId: "pane-k2", signal: "SIGINT" },
		]);
	});

	test("handle forwards data events to registered onData callbacks", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const handle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-d" },
		})) as PtyHandle;

		const received: string[] = [];
		handle.onData((chunk) => received.push(chunk));

		fakeClient.emit("data", "pane-d", "hello from daemon");
		fakeClient.emit("data", "other-pane", "should be ignored");
		fakeClient.emit("data", "pane-d", " more output");

		expect(received).toEqual(["hello from daemon", " more output"]);
	});

	test("handle forwards exit events and marks handle as exited", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const handle = (await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-e" },
		})) as PtyHandle;

		type ExitEvent = { exitCode: number; signal?: number };
		const exitRef: { current: ExitEvent | null } = { current: null };
		handle.onExit((event) => {
			exitRef.current = event;
		});

		fakeClient.emit("exit", "pane-e", 42, 15);
		expect(exitRef.current).not.toBeNull();
		expect(exitRef.current?.exitCode).toBe(42);
		expect(exitRef.current?.signal).toBe(15);

		// onExit after exit fires immediately with the captured event.
		const lateRef: { current: ExitEvent | null } = { current: null };
		handle.onExit((event) => {
			lateRef.current = event;
		});
		expect(lateRef.current?.exitCode).toBe(42);
	});

	test("plugin handlers can short-circuit the default", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		const fakeHandle: PtyHandle = {
			pid: 9999,
			write() {},
			resize() {},
			kill() {},
			onData() {},
			onExit() {},
		};
		registry.register("stub-plugin", "pty:spawn", async () => fakeHandle);

		const handle = await registry.dispatch("pty:spawn", {
			workspace: LOCAL_WS,
			command: "/bin/bash",
			commandArgs: [],
			options: { cols: 80, rows: 24, paneId: "pane-p" },
		});

		expect(handle).toBe(fakeHandle);
		expect(fakeClient.createOrAttachCalls).toHaveLength(0);
	});
});

// The fork's createWorktree() / removeWorktree() / etc. wrappers in
// git.ts all dispatch through the registry. These tests verify that
// (a) registerBuiltInDefaults() registers a default for each
// worktree:* hook and (b) dispatch forwards the caller's args through
// the chain. The local impl itself is covered in git.test.ts.
describe("built-in worktree:* defaults", () => {
	test("registers a default for each worktree:* hook", () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		expect(registry.hasDefault("worktree:create")).toBe(true);
		expect(registry.hasDefault("worktree:createFromBranch")).toBe(true);
		expect(registry.hasDefault("worktree:remove")).toBe(true);
		expect(registry.hasDefault("worktree:list")).toBe(true);
	});

	test("worktree:create dispatch forwards args through the chain", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		let pluginSaw: unknown = null;
		registry.register("stub-plugin", "worktree:create", async (args) => {
			pluginSaw = args;
		});

		const args = {
			workspace: LOCAL_WS,
			mainRepoPath: "/repos/main",
			branch: "feat",
			worktreePath: "/repos/feat",
			startPoint: "origin/main",
		};
		const result = await registry.dispatch("worktree:create", args);

		expect(result).toBeUndefined();
		expect(pluginSaw).toEqual(args);
	});

	test("worktree:createFromBranch dispatch forwards args through the chain", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		let pluginSaw: unknown = null;
		registry.register(
			"stub-plugin",
			"worktree:createFromBranch",
			async (args) => {
				pluginSaw = args;
			},
		);

		const args = {
			workspace: LOCAL_WS,
			mainRepoPath: "/repos/main",
			branch: "feat",
			worktreePath: "/repos/feat",
		};
		const result = await registry.dispatch("worktree:createFromBranch", args);

		expect(result).toBeUndefined();
		expect(pluginSaw).toEqual(args);
	});

	test("worktree:remove dispatch forwards args through the chain", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		let pluginSaw: unknown = null;
		registry.register("stub-plugin", "worktree:remove", async (args) => {
			pluginSaw = args;
		});

		const args = {
			workspace: LOCAL_WS,
			mainRepoPath: "/repos/main",
			worktreePath: "/repos/feat",
		};
		const result = await registry.dispatch("worktree:remove", args);

		expect(result).toBeUndefined();
		expect(pluginSaw).toEqual(args);
	});

	test("worktree:list dispatch forwards args and returns handler result", async () => {
		const registry = new HookRegistry();
		registerBuiltInDefaults(registry);

		let pluginSaw: unknown = null;
		registry.register("stub-plugin", "worktree:list", async (args) => {
			pluginSaw = args;
			return [{ path: "/x", branch: "main", isDetached: false, isBare: false }];
		});

		const args = { workspace: LOCAL_WS, mainRepoPath: "/repos/main" };
		const result = await registry.dispatch("worktree:list", args);

		expect(pluginSaw).toEqual(args);
		expect(result).toEqual([
			{ path: "/x", branch: "main", isDetached: false, isBare: false },
		]);
	});
});
