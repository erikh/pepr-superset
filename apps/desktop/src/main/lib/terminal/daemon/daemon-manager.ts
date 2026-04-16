import { EventEmitter } from "node:events";
import type { PtyHandle, WorkspaceContext } from "@pepr-ai/superset-plugin-api";
import { workspaces } from "@superset/local-db";
import { getWorkspaceTerminalContext } from "lib/trpc/routers/terminal/utils/workspace-terminal-context";
import { track } from "main/lib/analytics";
import { appState } from "main/lib/app-state";
import { localDb } from "main/lib/local-db";
import { getRegistry } from "main/lib/plugins/registry";
import { HistoryReader, truncateUtf8ToLastBytes } from "../../terminal-history";
import {
	disposeTerminalHostClient,
	getTerminalHostClient,
	type TerminalHostClient,
} from "../../terminal-host/client";
import { DaemonPtyHandle } from "../../terminal-host/spawn-local";
import type {
	CreateOrAttachResponse,
	ListSessionsResponse,
} from "../../terminal-host/types";
import { raceWithAbort, throwIfAborted } from "../abort";
import { buildTerminalEnv, getDefaultShell } from "../env";
import { TerminalKilledError } from "../errors";
import { portManager } from "../port-manager";
import type { CreateSessionParams, SessionResult } from "../types";
import {
	CREATE_OR_ATTACH_CONCURRENCY,
	DEBUG_TERMINAL,
	MAX_KILLED_SESSION_TOMBSTONES,
	MAX_SCROLLBACK_BYTES,
	SESSION_CLEANUP_DELAY_MS,
} from "./constants";
import { HistoryManager } from "./history-manager";
import { PrioritySemaphore } from "./priority-semaphore";
import type { ColdRestoreInfo, SessionInfo } from "./types";

interface PendingCreateOrAttach {
	requestId: string;
	joinPending: boolean;
	abortController: AbortController;
	promise: Promise<SessionResult>;
}

export class DaemonTerminalManager extends EventEmitter {
	private client!: TerminalHostClient;
	private sessions = new Map<string, SessionInfo>();
	private pendingSessions = new Map<string, PendingCreateOrAttach>();
	private killedSessionTombstones = new Map<string, number>();
	private createOrAttachLimiter = new PrioritySemaphore(
		CREATE_OR_ATTACH_CONCURRENCY,
	);
	private daemonAliveSessionIds = new Set<string>();
	private daemonSessionIdsHydrated = false;

	// Panes whose PTY is served by a plugin's `pty:spawn` handler instead
	// of the local terminal-host daemon. write/resize/kill route through
	// the PtyHandle; data/exit events are re-emitted on this manager's
	// EventEmitter so the existing `terminal.stream` subscription works
	// unchanged.
	private pluginSessions = new Map<string, PtyHandle>();

	private historyManager = new HistoryManager();

	private coldRestoreInfo = new Map<string, ColdRestoreInfo>();
	private cleanupTimeouts = new Map<string, NodeJS.Timeout>();

	constructor() {
		super();
		this.initializeClient();
	}

	private recordKilledSession(paneId: string): void {
		this.killedSessionTombstones.delete(paneId);
		this.killedSessionTombstones.set(paneId, Date.now());
		if (this.killedSessionTombstones.size > MAX_KILLED_SESSION_TOMBSTONES) {
			const oldest = this.killedSessionTombstones.keys().next().value;
			if (oldest) {
				this.killedSessionTombstones.delete(oldest);
			}
		}

		const session = this.sessions.get(paneId);
		if (session) {
			session.exitReason = "killed";
			session.killedByUserAt = Date.now();
		}
	}

	private isSessionKilled(paneId: string): boolean {
		return this.killedSessionTombstones.has(paneId);
	}

	private clearKilledSession(paneId: string): void {
		this.killedSessionTombstones.delete(paneId);
	}

	private initializeClient(): void {
		this.client = getTerminalHostClient();
		this.setupClientEventHandlers();
	}

	private async listExistingDaemonSessions(): Promise<ListSessionsResponse> {
		// `listSessionsIfRunning()` returns null only when no daemon/socket exists.
		// Probe contention and other failures bubble up so callers can choose whether
		// to retry, fall back, or fail closed.
		const response = await this.client.listSessionsIfRunning();
		return response ?? { sessions: [] };
	}

