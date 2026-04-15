// Unit tests for the pure helper functions in projects.ts. These
// don't touch the DB — the trpc mutations that wrap them are covered
// by end-to-end flows. The goal here is to lock down wsh:// URL
// handling so regressions show up at `bun test` time instead of only
// at runtime when someone creates a remote project.

import { describe, expect, test } from "bun:test";
import { deriveProjectName } from "./utils/derive-project-name";

describe("deriveProjectName", () => {
	test("uses basename for plain filesystem paths", () => {
		expect(deriveProjectName("/home/erikh/src/myrepo")).toBe("myrepo");
		expect(deriveProjectName("/tmp/project-foo")).toBe("project-foo");
	});

	test("uses last path segment for wsh:// URLs with a path", () => {
		expect(deriveProjectName("wsh://wsh@127.0.0.1:40039/myrepo")).toBe(
			"myrepo",
		);
		expect(
			deriveProjectName("wsh://alice@host.example.com:2222/some/nested/repo"),
		).toBe("repo");
	});

	test("falls back to canonical host key for pathless wsh:// URLs", () => {
		expect(deriveProjectName("wsh://wsh@127.0.0.1:40039")).toBe(
			"wsh@127.0.0.1:40039",
		);
	});

	test("strips trailing slashes when deriving the name", () => {
		// URL-normalizer keeps the path; we filter empty segments.
		expect(deriveProjectName("wsh://host:22/myrepo/")).toBe("myrepo");
	});
});
