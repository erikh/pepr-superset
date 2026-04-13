// Entrypoint for the @pepr-ai/superset-plugin-wsh plugin.
//
// The loader imports this file and calls register(api). We lazily connect
// to wsh on the first hook dispatch — never at register time — so that a
// wsh outage doesn't block app startup.

import type {
	PluginAPI,
	SupersetPlugin,
} from "@pepr-ai/superset-plugin-api";
import { TcpWshTransport, type WshTransport } from "./client";
import { resolveConfig } from "./config";
import { buildHooks } from "./hooks";

let _sharedTransport: WshTransport | null = null;

export function installTransportForTest(transport: WshTransport | null): void {
	_sharedTransport = transport;
}

const plugin: SupersetPlugin = {
	name: "@pepr-ai/superset-plugin-wsh",
	version: "0.1.0",
	register(api: PluginAPI): void {
		const config = resolveConfig(api.context.pluginDir);
		// Reuse a single transport across all hooks. Tests may inject their
		// own via installTransportForTest().
		const transport =
			_sharedTransport ??
			new TcpWshTransport({
				host: config.host,
				port: config.port,
				connectTimeoutMs: config.connectTimeoutMs,
				commandTimeoutMs: config.commandTimeoutMs,
			});

		api.log(
			`wsh plugin registering; endpoint=${config.host}:${config.port}`,
		);

		const hooks = buildHooks(transport);
		api.registerHook("worktree:create", hooks["worktree:create"]);
		api.registerHook(
			"worktree:createFromBranch",
			hooks["worktree:createFromBranch"],
		);
		api.registerHook("worktree:remove", hooks["worktree:remove"]);
		api.registerHook("worktree:list", hooks["worktree:list"]);
		api.registerHook("repo:clone", hooks["repo:clone"]);
		api.registerHook("config:get", hooks["config:get"]);
		api.registerHook("config:set", hooks["config:set"]);
		api.registerHook("pty:spawn", hooks["pty:spawn"]);
		// NOTE: auth:signIn / auth:getToken are not plugin-replaceable; see
		// PEPR.md. wsh's CLAUDE LOGIN / CLAUDE STATUS verbs are not wired
		// through the plugin API.
	},
};

export default plugin;