	async reconcileOnStartup(): Promise<void> {
		try {
			const response = await this.listExistingDaemonSessions();
			if (response.sessions.length === 0) {
				this.daemonAliveSessionIds.clear();
				this.daemonSessionIdsHydrated = true;
				return;
			}

			console.log(
				`[DaemonTerminalManager] Found ${response.sessions.length} sessions from previous run`,
			);

			const validWorkspaceIds = new Set(
				localDb
					.select({ id: workspaces.id })
					.from(workspaces)
					.all()
					.map((w) => w.id),
			);

			let orphanedCount = 0;
			for (const session of response.sessions) {
				if (!validWorkspaceIds.has(session.workspaceId)) {
					console.log(
						`[DaemonTerminalManager] Killing orphaned session ${session.sessionId} (workspace deleted)`,
					);
					await this.client.kill({ sessionId: session.sessionId });
					orphanedCount++;
				}
			}

			// Cache the daemon session inventory so createOrAttach can fast-path
			// existing sessions without touching disk (cold restore check only
			// applies when the daemon does not have a session).
			const preservedSessions = response.sessions.filter(
				(session) =>
					validWorkspaceIds.has(session.workspaceId) && session.isAlive,
			);
			this.daemonAliveSessionIds = new Set(
				preservedSessions.map((session) => session.sessionId),
			);
			this.daemonSessionIdsHydrated = true;

			// Enable port scanning before user opens terminal tabs
			for (const session of preservedSessions) {
				portManager.upsertDaemonSession(
					session.paneId,
					session.workspaceId,
					session.pid,
				);
			}

			const preservedCount = response.sessions.length - orphanedCount;
			if (preservedCount > 0) {
				console.log(
					`[DaemonTerminalManager] Preserving ${preservedCount} sessions for reattach`,
				);
			}
		} catch (error) {
			console.warn(
				"[DaemonTerminalManager] Failed to reconcile sessions:",
				error,
			);
		}
	}

	private async ensureDaemonSessionIdsHydrated(): Promise<void> {
		if (this.daemonSessionIdsHydrated) return;

		try {
			const response = await this.listExistingDaemonSessions();
			this.daemonAliveSessionIds = new Set(
				response.sessions.filter((s) => s.isAlive).map((s) => s.sessionId),
			);
			this.daemonSessionIdsHydrated = true;
		} catch (error) {
			console.warn(
				"[DaemonTerminalManager] Failed to list daemon sessions:",
				error,
			);
		}
	}

	private setupClientEventHandlers(): void {
		// Daemon-side bookkeeping for incoming data. The actual
		// `data:${paneId}` emission is wired through the DaemonPtyHandle
		// returned by the `pty:spawn` default handler, so local and
		// plugin-backed panes use the same per-handle event path.
		this.client.on("data", (sessionId: string, data: string) => {
			const paneId = sessionId;
			if (DEBUG_TERMINAL) {
				const listenerCount = this.listenerCount(`data:${paneId}`);
				console.log(
					`[DaemonTerminalManager] Received data from daemon: paneId=${paneId}, bytes=${data.length}, listeners=${listenerCount}`,
				);
			}

			portManager.checkOutputForHint(data, paneId);
			this.historyManager.writeToHistory(paneId, data, () =>
				this.sessions.get(paneId),
			);
		});

		// Daemon-side bookkeeping for exit. History flush and daemon
		// session tracking stay here; the `exit:${paneId}` / `terminalExit`
		// emission is wired via the handle's onExit callback.
		this.client.on(
			"exit",
			(sessionId: string, exitCode: number, _signal?: number) => {
				const paneId = sessionId;
				this.daemonAliveSessionIds.delete(paneId);
				portManager.unregisterDaemonSession(paneId);
				this.historyManager.closeHistoryWriter(paneId, exitCode);
			},
		);

		this.client.on("disconnected", () => {
			console.warn("[DaemonTerminalManager] Disconnected from daemon");
			const activeSessionCount = Array.from(this.sessions.values()).filter(
				(s) => s.isAlive,
			).length;
			track("terminal_daemon_disconnected", {
				active_session_count: activeSessionCount,
			});
			this.daemonAliveSessionIds.clear();
			this.daemonSessionIdsHydrated = false;
			for (const [paneId, session] of this.sessions.entries()) {
				if (session.isAlive) {
					this.emit(
						`disconnect:${paneId}`,
						"Connection to terminal daemon lost",
					);
				}
			}
		});

		this.client.on("error", (error: Error) => {
			console.error("[DaemonTerminalManager] Client error:", error.message);
			this.daemonAliveSessionIds.clear();
			this.daemonSessionIdsHydrated = false;
			for (const [paneId, session] of this.sessions.entries()) {
				if (session.isAlive) {
					this.emit(`disconnect:${paneId}`, error.message);
				}
			}
		});

		this.client.on(
			"terminalError",
			(sessionId: string, error: string, code?: string) => {
				const paneId = sessionId;
				console.error(
					`[DaemonTerminalManager] Terminal error for ${paneId}: ${code ?? "UNKNOWN"}: ${error}`,
				);

				if (error.includes("Session not found")) {
					this.daemonAliveSessionIds.delete(paneId);
					const session = this.sessions.get(paneId);
					if (session) {
						session.isAlive = false;
					}
					console.log(
						`[DaemonTerminalManager] Session ${paneId} lost - will trigger cold restore on next attach`,
					);
				}

				this.emit(`error:${paneId}`, { error, code });
			},
		);
	}

