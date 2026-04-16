import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProjectScheme } from "@pepr-ai/superset-plugin-api";
import {
	clearProjectSchemeRegistryForTest,
	listProjectSchemes,
	matchProjectScheme,
	registerProjectScheme,
} from "./project-scheme-registry";

const makeScheme = (name: string, prefix: string): ProjectScheme => ({
	name,
	label: `Scheme ${name}`,
	description: `Scheme ${name} for tests`,
	urlPlaceholder: `${prefix}://host/path`,
	matches: (path) => path.startsWith(`${prefix}://`),
	validate: () => ({ ok: true }),
	deriveProjectName: (path) => path,
	deriveWorkspaceContext: () => ({ transport: name, transportHost: null }),
	resolveWorktreePath: ({ branch }) => `${prefix}://host/worktrees/${branch}`,
});

describe("project-scheme-registry", () => {
	beforeEach(() => clearProjectSchemeRegistryForTest());
	afterEach(() => clearProjectSchemeRegistryForTest());

	test("returns null when no scheme is registered", () => {
		expect(matchProjectScheme("anything")).toBeNull();
		expect(listProjectSchemes()).toHaveLength(0);
	});

	test("matches a registered scheme by its predicate", () => {
		const scheme = makeScheme("foo", "foo");
		registerProjectScheme(scheme);
		expect(matchProjectScheme("foo://host/repo")?.name).toBe("foo");
		expect(matchProjectScheme("/local/path")).toBeNull();
	});

	test("list reflects insertion order", () => {
		registerProjectScheme(makeScheme("a", "a"));
		registerProjectScheme(makeScheme("b", "b"));
		expect(listProjectSchemes().map((s) => s.name)).toEqual(["a", "b"]);
	});

	test("re-registering a scheme with the same name replaces it", () => {
		registerProjectScheme(makeScheme("foo", "foo"));
		const replacement: ProjectScheme = {
			...makeScheme("foo", "foo"),
			label: "Replaced",
		};
		registerProjectScheme(replacement);
		expect(listProjectSchemes()).toHaveLength(1);
		expect(listProjectSchemes()[0].label).toBe("Replaced");
	});

	test("first matching scheme wins on overlapping predicates", () => {
		// Contrived: two schemes both claim "foo://". The registry
		// returns the one registered first.
		const first = makeScheme("foo-a", "foo");
		const second = makeScheme("foo-b", "foo");
		registerProjectScheme(first);
		registerProjectScheme(second);
		expect(matchProjectScheme("foo://x/y")?.name).toBe("foo-a");
	});
});
