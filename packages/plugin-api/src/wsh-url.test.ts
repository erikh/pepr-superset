import { describe, expect, test } from "bun:test";
import {
	DEFAULT_WSH_USER,
	formatWshUrl,
	isWshUrl,
	joinWshUrl,
	parseWshUrl,
} from "./wsh-url";

describe("parseWshUrl", () => {
	test("accepts user@host:port", () => {
		const parsed = parseWshUrl("wsh://wsh@127.0.0.1:33417");
		expect(parsed.user).toBe("wsh");
		expect(parsed.host).toBe("127.0.0.1");
		expect(parsed.port).toBe(33417);
		expect(parsed.path).toBe("");
		expect(parsed.canonicalHostKey).toBe("wsh@127.0.0.1:33417");
		expect(parsed.sshUrl).toBe("ssh://wsh@127.0.0.1:33417");
	});

	test("defaults user to 'wsh' when omitted", () => {
		const parsed = parseWshUrl("wsh://127.0.0.1:40039");
		expect(parsed.user).toBe(DEFAULT_WSH_USER);
		expect(parsed.canonicalHostKey).toBe("wsh@127.0.0.1:40039");
		expect(parsed.sshUrl).toBe("ssh://wsh@127.0.0.1:40039");
	});

	test("accepts a path segment", () => {
		const parsed = parseWshUrl("wsh://wsh@example.com:2222/myrepo");
		expect(parsed.path).toBe("/myrepo");
		expect(parsed.canonicalHostKey).toBe("wsh@example.com:2222");
	});

	test("accepts a nested path segment", () => {
		const parsed = parseWshUrl(
			"wsh://me@host.internal:9999/worktrees/myrepo/wt1",
		);
		expect(parsed.user).toBe("me");
		expect(parsed.path).toBe("/worktrees/myrepo/wt1");
	});

	test("honors non-default user", () => {
		const parsed = parseWshUrl("wsh://alice@host:1234/repo");
		expect(parsed.user).toBe("alice");
		expect(parsed.sshUrl).toBe("ssh://alice@host:1234");
	});

	test("rejects missing scheme", () => {
		expect(() => parseWshUrl("ssh://wsh@host:22")).toThrow(/must start with/);
		expect(() => parseWshUrl("host:22")).toThrow(/must start with/);
	});

	test("rejects missing port (explicit requirement)", () => {
		expect(() => parseWshUrl("wsh://wsh@host")).toThrow(/port/);
		expect(() => parseWshUrl("wsh://host.example.com")).toThrow(/port/);
	});

	test("rejects out-of-range ports", () => {
		// Port 0 is rejected by our explicit check; 99999 is rejected by
		// the underlying URL parser (invalid host/port).
		expect(() => parseWshUrl("wsh://host:0")).toThrow();
		expect(() => parseWshUrl("wsh://host:99999")).toThrow();
	});

	test("rejects empty string", () => {
		expect(() => parseWshUrl("")).toThrow(/empty/);
	});

	test("rejects missing host", () => {
		expect(() => parseWshUrl("wsh://:22")).toThrow();
	});
});

describe("isWshUrl", () => {
	test("true for well-formed URLs", () => {
		expect(isWshUrl("wsh://wsh@127.0.0.1:33417")).toBe(true);
		expect(isWshUrl("wsh://host:22/path")).toBe(true);
	});

	test("false for non-wsh strings", () => {
		expect(isWshUrl("")).toBe(false);
		expect(isWshUrl("/tmp/repo")).toBe(false);
		expect(isWshUrl("ssh://wsh@host:22")).toBe(false);
		expect(isWshUrl("https://github.com/x/y")).toBe(false);
	});

	test("false for malformed wsh:// strings", () => {
		expect(isWshUrl("wsh://")).toBe(false);
		expect(isWshUrl("wsh://host")).toBe(false); // no port
		expect(isWshUrl("wsh://:22")).toBe(false); // no host
	});

	test("false for non-string values", () => {
		expect(isWshUrl(null)).toBe(false);
		expect(isWshUrl(undefined)).toBe(false);
		expect(isWshUrl(42)).toBe(false);
		expect(isWshUrl({})).toBe(false);
	});
});

describe("formatWshUrl", () => {
	test("produces a minimal wsh URL", () => {
		expect(formatWshUrl({ host: "127.0.0.1", port: 40039 })).toBe(
			"wsh://wsh@127.0.0.1:40039",
		);
	});

	test("includes custom user", () => {
		expect(formatWshUrl({ user: "alice", host: "host", port: 1234 })).toBe(
			"wsh://alice@host:1234",
		);
	});

	test("includes path (adds leading slash)", () => {
		expect(formatWshUrl({ host: "host", port: 22, path: "myrepo" })).toBe(
			"wsh://wsh@host:22/myrepo",
		);
		expect(formatWshUrl({ host: "host", port: 22, path: "/myrepo" })).toBe(
			"wsh://wsh@host:22/myrepo",
		);
	});

	test("empty path produces no trailing /", () => {
		expect(formatWshUrl({ host: "h", port: 1, path: "" })).toBe(
			"wsh://wsh@h:1",
		);
	});
});

describe("joinWshUrl", () => {
	test("appends a repo name to a bare base URL", () => {
		expect(joinWshUrl("wsh://wsh@127.0.0.1:40039", "myrepo")).toBe(
			"wsh://wsh@127.0.0.1:40039/myrepo",
		);
	});

	test("joins under an existing base path", () => {
		expect(joinWshUrl("wsh://wsh@h:22/sandbox", "myrepo")).toBe(
			"wsh://wsh@h:22/sandbox/myrepo",
		);
	});

	test("strips leading / from subPath", () => {
		expect(joinWshUrl("wsh://wsh@h:22", "/a/b")).toBe("wsh://wsh@h:22/a/b");
	});

	test("strips trailing / from base path", () => {
		expect(joinWshUrl("wsh://wsh@h:22/base/", "x")).toBe(
			"wsh://wsh@h:22/base/x",
		);
	});

	test("round-trips user", () => {
		expect(joinWshUrl("wsh://alice@h:22", "r")).toBe("wsh://alice@h:22/r");
	});
});