	async createOrAttach(params: CreateSessionParams): Promise<SessionResult> {
		const { paneId } = params;

		if (this.isSessionKilled(paneId)) {
			if (params.allowKilled) {
				this.clearKilledSession(paneId);
			} else {
				throw new TerminalKilledError();
			}
		}

		const requestId = params.requestId ?? `${paneId}:${Date.now()}`;
		const joinPending = params.joinPending ?? false;
		const pending = this.pendingSessions.get(paneId);
		if (pending) {
			if (
				pending.requestId === requestId ||
				joinPending ||
				pending.joinPending
			) {
				return pending.promise;
			}
			pending.abortController.abort();
			this.pendingSessions.delete(paneId);
		}

		const abortController = new AbortController();
		const promise = this.doCreateOrAttach(
			{ ...params, requestId },
			abortController.signal,
		);
		const entry: PendingCreateOrAttach = {
			requestId,
			joinPending,
			abortController,
			promise,
		};
		this.pendingSessions.set(paneId, entry);

		try {
			return await entry.promise;
		} finally {
			if (this.pendingSessions.get(paneId) === entry) {
				this.pendingSessions.delete(paneId);
			}
		}
	}

	cancelCreateOrAttach(params: { paneId: string; requestId: string }): void {
		const pending = this.pendingSessions.get(params.paneId);
		if (!pending || pending.requestId !== params.requestId) {
			return;
		}
		pending.abortController.abort();
		if (this.pendingSessions.get(params.paneId) === pending) {
			this.pendingSessions.delete(params.paneId);
		}
	}

	async listDaemonSessions(): Promise<ListSessionsResponse> {
		const response = await this.listExistingDaemonSessions();
		this.daemonAliveSessionIds = new Set(
			response.sessions.filter((s) => s.isAlive).map((s) => s.sessionId),
		);
		this.daemonSessionIdsHydrated = true;
		return response;
	}

