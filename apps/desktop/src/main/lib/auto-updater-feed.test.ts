import { describe, expect, test } from "bun:test";
import {
	GITHUB_OWNER,
	GITHUB_REPO,
	getReleaseTagForTarget,
} from "./auto-updater-feed";

describe("getReleaseTagForTarget", () => {
	test("maps macOS arm64 to the pepr-macos-arm64-latest tag", () => {
		expect(getReleaseTagForTarget("darwin", "arm64")).toBe(
			"pepr-macos-arm64-latest",
		);
	});

	test("returns null for macOS x86_64 (arch no longer shipped)", () => {
		expect(getReleaseTagForTarget("darwin", "x64")).toBeNull();
	});

	test("maps Linux x64 to the pepr-linux-x64-latest tag", () => {
		expect(getReleaseTagForTarget("linux", "x64")).toBe(
			"pepr-linux-x64-latest",
		);
	});

	test("maps Linux arm64 to the pepr-linux-aarch64-latest tag (Linux uses aarch64 naming)", () => {
		expect(getReleaseTagForTarget("linux", "arm64")).toBe(
			"pepr-linux-aarch64-latest",
		);
	});

	test("returns null for Windows (no auto-update target)", () => {
		expect(getReleaseTagForTarget("win32", "x64")).toBeNull();
		expect(getReleaseTagForTarget("win32", "arm64")).toBeNull();
	});

	test("returns null for unknown arch on supported platform", () => {
		expect(getReleaseTagForTarget("linux", "mips")).toBeNull();
		expect(getReleaseTagForTarget("darwin", "ppc64")).toBeNull();
	});

	test("returns null for unknown platform", () => {
		expect(
			getReleaseTagForTarget("freebsd" as NodeJS.Platform, "x64"),
		).toBeNull();
	});

	test("no supported arch returns the retired macOS x64 tag", () => {
		const platforms: NodeJS.Platform[] = ["darwin", "linux", "win32"];
		const arches = ["x64", "arm64", "ia32"];
		for (const p of platforms) {
			for (const a of arches) {
				const tag = getReleaseTagForTarget(p, a);
				expect(tag?.includes("pepr-macos-x64") ?? false).toBe(false);
			}
		}
	});
});

describe("constants", () => {
	test("GITHUB_OWNER is pepr-ai", () => {
		expect(GITHUB_OWNER).toBe("pepr-ai");
	});

	test("GITHUB_REPO is superset", () => {
		expect(GITHUB_REPO).toBe("superset");
	});
});
