// Guardrails that enforce the pepr-ai policy: Superset's platform auth
// layer must not be plugin-replaceable. See PEPR.md.
//
// These tests combine:
//   1. Compile-time assertions via ts-expect-error directives (note the
//      deliberate spelling without the @ prefix in prose, since TS treats
//      any literal @@ts-expect-error in a comment as a directive). If
//      someone re-adds auth:signIn or auth:getToken to SupersetHooks,
//      the directives below start matching no error and TypeScript
//      fails typecheck on "unused directive".
//   2. Runtime assertions via a filesystem scan that no file under
//      apps/desktop/src/lib/trpc/routers/auth/ imports from the plugin
//      registry (if someone wires the auth router through a hook
//      dispatcher, this test fails).

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
	HookName,
	PluginAPI,
	SupersetHooks,
} from "@pepr-ai/superset-plugin-api";
import { HookRegistry } from "./registry";

describe("pepr-ai auth-policy guardrails (see PEPR.md)", () => {
	test("auth:signIn is not a valid hook name (type-level)", () => {
		const registry = new HookRegistry();
		// @ts-expect-error — auth:signIn must not exist in SupersetHooks.
		// If this line starts to compile, it means someone re-added the
		// auth:signIn hook to packages/plugin-api/src/index.ts, which
		// violates the platform-auth license boundary documented in PEPR.md.
		registry.register("guard", "auth:signIn", async () => {});
	});

	test("auth:getToken is not a valid hook name (type-level)", () => {
		const registry = new HookRegistry();
		// @ts-expect-error — auth:getToken must not exist in SupersetHooks.
		// If this line starts to compile, it means someone re-added the
		// auth:getToken hook to packages/plugin-api/src/index.ts, which
		// violates the platform-auth license boundary documented in PEPR.md.
		registry.register("guard", "auth:getToken", async () => null);
	});

	test("any hook name starting with `auth:` is not assignable to HookName", () => {
		// Type-level: this assignment should fail. If it starts to compile,
		// the HookName union has grown to include auth:* members.
		// @ts-expect-error — HookName must not admit auth:* strings.
		const _bad: HookName = "auth:anything";
		void _bad;
	});

	test("PluginAPI.registerHook rejects auth:* names", () => {
		const registry = new HookRegistry();
		const api: PluginAPI = registry.apiFor({
			pluginName: "policy-test",
			pluginVersion: "0.0.0",
			pluginDir: "/tmp/policy-test",
		});
		// @ts-expect-error — the plugin-facing API must also reject auth:*.
		api.registerHook("auth:signIn", async () => ({ url: "x" }));
		// @ts-expect-error — same for auth:getToken.
		api.registerHook("auth:getToken", async () => null);
	});

	test("SupersetHooks keyof does not contain auth:* entries", () => {
		// Runtime-ish reflection: build a list of every hook name that the
		// tests know about and assert none of them start with `auth:`. We
		// can't iterate a TypeScript type at runtime, but the tests below
		// enumerate the full HookName union — if any of them are auth:*,
		// the assertion fires.
		const knownHookNames: HookName[] = [
			"worktree:create",
			"worktree:createFromBranch",
			"worktree:remove",
			"worktree:list",
			"repo:clone",
			"pty:spawn",
			"config:get",
			"config:set",
		];
		// Exhaustiveness check: this line forces the compiler to narrow
		// `_exhaustive` to `never`, which only works if `knownHookNames`
		// covers every HookName. If a new hook is added to SupersetHooks
		// and not added to this list, typecheck fails here.
		type _Exhaustive = Exclude<HookName, (typeof knownHookNames)[number]>;
		const _exhaustive: _Exhaustive extends never ? true : _Exhaustive = true;
		void _exhaustive;

		for (const name of knownHookNames) {
			expect(name.startsWith("auth:")).toBe(false);
		}
	});

	test("auth router does not import the plugin registry", () => {
		// Filesystem scan: every .ts file under the upstream auth router
		// must not reference the plugin registry, the plugin-api, or the
		// plugins/defaults module. If any such reference appears, someone
		// has wired auth through a hook dispatcher, which the policy forbids.
		const authDir = join(
			__dirname,
			"../../../lib/trpc/routers/auth",
		);

		const forbidden = [
			"main/lib/plugins/registry",
			"@pepr-ai/superset-plugin-api",
			"main/lib/plugins/defaults",
			"main/lib/plugins/init",
		];

		const offenders: string[] = [];
		walkTs(authDir, (path) => {
			const source = readFileSync(path, "utf8");
			for (const pattern of forbidden) {
				if (source.includes(pattern)) {
					offenders.push(`${path}: contains "${pattern}"`);
				}
			}
		});

		expect(offenders).toEqual([]);
	});
});

function walkTs(dir: string, visit: (path: string) => void): void {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = join(dir, entry);
		let stats: ReturnType<typeof statSync>;
		try {
			stats = statSync(full);
		} catch {
			continue;
		}
		if (stats.isDirectory()) {
			walkTs(full, visit);
		} else if (
			stats.isFile() &&
			(entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
			!entry.endsWith(".test.ts")
		) {
			visit(full);
		}
	}
}
