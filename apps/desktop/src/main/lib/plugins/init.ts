// Plugin subsystem initialization. Call `initPlugins()` once from the
// main process startup (before the tRPC routers begin dispatching) so
// that: (1) built-in defaults are registered, and (2) every plugin in
// ~/.superset/plugins/ is discovered and given a chance to register its
// hook handlers.

import { registerBuiltInDefaults } from "./defaults";
import {
	type LoadPluginsResult,
	getPluginsDir,
	loadPluginsFromDir,
} from "./loader";
import { getRegistry } from "./registry";

let _initialized = false;
let _loadResult: LoadPluginsResult | null = null;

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
		return _loadResult;
	}

	const dir = options?.pluginsDir ?? getPluginsDir();
	const result = await loadPluginsFromDir(dir, registry);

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

/** Test-only: forget previous init state so the next initPlugins() runs. */
export function resetInitForTest(): void {
	_initialized = false;
	_loadResult = null;
}
