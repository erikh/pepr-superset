import { describe, expect, test } from "bun:test";
import { validateWshUrl } from "./validate-wsh-url";

describe("validateWshUrl", () => {
	test("rejects empty input", () => {
		expect(validateWshUrl("")).toEqual({
			ok: false,
			reason: "Enter a wsh URL.",
		});
		expect(validateWshUrl("   ")).toEqual({
			ok: false,
			reason: "Enter a wsh URL.",
		});
	});

	test("rejects the old pre-populated host:port stub with no path", () => {
		// Regression: the form used to default to "wsh://wsh@127.0.0.1:"
		// which parses as a pathless URL missing a port; both surface as
		// a validation failure so the Create button stays disabled.
		const result = validateWshUrl("wsh://wsh@127.0.0.1:");
		expect(result.ok).toBe(false);
	});

	test("rejects pathless URLs with a valid host:port", () => {
		const result = validateWshUrl("wsh://wsh@127.0.0.1:40039");
		expect(result).toEqual({
			ok: false,
			reason: "URL must include a repo path, e.g. wsh://wsh@host:22/myrepo",
		});
	});

	test("rejects URLs whose path is only slashes", () => {
		const result = validateWshUrl("wsh://wsh@127.0.0.1:40039//");
		expect(result.ok).toBe(false);
	});

	test("rejects URLs with the wrong scheme", () => {
		const result = validateWshUrl("https://example.com/myrepo");
		expect(result.ok).toBe(false);
	});

	test("accepts a fully qualified wsh URL with a repo path", () => {
		expect(validateWshUrl("wsh://wsh@127.0.0.1:40039/myrepo")).toEqual({
			ok: true,
		});
		expect(
			validateWshUrl("wsh://alice@host.example.com:2222/nested/repo"),
		).toEqual({ ok: true });
	});

	test("trims surrounding whitespace", () => {
		expect(validateWshUrl("  wsh://wsh@127.0.0.1:40039/myrepo  ")).toEqual({
			ok: true,
		});
	});
});
