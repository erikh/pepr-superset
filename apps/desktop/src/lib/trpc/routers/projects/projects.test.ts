// Unit tests for `deriveProjectName`. Superset itself knows nothing
// about any specific URL scheme — each scheme is supplied by a
// plugin via the project-scheme registry. These tests register a
// fake scheme in setup to exercise the "plugin-owned URL" branch
// without a real plugin. The helper is pure, so we don't have to
// stand up the tRPC / DB plumbing to unit-test it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ProjectScheme } from "@pepr-ai/superset-plugin-api";
import {
	clearProjectSchemeRegistryForTest,
	registerProjectScheme,
} from "../../../../main/lib/plugins/project-scheme-registry";
import { deriveProjectName } from "./utils/derive-project-name";

const fakeScheme: ProjectScheme = {
	name: "fake",
	label: "Fake",
	description: "Fake scheme for tests",
	urlPlaceholder: "fake://host/path",
	matches: (path) => path.startsWith("fake://"),
	validate: () => ({ ok: true }),
	deriveProjectName: (path) => {
		// Mirror the "last path segment" convention typical of
		// URL-based schemes; used to verify that `deriveProjectName`
		// delegates to the plugin-supplied handler.
		const segs = path.slice("fake://".length).split("/").filter(Boolean);
		const last = segs[segs.length - 1];
		return last && last.length > 0 ? last : "unnamed";
	},
	deriveWorkspaceContext: () => ({
		transport: "fake",
		transportHost: null,
	}),
	resolveWorktreePath: ({ branch }) => `fake://host/worktrees/${branch}`,
};

describe("deriveProjectName", () => {
	beforeEach(() => {
		clearProjectSchemeRegistryForTest();
	});
	afterEach(() => {
		clearProjectSchemeRegistryForTest();
	});

	test("uses basename for plain filesystem paths", () => {
		expect(deriveProjectName("/home/erikh/src/myrepo")).toBe("myrepo");
		expect(deriveProjectName("/tmp/project-foo")).toBe("project-foo");
	});

	test("delegates to the plugin scheme for URLs it claims", () => {
		registerProjectScheme(fakeScheme);
		expect(deriveProjectName("fake://host/myrepo")).toBe("myrepo");
		expect(deriveProjectName("fake://host/some/nested/repo")).toBe("repo");
	});

	test("falls back to basename when the scheme handler throws", () => {
		registerProjectScheme({
			...fakeScheme,
			deriveProjectName: () => {
				throw new Error("boom");
			},
		});
		expect(deriveProjectName("fake://host/myrepo")).toBe("myrepo");
	});

	test("falls back to basename when the scheme handler returns empty", () => {
		registerProjectScheme({
			...fakeScheme,
			deriveProjectName: () => "",
		});
		expect(deriveProjectName("fake://host/xyz")).toBe("xyz");
	});

	test("does not treat URLs as remote when no scheme is registered", () => {
		// No plugin loaded → scheme registry empty → falls back to
		// basename. Prevents a host that has a plugin uninstalled
		// from still pretending its URLs are remote.
		expect(deriveProjectName("fake://host/myrepo")).toBe("myrepo");
	});
});