	private async doCreateOrAttach(
		params: CreateSessionParams,
		signal: AbortSignal,
	): Promise<SessionResult> {
		const releaseCreateOrAttach = await this.createOrAttachLimiter.acquire(
			this.getCreateOrAttachPriority(params),
			signal,
		);
		const {
			paneId,
			tabId,
			workspaceId,
			workspaceName,
			workspacePath,
			rootPath,
			cwd,
			cols = 80,
			rows = 24,
			command,
			skipColdRestore,
			themeType,
		} = params;

		try {
			throwIfAborted(signal);

			// Build the full WorkspaceContext once; passed into the hook
			// args so plugins can self-select on `workspace.transport`.
			const wsCtx = workspaceId
				? getWorkspaceTerminalContext(workspaceId)
				: null;
			const wsTransport = wsCtx?.workspace?.transport ?? "local";
			const wsTransportHost = wsCtx?.workspace?.transportHost ?? null;
			const wsWorktreeId = wsCtx?.workspace?.worktreeId ?? null;
			const workspaceContext: WorkspaceContext = {
				id: workspaceId,
				worktreeId: wsWorktreeId,
				transport: wsTransport,
				transportHost: wsTransportHost,
			};
			const isLocalTransport = wsTransport === "local";

			// Cold restore and history-based reconnection only apply to
			// local (terminal-host daemon) sessions. Plugin-backed panes
			// rely on server-side state (e.g. a tmux session on a remote
			// host) for reconnection and skip these branches entirely.
			if (isLocalTransport) {
				if (!skipColdRestore) {
					const stickyRestore = this.coldRestoreInfo.get(paneId);
					if (stickyRestore) {
						throwIfAborted(signal);
						return {
							isNew: false,
							scrollback: stickyRestore.scrollback,
							wasRecovered: true,
							isColdRestore: true,
							previousCwd: stickyRestore.previousCwd,
							snapshot: {
								snapshotAnsi: stickyRestore.scrollback,
								rehydrateSequences: "",
								cwd: stickyRestore.previousCwd || null,
								modes: {},
								cols: stickyRestore.cols,
								rows: stickyRestore.rows,
								scrollbackLines: 0,
							},
						};
					}
				}

				if (skipColdRestore) {
					this.coldRestoreInfo.delete(paneId);
				}

				await this.ensureDaemonSessionIdsHydrated();
				throwIfAborted(signal);
				const daemonHasSession = this.daemonAliveSessionIds.has(paneId);

				if (!daemonHasSession && !skipColdRestore) {
					const coldRestoreResult = await this.attemptColdRestore({
						paneId,
						workspaceId,
						cols,
						rows,
					});
					if (coldRestoreResult) {
						throwIfAborted(signal);
						return coldRestoreResult;
					}
				}

				if (!daemonHasSession && skipColdRestore) {
					await this.historyManager.cleanupHistory(paneId, workspaceId);
					throwIfAborted(signal);
				}
			}

			// Dispose any prior plugin-owned PtyHandle for this pane so a
			// reconnect gets a fresh transport channel. The underlying
			// server-side session (tmux, daemon PTY, etc.) survives and
			// is reattached by the fresh dispatch.
			const previousHandle = this.pluginSessions.get(paneId);
			if (previousHandle !== undefined) {
				try {
					await Promise.resolve(previousHandle.kill("SIGHUP"));
				} catch (error) {
					console.warn(
						`[DaemonTerminalManager] Failed to close previous PTY handle for ${paneId}:`,
						error,
					);
				}
				this.pluginSessions.delete(paneId);
			}

			const shell = getDefaultShell();
			const env = buildTerminalEnv({
				shell,
				paneId,
				tabId,
				workspaceId,
				workspaceName,
				workspacePath,
				rootPath,
				themeType,
			});

			if (DEBUG_TERMINAL) {
				console.log(
					"[DaemonTerminalManager] Dispatching pty:spawn via registry:",
					{
						paneId,
						transport: wsTransport,
						shell,
						cwd,
						cols,
						rows,
					},
				);
			}

			// Dispatch `pty:spawn` through the plugin registry. For local
			// workspaces the built-in default handler
			// (`spawnLocalPtyViaTerminalHost`) runs and drives the existing
			// terminal-host daemon. For non-local transports a plugin's
			// handler takes over and returns its own PtyHandle.
			//
			// Abort handling: we can't pass `signal` through the registry
			// contract, so instead we listen for abort and issue a
			// best-effort `cancelCreateOrAttach` to the daemon using the
			// same `requestId`. Non-local plugins don't honour this
			// (they have no cancel protocol yet), but the render-side
			// attach mutation still rejects promptly because dispatch
			// races with `raceWithAbort`.
			const cancelDaemonRequest = () => {
				if (!params.requestId) return;
				void this.client
					.cancelCreateOrAttach({
						sessionId: paneId,
						requestId: params.requestId,
					})
					.catch((error) => {
						console.warn(
							`[DaemonTerminalManager] Failed to cancel createOrAttach for ${paneId}:`,
							error,
						);
					});
			};
			signal.addEventListener("abort", cancelDaemonRequest, { once: true });
			throwIfAborted(signal);

			let handle: PtyHandle;
			try {
				const dispatchPromise = getRegistry().dispatch("pty:spawn", {
					workspace: workspaceContext,
					command: command ?? shell,
					commandArgs: [],
					options: {
						cols,
						rows,
						cwd,
						env,
						paneId,
					},
				});
				handle = await raceWithAbort(dispatchPromise, signal);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.error(
					`[DaemonTerminalManager] pty:spawn dispatch failed for ${paneId}:`,
					error,
				);
				this.emit(`error:${paneId}`, {
					error: message,
					code: isLocalTransport ? "PTY_SPAWN_FAILED" : "PLUGIN_SPAWN_FAILED",
				});
				throw error instanceof Error ? error : new Error(message);
			} finally {
				signal.removeEventListener("abort", cancelDaemonRequest);
			}
			throwIfAborted(signal);

			this.pluginSessions.set(paneId, handle);

			// Wire data/exit events uniformly through the handle so local
			// and plugin-backed panes use the same emitter contract.
			handle.onData((data) => {
				const session = this.sessions.get(paneId);
				if (session) {
					session.lastActive = Date.now();
				}
				this.emit(`data:${paneId}`, data);
			});

			handle.onExit(({ exitCode, signal: exitSignal }) => {
				this.pluginSessions.delete(paneId);
				const session = this.sessions.get(paneId);
				const reason =
					session?.exitReason ??
					(this.isSessionKilled(paneId) ? "killed" : "exited");
				if (session) {
					session.isAlive = false;
					session.pid = null;
					session.exitReason = reason;
				}
				this.emit(`exit:${paneId}`, exitCode ?? 0, exitSignal, reason);
				this.emit("terminalExit", {
					paneId,
					exitCode: exitCode ?? 0,
					signal: exitSignal,
					reason,
				});

				const timeoutId = setTimeout(() => {
					this.sessions.delete(paneId);
					this.cleanupTimeouts.delete(paneId);
				}, SESSION_CLEANUP_DELAY_MS);
				timeoutId.unref();
				this.cleanupTimeouts.set(paneId, timeoutId);
			});

			// For the local default handler, pull session bookkeeping
			// from the underlying CreateOrAttachResponse (snapshot,
			// scrollback, cwd) so the renderer can rehydrate. Plugin-
			// backed sessions don't have a snapshot — they start fresh.
			this.cancelPendingCleanup(paneId);

			if (handle instanceof DaemonPtyHandle) {
				const response: CreateOrAttachResponse = handle.response;
				this.daemonAliveSessionIds.add(paneId);

				const sessionCwd = response.snapshot.cwd || cwd || "";
				const effectiveCols = response.snapshot.cols || cols;
				const effectiveRows = response.snapshot.rows || rows;

				this.sessions.set(paneId, {
					paneId,
					workspaceId,
					isAlive: true,
					lastActive: Date.now(),
					cwd: sessionCwd,
					pid: response.pid,
					cols: effectiveCols,
					rows: effectiveRows,
				});

				portManager.upsertDaemonSession(paneId, workspaceId, response.pid);

				const snapshotAnsi = response.snapshot.snapshotAnsi || "";
				const snapshotAnsiBytes = Buffer.byteLength(snapshotAnsi, "utf8");
				const initialScrollback =
					snapshotAnsiBytes > MAX_SCROLLBACK_BYTES
						? truncateUtf8ToLastBytes(snapshotAnsi, MAX_SCROLLBACK_BYTES)
						: snapshotAnsi;

				if (effectiveCols >= 1 && effectiveRows >= 1) {
					this.historyManager
						.initHistoryWriter({
							paneId,
							workspaceId,
							cwd: sessionCwd,
							cols: effectiveCols,
							rows: effectiveRows,
							initialScrollback,
						})
						.catch((error) => {
							console.error(
								`[DaemonTerminalManager] Failed to init history for ${paneId}:`,
								error,
							);
						});
				} else {
					console.warn(
						`[DaemonTerminalManager] Skipping history init for ${paneId}: invalid dimensions ${effectiveCols}x${effectiveRows}`,
					);
				}

				return {
					isNew: response.isNew,
					scrollback: "",
					wasRecovered: response.wasRecovered,
					snapshot: {
						snapshotAnsi: response.snapshot.snapshotAnsi,
						rehydrateSequences: response.snapshot.rehydrateSequences,
						cwd: response.snapshot.cwd,
						modes: response.snapshot.modes as unknown as Record<
							string,
							boolean
						>,
						cols: response.snapshot.cols,
						rows: response.snapshot.rows,
						scrollbackLines: response.snapshot.scrollbackLines,
						debug: response.snapshot.debug,
					},
				};
			}

			// Plugin-backed handle: no daemon snapshot. Seed the session
			// record with the pane dimensions and return an empty result.
			this.sessions.set(paneId, {
				paneId,
				workspaceId,
				isAlive: true,
				lastActive: Date.now(),
				cwd: cwd ?? "",
				pid: handle.pid,
				cols,
				rows,
			});

			return {
				isNew: true,
				scrollback: "",
				wasRecovered: false,
				snapshot: {
					snapshotAnsi: "",
					rehydrateSequences: "",
					cwd: cwd ?? null,
					modes: {},
					cols,
					rows,
					scrollbackLines: 0,
				},
			};
		} finally {
			releaseCreateOrAttach();
		}
	}

