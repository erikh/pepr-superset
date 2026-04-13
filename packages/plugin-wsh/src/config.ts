// Plugin config. Resolved from environment vars first, then from a JSON
// file at ${pluginDir}/wsh.config.json, then defaults.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface WshPluginConfig {
	host: string;
	port: number;
	connectTimeoutMs: number;
	commandTimeoutMs: number;
	defaultRepoName: string;
}

const DEFAULTS: WshPluginConfig = {
	host: "127.0.0.1",
	port: 6380,
	connectTimeoutMs: 5000,
	commandTimeoutMs: 10_000,
	defaultRepoName: "superset",
};

interface PartialConfig {
	host?: string;
	port?: number;
	connectTimeoutMs?: number;
	commandTimeoutMs?: number;
	defaultRepoName?: string;
}

function readConfigFile(pluginDir: string): PartialConfig {
	const path = join(pluginDir, "wsh.config.json");
	try {
		const raw = readFileSync(path, "utf8");
		const parsed = JSON.parse(raw) as unknown;
		if (typeof parsed !== "object" || parsed === null) return {};
		return parsed as PartialConfig;
	} catch {
		return {};
	}
}

function envNumber(name: string): number | undefined {
	const raw = process.env[name];
	if (raw === undefined) return undefined;
	const n = Number.parseInt(raw, 10);
	return Number.isNaN(n) ? undefined : n;
}

export function resolveConfig(pluginDir: string): WshPluginConfig {
	const file = readConfigFile(pluginDir);
	return {
		host: process.env.WSH_HOST ?? file.host ?? DEFAULTS.host,
		port: envNumber("WSH_PORT") ?? file.port ?? DEFAULTS.port,
		connectTimeoutMs:
			envNumber("WSH_CONNECT_TIMEOUT_MS") ??
			file.connectTimeoutMs ??
			DEFAULTS.connectTimeoutMs,
		commandTimeoutMs:
			envNumber("WSH_COMMAND_TIMEOUT_MS") ??
			file.commandTimeoutMs ??
			DEFAULTS.commandTimeoutMs,
		defaultRepoName:
			process.env.WSH_DEFAULT_REPO_NAME ??
			file.defaultRepoName ??
			DEFAULTS.defaultRepoName,
	};
}
