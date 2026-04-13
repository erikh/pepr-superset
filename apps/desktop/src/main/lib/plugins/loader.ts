// Plugin loader: discovers npm packages installed into ~/.superset/plugins/
// and invokes their default export's register() method with a PluginAPI.
//
// Plugins live as regular npm packages inside the plugins directory, which
// is itself a package with its own package.json listing dependencies. The
// loader reads that package.json, resolves each dependency via
// require.resolve() against the plugins dir, and imports it dynamically.
//
// A plugin's default export must satisfy `SupersetPlugin`:
//   {
//     name: string,
//     version: string,
//     register(api: PluginAPI): void | Promise<void>
//   }

import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type {
	PluginContext,
	SupersetPlugin,
} from "@pepr-ai/superset-plugin-api";
import type { HookRegistry } from "./registry";

export interface LoadedPlugin {
	name: string;
	version: string;
	pluginDir: string;
}

export interface FailedPlugin {
	name: string;
	error: string;
}

export interface LoadPluginsResult {
	loaded: LoadedPlugin[];
	failed: FailedPlugin[];
}

export function getPluginsDir(): string {
	const override = process.env.SUPERSET_PLUGINS_DIR;
	if (override && override.length > 0) {
		return resolve(override);
	}
	return join(homedir(), ".superset", "plugins");
}

interface PackageJsonShape {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
}

function readPackageJson(path: string): PackageJsonShape | null {
	try {
		const raw = readFileSync(path, "utf8");
		return JSON.parse(raw) as PackageJsonShape;
	} catch {
		return null;
	}
}

function isSupersetPlugin(value: unknown): value is SupersetPlugin {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.name === "string" &&
		typeof v.version === "string" &&
		typeof v.register === "function"
	);
}

function extractPlugin(moduleExports: unknown): SupersetPlugin | null {
	// Accept either:
	//   export default { name, version, register }   → mod.default
	//   export = { ... }                               → mod itself
	//   module.exports = { ... }                       → mod itself
	if (isSupersetPlugin(moduleExports)) return moduleExports;
	if (typeof moduleExports === "object" && moduleExports !== null) {
		const asObj = moduleExports as Record<string, unknown>;
		if (isSupersetPlugin(asObj.default)) return asObj.default;
	}
	return null;
}

/**
 * Loads every plugin listed as a dependency in `{pluginsDir}/package.json`.
 * Each plugin's default export is imported, validated, and its register()
 * method is called with a PluginAPI scoped to that plugin.
 *
 * Does not throw on individual plugin failures — failed plugins are
 * returned in `result.failed` with their error message.
 */
export async function loadPluginsFromDir(
	pluginsDir: string,
	registry: HookRegistry,
): Promise<LoadPluginsResult> {
	const result: LoadPluginsResult = { loaded: [], failed: [] };

	if (!existsSync(pluginsDir)) {
		return result;
	}

	const manifestPath = join(pluginsDir, "package.json");
	const manifest = readPackageJson(manifestPath);
	if (manifest === null) {
		return result;
	}

	const deps = manifest.dependencies ?? {};
	const names = Object.keys(deps);
	if (names.length === 0) {
		return result;
	}

	// Use Node's createRequire so require.resolve() searches the plugins dir
	// (specifically, ${pluginsDir}/node_modules/...) for the declared deps.
	const require = createRequire(join(pluginsDir, "package.json"));

	for (const pluginName of names) {
		try {
			const resolvedPath = require.resolve(pluginName);
			// Dynamic import works with both CJS and ESM.
			const moduleExports = await import(resolvedPath);
			const plugin = extractPlugin(moduleExports);
			if (plugin === null) {
				result.failed.push({
					name: pluginName,
					error:
						"package default export is not a valid SupersetPlugin (missing name/version/register)",
				});
				continue;
			}

			const pluginPkgJson = readPackageJson(
				join(pluginsDir, "node_modules", pluginName, "package.json"),
			);
			const context: PluginContext = {
				pluginName: plugin.name,
				pluginVersion: plugin.version,
				pluginDir:
					pluginPkgJson !== null
						? join(pluginsDir, "node_modules", pluginName)
						: pluginsDir,
			};

			await plugin.register(registry.apiFor(context));

			result.loaded.push({
				name: plugin.name,
				version: plugin.version,
				pluginDir: context.pluginDir,
			});
		} catch (error) {
			result.failed.push({
				name: pluginName,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return result;
}