	private async attemptColdRestore({
		paneId,
		workspaceId,
		cols,
		rows,
	}: {
		paneId: string;
		workspaceId: string;
		cols: number;
		rows: number;
	}): Promise<SessionResult | null> {
		const historyReader = new HistoryReader(workspaceId, paneId);
		const metadata = await historyReader.readMetadata();
		const wasUncleanShutdown = !!metadata && !metadata.endedAt;

		if (!wasUncleanShutdown) {
			return null;
		}

		const rawScrollback = await historyReader.readScrollback();
		if (rawScrollback === null) {
			await historyReader.cleanup();
			return null;
		}

		const rawScrollbackBytes = Buffer.byteLength(rawScrollback, "utf8");
		const scrollback =
			rawScrollbackBytes > MAX_SCROLLBACK_BYTES
				? truncateUtf8ToLastBytes(rawScrollback, MAX_SCROLLBACK_BYTES)
				: rawScrollback;
		const scrollbackBytes = Buffer.byteLength(scrollback, "utf8");

		this.coldRestoreInfo.set(paneId, {
			scrollback,
			previousCwd: metadata.cwd,
			cols: metadata.cols || cols,
			rows: metadata.rows || rows,
		});

		track("terminal_cold_restored", {
			workspace_id: workspaceId,
			pane_id: paneId,
			scrollback_bytes: scrollbackBytes,
		});

		return {
			isNew: false,
			scrollback,
			wasRecovered: true,
			isColdRestore: true,
			previousCwd: metadata.cwd,
			snapshot: {
				snapshotAnsi: scrollback,
				rehydrateSequences: "",
				cwd: metadata.cwd,
				modes: {},
				cols: metadata.cols || cols,
				rows: metadata.rows || rows,
				scrollbackLines: 0,
			},
		};
	}

