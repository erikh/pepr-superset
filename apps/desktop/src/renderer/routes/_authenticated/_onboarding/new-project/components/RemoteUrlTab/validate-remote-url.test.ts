import { describe, expect, test } from "bun:test";
import { validateRemoteUrl } from "./validate-remote-url";

// Arbitrary scheme fixture. Superset itself knows no schemes; plugins
// supply them. This fixture stands in for any plugin-registered
// scheme.
const fooScheme = {
	name: "foo",
	urlPlaceholder: "foo://user@host:port/path",
};

describe("validateRemoteUrl", () => {
	test("rejects empty input", () => {
		expect(validateRemoteUrl("", [fooScheme])).toEqual({
			ok: false,
			reason: "Enter a URL.",
		});
	});

	test("rejects whitespace-only input", () => {
		expect(validateRemoteUrl("   ", [fooScheme])).toEqual({
			ok: false,
			reason: "Enter a URL.",
		});
	});

	test("rejects input when no plugin registers a scheme", () => {
		const result = validateRemoteUrl("foo://host:22/repo", []);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.reason).toContain("No plugin");
		}
	});

	test("rejects URLs whose scheme no registered plugin claims", () => {
		const result = validateRemoteUrl("https://example.com/repo", [fooScheme]);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.reason).toContain("foo://");
		}
	});

	test("rejects pathless URLs that carry just a host", () => {
		expect(validateRemoteUrl("foo://host:22", [fooScheme]).ok).toBe(false);
	});

	test("rejects URLs whose path is only slashes", () => {
		expect(validateRemoteUrl("foo://host:22///", [fooScheme]).ok).toBe(false);
	});

	test("accepts a URL that matches a registered scheme and has a path", () => {
		expect(
			validateRemoteUrl("foo://user@127.0.0.1:40039/myrepo", [fooScheme]),
		).toEqual({
			ok: true,
			schemeName: "foo",
		});
	});

	test("trims surrounding whitespace", () => {
		expect(validateRemoteUrl("  foo://host:22/repo  ", [fooScheme])).toEqual({
			ok: true,
			schemeName: "foo",
		});
	});

	test("picks the right scheme when multiple plugins register", () => {
		const result = validateRemoteUrl("bar://host/repo", [
			fooScheme,
			{ name: "bar", urlPlaceholder: "bar://host/path" },
		]);
		expect(result).toEqual({ ok: true, schemeName: "bar" });
	});
});
