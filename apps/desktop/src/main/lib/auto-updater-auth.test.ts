import { describe, expect, test } from "bun:test";
import { applyAuthHeader, resolveGithubFeedToken } from "./auto-updater-auth";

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

describe("applyAuthHeader", () => {
	test("adds token header when token is present", () => {
		const headers = applyAuthHeader(null, "ghp_abc");
		expect(headers.Authorization).toBe("token ghp_abc");
	});

	test("preserves unrelated headers", () => {
		const headers = applyAuthHeader(
			{ "User-Agent": "superset-auto-updater", Accept: "application/yaml" },
			"ghp_abc",
		);
		expect(headers["User-Agent"]).toBe("superset-auto-updater");
		expect(headers.Accept).toBe("application/yaml");
		expect(headers.Authorization).toBe("token ghp_abc");
	});

	test("strips Authorization when token is null", () => {
		const headers = applyAuthHeader(
			{ Authorization: "token stale", Accept: "application/yaml" },
			null,
		);
		expect(headers.Authorization).toBeUndefined();
		expect(headers.Accept).toBe("application/yaml");
	});

	test("overwrites a previously-set Authorization", () => {
		const headers = applyAuthHeader({ Authorization: "token old" }, "new");
		expect(headers.Authorization).toBe("token new");
	});

	test("does not mutate the input headers object", () => {
		const input = { Authorization: "token old", Accept: "application/yaml" };
		applyAuthHeader(input, "new");
		expect(input.Authorization).toBe("token old");
	});
});