	private getCreateOrAttachPriority(params: CreateSessionParams): number {
		try {
			const tabsState = appState.data?.tabsState;
			const activeTabId = tabsState?.activeTabIds?.[params.workspaceId];
			const focusedPaneId =
				activeTabId && tabsState?.focusedPaneIds?.[activeTabId];

			const isActiveFocusedPane =
				activeTabId === params.tabId && focusedPaneId === params.paneId;

			return isActiveFocusedPane ? 0 : 1;
		} catch {
			return 1;
		}
	}

	write(params: { paneId: string; data: string }): void {
		const { paneId, data } = params;

		const session = this.sessions.get(paneId);
		if (!session || !session.isAlive) {
			throw new Error(`Terminal session ${paneId} not found or not alive`);
		}

		const handle = this.pluginSessions.get(paneId);
		if (handle === undefined) {
			console.warn(
				`[DaemonTerminalManager] No PTY handle for write: paneId=${paneId}`,
			);
			return;
		}

		try {
			const maybePromise = handle.write(data);
			if (maybePromise !== undefined) {
				void Promise.resolve(maybePromise).catch((error) => {
					console.warn(
						`[DaemonTerminalManager] write failed for ${paneId}:`,
						error,
					);
				});
			}
		} catch (error) {
			console.warn(
				`[DaemonTerminalManager] write threw synchronously for ${paneId}:`,
				error,
			);
		}
		session.lastActive = Date.now();
	}

	ackColdRestore(paneId: string): void {
		this.coldRestoreInfo.delete(paneId);
	}

	resize(params: { paneId: string; cols: number; rows: number }): void {
		const { paneId, cols, rows } = params;

		if (
			!Number.isInteger(cols) ||
			!Number.isInteger(rows) ||
			cols <= 0 ||
			rows <= 0
		) {
			console.warn(
				`[DaemonTerminalManager] Invalid resize geometry for ${paneId}: cols=${cols}, rows=${rows}`,
			);
			return;
		}

		const handle = this.pluginSessions.get(paneId);
		if (handle !== undefined) {
			try {
				void Promise.resolve(handle.resize(cols, rows)).catch((error) => {
					console.warn(
						`[DaemonTerminalManager] resize failed for ${paneId}:`,
						error,
					);
				});
			} catch (error) {
				console.warn(
					`[DaemonTerminalManager] resize threw synchronously for ${paneId}:`,
					error,
				);
			}
		}

		const session = this.sessions.get(paneId);
		if (session) {
			session.lastActive = Date.now();
			session.cols = cols;
			session.rows = rows;
		}
	}

	signal(params: { paneId: string; signal?: string }): void {
		const { paneId, signal = "SIGINT" } = params;
		const session = this.sessions.get(paneId);

		if (!session || !session.isAlive) {
			console.warn(
				`Cannot signal terminal ${paneId}: session not found or not alive`,
			);
			return;
		}

		const handle = this.pluginSessions.get(paneId);
		if (handle === undefined) {
			console.warn(
				`[DaemonTerminalManager] No PTY handle for signal ${signal}: paneId=${paneId}`,
			);
			return;
		}

		try {
			void Promise.resolve(handle.kill(signal as NodeJS.Signals)).catch(
				(error) => {
					console.warn(
						`[DaemonTerminalManager] signal ${signal} failed for ${paneId}:`,
						error,
					);
				},
			);
		} catch (error) {
			console.warn(
				`[DaemonTerminalManager] signal ${signal} threw synchronously for ${paneId}:`,
				error,
			);
		}
	}

