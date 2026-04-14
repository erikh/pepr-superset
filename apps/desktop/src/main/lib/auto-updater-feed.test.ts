import { describe, expect, test } from "bun:test";
import { FEED_URL_BASE, getFeedUrlForTarget } from "./auto-updater-feed";

describe("getFeedUrlForTarget", () => {
	test("maps macOS arm64 to the pepr-macos-arm64-latest tag", () => {
		expect(getFeedUrlForTarget("darwin", "arm64")).toBe(
			`${FEED_URL_BASE}/pepr-macos-arm64-latest`,
		);
	});

	test("returns null for macOS x86_64 (arch no longer shipped)", () => {
		expect(getFeedUrlForTarget("darwin", "x64")).toBeNull();
	});

	test("maps Linux x64 to the pepr-linux-x64-latest tag", () => {
		expect(getFeedUrlForTarget("linux", "x64")).toBe(
			`${FEED_URL_BASE}/pepr-linux-x64-latest`,
		);
	});

	test("maps Linux arm64 to the pepr-linux-aarch64-latest tag (Linux uses aarch64 naming)", () => {
		expect(getFeedUrlForTarget("linux", "arm64")).toBe(
			`${FEED_URL_BASE}/pepr-linux-aarch64-latest`,
		);
	});

	test("returns null for Windows (no auto-update target)", () => {
		expect(getFeedUrlForTarget("win32", "x64")).toBeNull();
		expect(getFeedUrlForTarget("win32", "arm64")).toBeNull();
	});

	test("returns null for unknown arch on supported platform", () => {
		expect(getFeedUrlForTarget("linux", "mips")).toBeNull();
		expect(getFeedUrlForTarget("darwin", "ppc64")).toBeNull();
	});

	test("returns null for unknown platform", () => {
		expect(getFeedUrlForTarget("freebsd" as NodeJS.Platform, "x64")).toBeNull();
	});

	test("accepts a custom base URL for testing", () => {
		expect(
			getFeedUrlForTarget("darwin", "arm64", "https://example.test/downloads"),
		).toBe("https://example.test/downloads/pepr-macos-arm64-latest");
	});

	test("FEED_URL_BASE points at the pepr-ai/superset repo releases", () => {
		expect(FEED_URL_BASE).toBe(
			"https://github.com/pepr-ai/superset/releases/download",
		);
	});

	test("no supported arch returns the retired macOS x64 tag", () => {
		const platforms: NodeJS.Platform[] = ["darwin", "linux", "win32"];
		const arches = ["x64", "arm64", "ia32"];
		for (const p of platforms) {
			for (const a of arches) {
				const url = getFeedUrlForTarget(p, a);
				expect(url?.includes("pepr-macos-x64") ?? false).toBe(false);
			}
		}
	});
});
