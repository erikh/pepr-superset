// Plugin subsystem initialization. Call `initPlugins()` once from the
// main process startup (before the tRPC routers begin dispatching) so
// that: (1) built-in defaults are registered, and (2) every plugin in
// ~/.superset/plugins/ is discovered and given a chance to register its
// hook handlers.

import { PluginConfigStore } from "./config-store";
import { registerBuiltInDefaults } from "./defaults";
import {
	getPluginsDir,
	type LoadPluginsResult,
	loadPluginsFromDir,
} from "./loader";
import { getRegistry } from "./registry";

let _initialized = false;
let _loadResult: LoadPluginsResult | null = null;
let _configStore: PluginConfigStore | null = null;

export async function initPlugins(options?: {
	pluginsDir?: string;
	skipLoad?: boolean;
}): Promise<LoadPluginsResult> {
	const registry = getRegistry();

	if (_initialized) {
		return _loadResult ?? { loaded: [], failed: [] };
	}

	registerBuiltInDefaults(registry);

	if (options?.skipLoad) {
		_initialized = true;
		_loadResult = { loaded: [], failed: [] };
		_configStore = new PluginConfigStore(
			options?.pluginsDir ?? getPluginsDir(),
		);
		return _loadResult;
	}

	const dir = options?.pluginsDir ?? getPluginsDir();
	_configStore = new PluginConfigStore(dir);
	const result = await loadPluginsFromDir(dir, registry, _configStore);

	_initialized = true;
	_loadResult = result;

	console.log(
		`[plugins] initialized: ${result.loaded.length} loaded, ${result.failed.length} failed`,
	);
	for (const { name, error } of result.failed) {
		console.error(`[plugins] failed to load ${name}: ${error}`);
	}

	return result;
}

export function getLoadResult(): LoadPluginsResult | null {
	return _loadResult;
}

export function getConfigStore(): PluginConfigStore | null {
	return _configStore;
}

/** Test-only: forget previous init state so the next initPlugins() runs. */
export function resetInitForTest(): void {
	_initialized = false;
	_loadResult = null;
	_configStore = null;
}
