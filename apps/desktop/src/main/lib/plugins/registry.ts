import type {
	HookArgs,
	HookHandler,
	HookName,
	HookNext,
	HookReturn,
	PluginAPI,
	PluginConfigAPI,
	PluginContext,
} from "@pepr-ai/superset-plugin-api";

interface RegisteredHandler {
	source: string;
	// Using `unknown` here keeps the map invariant; we re-type on dispatch.
	handler: HookHandler<HookName>;
}

type DefaultImpl<K extends HookName> = (args: HookArgs<K>) => HookReturn<K>;

/**
 * Central registry for plugin hook chains.
 *
 * For each hook name the registry holds:
 *   - zero or more plugin handlers (order = registration order)
 *   - one default implementation (registered by the host at startup)
 *
 * `dispatch(name, args)` walks the chain of plugin handlers; each handler
 * can call `next()` to hand control to the next handler or eventually the
 * default. If a handler short-circuits by not calling `next()`, lower
 * handlers (and the default) never run.
 */
export class HookRegistry {
	private chains = new Map<HookName, RegisteredHandler[]>();
	private defaults = new Map<HookName, DefaultImpl<HookName>>();

	setDefault<K extends HookName>(name: K, impl: DefaultImpl<K>): void {
		this.defaults.set(name, impl as unknown as DefaultImpl<HookName>);
	}

	register<K extends HookName>(
		source: string,
		name: K,
		handler: HookHandler<K>,
	): void {
		const list = this.chains.get(name) ?? [];
		list.push({ source, handler: handler as unknown as HookHandler<HookName> });
		this.chains.set(name, list);
	}

	dispatch<K extends HookName>(name: K, args: HookArgs<K>): HookReturn<K> {
		const chain = this.chains.get(name) ?? [];
		const defaultImpl = this.defaults.get(name) as DefaultImpl<K> | undefined;

		// The conditional `HookReturn<K>` (void vs. result-typed) doesn't
		// narrow across generic function bodies, so we carry `next` as
		// an unknown-return arrow and cast at the call sites. Handlers
		// and defaults still see the properly-typed `HookNext<K>`.
		let index = 0;
		const nextUntyped = (currentArgs: HookArgs<K> = args): unknown => {
			if (index < chain.length) {
				const entry = chain[index];
				index += 1;
				const handler = entry.handler as unknown as HookHandler<K>;
				return handler(currentArgs, nextUntyped as unknown as HookNext<K>);
			}
			if (defaultImpl) {
				return defaultImpl(currentArgs);
			}
			return Promise.reject(
				new Error(`No default impl registered for hook "${String(name)}"`),
			);
		};

		return nextUntyped(args) as HookReturn<K>;
	}

	hasDefault(name: HookName): boolean {
		return this.defaults.has(name);
	}

	chainLength(name: HookName): number {
		return (this.chains.get(name) ?? []).length;
	}

	/** Returns an ordered list of plugin sources for a hook, for debug/UI. */
	describeChain(name: HookName): string[] {
		return (this.chains.get(name) ?? []).map((entry) => entry.source);
	}

	/** Clears all plugin chains and defaults. Intended for tests. */
	reset(): void {
		this.chains.clear();
		this.defaults.clear();
	}

	/**
	 * Produces the `PluginAPI` object handed to a plugin's `register()`.
	 * All calls funnel through this registry; the plugin's name is stamped
	 * onto each handler for logging/debug.
	 *
	 * `extras.pluginConfig` is injected by the loader when the plugin
	 * declared a `configSchema`, so hooks implementing the plugin can
	 * read effective config values at register time.
	 */
	apiFor(
		context: PluginContext,
		extras?: { pluginConfig?: PluginConfigAPI },
	): PluginAPI {
		const api: PluginAPI = {
			context,
			registerHook: <K extends HookName>(name: K, handler: HookHandler<K>) => {
				this.register(context.pluginName, name, handler);
			},
			log: (...args: unknown[]) => {
				console.log(`[plugin:${context.pluginName}]`, ...args);
			},
		};
		if (extras?.pluginConfig !== undefined) {
			api.pluginConfig = extras.pluginConfig;
		}
		return api;
	}
}

let _registry: HookRegistry | null = null;

export function getRegistry(): HookRegistry {
	if (_registry === null) {
		_registry = new HookRegistry();
	}
	return _registry;
}

/** Intended for tests only — forces a fresh registry on next getRegistry(). */
export function resetRegistryForTest(): void {
	_registry = null;
}
