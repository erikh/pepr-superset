import { beforeEach, describe, expect, test } from "bun:test";
import { HookRegistry } from "./registry";

describe("HookRegistry", () => {
	let registry: HookRegistry;

	beforeEach(() => {
		registry = new HookRegistry();
	});

	test("dispatch falls through to default when no handlers", async () => {
		registry.setDefault("worktree:list", async ({ mainRepoPath }) => [
			{ path: `${mainRepoPath}/wt`, branch: "main", isDetached: false, isBare: false },
		]);

		const result = await registry.dispatch("worktree:list", {
			mainRepoPath: "/repo",
		});

		expect(result).toEqual([
			{ path: "/repo/wt", branch: "main", isDetached: false, isBare: false },
		]);
	});

	test("dispatch throws when no default and no handlers", async () => {
		await expect(
			registry.dispatch("auth:getToken", {}),
		).rejects.toThrow(/No default impl/);
	});

	test("single handler calling next delegates to default", async () => {
		const events: string[] = [];
		registry.setDefault("auth:getToken", async () => {
			events.push("default");
			return "token-from-default";
		});
		registry.register("p1", "auth:getToken", async (args, next) => {
			events.push("p1-before");
			const result = await next(args);
			events.push("p1-after");
			return result;
		});

		const result = await registry.dispatch("auth:getToken", {});

		expect(result).toBe("token-from-default");
		expect(events).toEqual(["p1-before", "default", "p1-after"]);
	});

	test("handler can mutate args before next()", async () => {
		const state: { seen: { mainRepoPath: string } | null } = { seen: null };
		registry.setDefault("worktree:list", async (args) => {
			state.seen = args;
			return [];
		});
		registry.register("rewriter", "worktree:list", async (_, next) => {
			return next({ mainRepoPath: "/rewritten" });
		});

		await registry.dispatch("worktree:list", { mainRepoPath: "/original" });

		expect(state.seen).not.toBeNull();
		expect(state.seen?.mainRepoPath).toBe("/rewritten");
	});

	test("handler can mutate result from next()", async () => {
		registry.setDefault("worktree:list", async () => [
			{ path: "/a", branch: "main", isDetached: false, isBare: false },
		]);
		registry.register("tagger", "worktree:list", async (args, next) => {
			const list = await next(args);
			return list.map((entry) => ({ ...entry, branch: `${entry.branch}-tagged` }));
		});

		const result = await registry.dispatch("worktree:list", {
			mainRepoPath: "/repo",
		});

		expect(result).toEqual([
			{ path: "/a", branch: "main-tagged", isDetached: false, isBare: false },
		]);
	});

	test("handler can short-circuit by not calling next", async () => {
		let defaultCalled = false;
		registry.setDefault("auth:getToken", async () => {
			defaultCalled = true;
			return "default-token";
		});
		registry.register("shortcut", "auth:getToken", async () => "plugin-token");

		const result = await registry.dispatch("auth:getToken", {});

		expect(result).toBe("plugin-token");
		expect(defaultCalled).toBe(false);
	});

	test("multiple handlers run in registration order with correct chaining", async () => {
		const events: string[] = [];
		registry.setDefault("auth:getToken", async () => {
			events.push("default");
			return "t";
		});
		registry.register("a", "auth:getToken", async (args, next) => {
			events.push("a-in");
			const r = await next(args);
			events.push("a-out");
			return r;
		});
		registry.register("b", "auth:getToken", async (args, next) => {
			events.push("b-in");
			const r = await next(args);
			events.push("b-out");
			return r;
		});
		registry.register("c", "auth:getToken", async (args, next) => {
			events.push("c-in");
			const r = await next(args);
			events.push("c-out");
			return r;
		});

		await registry.dispatch("auth:getToken", {});

		expect(events).toEqual([
			"a-in",
			"b-in",
			"c-in",
			"default",
			"c-out",
			"b-out",
			"a-out",
		]);
	});

	test("short-circuit in middle of chain stops lower handlers and default", async () => {
		const events: string[] = [];
		registry.setDefault("auth:getToken", async () => {
			events.push("default");
			return "default-token";
		});
		registry.register("a", "auth:getToken", async (args, next) => {
			events.push("a-in");
			const r = await next(args);
			events.push("a-out");
			return r;
		});
		registry.register("cutoff", "auth:getToken", async () => {
			events.push("cutoff");
			return "cutoff-token";
		});
		registry.register("c", "auth:getToken", async (args, next) => {
			events.push("c-in");
			return next(args);
		});

		const result = await registry.dispatch("auth:getToken", {});

		expect(result).toBe("cutoff-token");
		expect(events).toEqual(["a-in", "cutoff", "a-out"]);
	});

	test("error from default propagates through chain", async () => {
		registry.setDefault("auth:getToken", async () => {
			throw new Error("boom");
		});
		registry.register("passthrough", "auth:getToken", async (args, next) =>
			next(args),
		);

		await expect(registry.dispatch("auth:getToken", {})).rejects.toThrow("boom");
	});

	test("error thrown by a plugin handler propagates and does not call later handlers", async () => {
		const events: string[] = [];
		registry.setDefault("auth:getToken", async () => {
			events.push("default");
			return "t";
		});
		registry.register("a", "auth:getToken", async (args, next) => {
			try {
				return await next(args);
			} catch (e) {
				events.push(`a-catch:${(e as Error).message}`);
				throw e;
			}
		});
		registry.register("thrower", "auth:getToken", async () => {
			events.push("thrower");
			throw new Error("nope");
		});
		registry.register("c", "auth:getToken", async (args, next) => {
			events.push("c");
			return next(args);
		});

		await expect(registry.dispatch("auth:getToken", {})).rejects.toThrow("nope");
		expect(events).toEqual(["thrower", "a-catch:nope"]);
	});

	test("chainLength and describeChain expose registration state", () => {
		expect(registry.chainLength("auth:getToken")).toBe(0);
		expect(registry.describeChain("auth:getToken")).toEqual([]);

		registry.register("p1", "auth:getToken", async (_, next) => next());
		registry.register("p2", "auth:getToken", async (_, next) => next());
		registry.register("p1", "auth:getToken", async (_, next) => next());

		expect(registry.chainLength("auth:getToken")).toBe(3);
		expect(registry.describeChain("auth:getToken")).toEqual(["p1", "p2", "p1"]);
	});

	test("reset clears all chains and defaults", async () => {
		registry.setDefault("auth:getToken", async () => "t");
		registry.register("p1", "auth:getToken", async (_, next) => next());

		registry.reset();

		expect(registry.hasDefault("auth:getToken")).toBe(false);
		expect(registry.chainLength("auth:getToken")).toBe(0);
	});

	test("apiFor produces a PluginAPI that routes through registry", async () => {
		registry.setDefault("auth:getToken", async () => "default");

		const api = registry.apiFor({
			pluginName: "test-plugin",
			pluginVersion: "1.0.0",
			pluginDir: "/tmp/test-plugin",
		});

		expect(api.context.pluginName).toBe("test-plugin");
		api.registerHook("auth:getToken", async () => "from-api");

		const result = await registry.dispatch("auth:getToken", {});
		expect(result).toBe("from-api");
		expect(registry.describeChain("auth:getToken")).toEqual(["test-plugin"]);
	});

	test("dispatch passes same args reference to default when handler calls next without args", async () => {
		const state: { seen: { mainRepoPath: string } | null } = { seen: null };
		registry.setDefault("worktree:list", async (args) => {
			state.seen = args;
			return [];
		});
		registry.register("p1", "worktree:list", async (_args, next) => next());

		const input = { mainRepoPath: "/x" };
		await registry.dispatch("worktree:list", input);

		expect(state.seen).toBe(input);
	});
});