	async kill(params: {
		paneId: string;
		deleteHistory?: boolean;
	}): Promise<void> {
		const { paneId, deleteHistory = false } = params;
		this.daemonAliveSessionIds.delete(paneId);
		this.recordKilledSession(paneId);

		const session = this.sessions.get(paneId);
		if (session?.isAlive) {
			session.isAlive = false;
			session.pid = null;
		}

		portManager.unregisterDaemonSession(paneId);

		if (deleteHistory && session) {
			await this.historyManager.cleanupHistory(paneId, session.workspaceId);
		} else {
			this.historyManager.closeHistoryWriter(paneId, 0);
		}

		const handle = this.pluginSessions.get(paneId);
		if (handle === undefined) {
			// No handle — session was never registered through the
			// unified dispatch path, or its onExit already fired. The
			// daemon doesn't have anything to clean up that's not
			// already covered by `recordKilledSession` + history flush.
			return;
		}

		this.pluginSessions.delete(paneId);
		try {
			await Promise.resolve(handle.kill("SIGTERM"));
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.toLowerCase().includes("not found")) {
				return;
			}
			console.warn(`[DaemonTerminalManager] kill failed for ${paneId}:`, error);
			// For the local default handler the underlying daemon kill
			// flushes history; plugin handles decide their own cleanup.
			// Don't re-throw: killed-session tombstones + close history
			// already captured the user intent.
		}
	}

	detach(params: { paneId: string }): void {
		const { paneId } = params;

		const session = this.sessions.get(paneId);

		this.client.detach({ sessionId: paneId }).catch((error) => {
			console.error(
				`[DaemonTerminalManager] Detach failed for ${paneId}:`,
				error,
			);
		});

		if (session) {
			session.lastActive = Date.now();
		}
	}

	async clearScrollback(params: { paneId: string }): Promise<void> {
		const { paneId } = params;

		await this.client.clearScrollback({ sessionId: paneId });

		const session = this.sessions.get(paneId);
		if (session) {
			session.lastActive = Date.now();

			const writer = this.historyManager.getHistoryWriter(paneId);
			if (writer) {
				await writer.close().catch((error) => {
					console.warn(
						`[DaemonTerminalManager] Failed to close history writer for ${paneId}:`,
						error,
					);
				});
				try {
					await this.historyManager.initHistoryWriter({
						paneId,
						workspaceId: session.workspaceId,
						cwd: session.cwd,
						cols: session.cols,
						rows: session.rows,
						initialScrollback: undefined,
					});
				} catch (error) {
					console.warn(
						`[DaemonTerminalManager] Failed to reinitialize history writer for ${paneId}:`,
						error,
					);
				}
			}
		}
	}

	async resetHistoryPersistence(): Promise<void> {
		await this.historyManager.resetAll(this.sessions);
	}

	getSession(
		paneId: string,
	): { isAlive: boolean; cwd: string; lastActive: number } | null {
		const session = this.sessions.get(paneId);
		if (!session) {
			return null;
		}

		return {
			isAlive: session.isAlive,
			cwd: session.cwd,
			lastActive: session.lastActive,
		};
	}

	async killByWorkspaceId(
		workspaceId: string,
	): Promise<{ killed: number; failed: number }> {
		const paneIdsToKill = new Set<string>();

		try {
			const response = await this.listExistingDaemonSessions();
			for (const session of response.sessions) {
				if (session.workspaceId === workspaceId && session.isAlive) {
					paneIdsToKill.add(session.paneId);
				}
			}
		} catch (error) {
			console.warn(
				"[DaemonTerminalManager] Failed to query daemon for sessions:",
				error,
			);
			for (const [paneId, session] of this.sessions.entries()) {
				if (session.workspaceId === workspaceId) {
					paneIdsToKill.add(paneId);
				}
			}
		}

		if (paneIdsToKill.size === 0) {
			return { killed: 0, failed: 0 };
		}

		console.log(
			`[DaemonTerminalManager] Killing ${paneIdsToKill.size} sessions for workspace ${workspaceId}`,
		);

		const results = await Promise.allSettled(
			Array.from(paneIdsToKill).map(async (paneId) => {
				this.recordKilledSession(paneId);

				const session = this.sessions.get(paneId);
				if (session?.isAlive) {
					session.isAlive = false;
					session.pid = null;
				}

				portManager.unregisterDaemonSession(paneId);
				await this.historyManager.cleanupHistory(paneId, workspaceId);

				const handle = this.pluginSessions.get(paneId);
				this.pluginSessions.delete(paneId);
				if (handle !== undefined) {
					try {
						await Promise.resolve(handle.kill("SIGTERM"));
					} catch (error) {
						const msg = error instanceof Error ? error.message : String(error);
						if (!msg.toLowerCase().includes("not found")) {
							throw error;
						}
					}
				} else {
					try {
						await this.client.kill({
							sessionId: paneId,
							deleteHistory: true,
						});
					} catch (error) {
						const msg = error instanceof Error ? error.message : String(error);
						if (!msg.toLowerCase().includes("not found")) {
							throw error;
						}
					}
				}
			}),
		);

		const killed = results.filter((r) => r.status === "fulfilled").length;
		const failed = results.filter((r) => r.status === "rejected").length;

		if (failed > 0) {
			console.warn(
				`[DaemonTerminalManager] killByWorkspaceId: killed=${killed}, failed=${failed}`,
			);
		}

		return { killed, failed };
	}

	async getSessionCountByWorkspaceId(workspaceId: string): Promise<number> {
		try {
			const response = await this.listExistingDaemonSessions();
			return response.sessions.filter(
				(s) => s.workspaceId === workspaceId && s.isAlive,
			).length;
		} catch (error) {
			console.warn(
				"[DaemonTerminalManager] Failed to query daemon for session count:",
				error,
			);
			return Array.from(this.sessions.values()).filter(
				(session) => session.workspaceId === workspaceId && session.isAlive,
			).length;
		}
	}

	refreshPromptsForWorkspace(workspaceId: string): void {
		for (const [paneId, session] of this.sessions.entries()) {
			if (session.workspaceId === workspaceId && session.isAlive) {
				this.client.writeNoAck({ sessionId: paneId, data: "\n" });
			}
		}
	}

	detachAllListeners(): void {
		for (const event of this.eventNames()) {
			const name = String(event);
			if (
				name.startsWith("data:") ||
				name.startsWith("exit:") ||
				name.startsWith("disconnect:") ||
				name.startsWith("error:") ||
				name === "terminalExit"
			) {
				this.removeAllListeners(event);
			}
		}
	}

	private cancelPendingCleanup(paneId: string): void {
		const timeout = this.cleanupTimeouts.get(paneId);
		if (timeout) {
			clearTimeout(timeout);
			this.cleanupTimeouts.delete(paneId);
		}
	}

	private abortPendingSessions(): void {
		for (const pending of this.pendingSessions.values()) {
			pending.abortController.abort();
		}
		this.pendingSessions.clear();
	}

	async cleanup(): Promise<void> {
		this.abortPendingSessions();
		for (const timeout of this.cleanupTimeouts.values()) {
			clearTimeout(timeout);
		}
		this.cleanupTimeouts.clear();

		await this.historyManager.cleanup();

		this.sessions.clear();
		this.daemonAliveSessionIds.clear();
		this.daemonSessionIdsHydrated = false;
		this.coldRestoreInfo.clear();
		this.killedSessionTombstones.clear();
		this.removeAllListeners();
		disposeTerminalHostClient();
	}

	async forceKillAll(): Promise<void> {
		const response = await this.listExistingDaemonSessions();
		const sessionIds = response.sessions.map((s) => s.sessionId);

		for (const session of response.sessions) {
			if (!session.isAlive) continue;
			this.recordKilledSession(session.sessionId);

			const localSession = this.sessions.get(session.sessionId);
			if (localSession?.isAlive) {
				localSession.isAlive = false;
				localSession.pid = null;
			}
		}

		for (const timeout of this.cleanupTimeouts.values()) {
			clearTimeout(timeout);
		}
		this.cleanupTimeouts.clear();

		await this.historyManager.forceCloseAll();

		// Skip the daemon RPC when the probe proves there are no live sessions to kill.
		// Revisit this if killAll ever grows daemon-side cleanup responsibilities.
		if (sessionIds.length > 0) {
			await this.client.killAll({});
		}
		for (const paneId of sessionIds) {
			portManager.unregisterDaemonSession(paneId);
		}
		this.daemonAliveSessionIds.clear();
		this.daemonSessionIdsHydrated = true;
		this.coldRestoreInfo.clear();
		this.sessions.clear();
	}

	reset(): void {
		console.log("[DaemonTerminalManager] Resetting...");

		this.abortPendingSessions();
		for (const timeout of this.cleanupTimeouts.values()) {
			clearTimeout(timeout);
		}
		this.cleanupTimeouts.clear();
		this.client.removeAllListeners();

		this.sessions.clear();
		this.daemonAliveSessionIds.clear();
		this.daemonSessionIdsHydrated = false;
		this.coldRestoreInfo.clear();
		this.killedSessionTombstones.clear();

		this.historyManager.closeAllSync();
		this.createOrAttachLimiter.reset();

		disposeTerminalHostClient();
		this.initializeClient();

		console.log("[DaemonTerminalManager] Reset complete");
	}
}
