import { describe, expect, test } from "bun:test";
import { resolveGithubFeedToken } from "./auto-updater-auth";

describe("resolveGithubFeedToken", () => {
	test("returns GITHUB_TOKEN when set", async () => {
		const got = await resolveGithubFeedToken(async () => ({
			GITHUB_TOKEN: "ghp_from_shell",
		}));
		expect(got).toBe("ghp_from_shell");
	});

	test("prefers GITHUB_TOKEN over GH_TOKEN", async () => {
		const got = await resolveGithubFeedToken(async () => ({
			GITHUB_TOKEN: "ghp_primary",
			GH_TOKEN: "ghp_fallback",
		}));
		expect(got).toBe("ghp_primary");
	});

	test("falls back to GH_TOKEN when GITHUB_TOKEN is absent", async () => {
		const got = await resolveGithubFeedToken(async () => ({
			GH_TOKEN: "ghp_fallback",
		}));
		expect(got).toBe("ghp_fallback");
	});

	test("returns null when neither token is set", async () => {
		const got = await resolveGithubFeedToken(async () => ({}));
		expect(got).toBeNull();
	});

	test("returns null when the token is an empty string", async () => {
		const got = await resolveGithubFeedToken(async () => ({
			GITHUB_TOKEN: "",
			GH_TOKEN: "",
		}));
		expect(got).toBeNull();
	});

	test("returns null on resolver throw", async () => {
		const got = await resolveGithubFeedToken(async () => {
			throw new Error("shell snapshot unavailable");
		});
		expect(got).toBeNull();
	});
});
