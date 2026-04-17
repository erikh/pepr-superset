import { describe, expect, test } from "bun:test";
import {
	applyShellEnvToProcess,
	getProcessEnvWithShellEnv,
	isProcessEnvRich,
} from "./shell-env";

describe("shell env merging", () => {
	test("getProcessEnvWithShellEnv fills in missing shell variables", async () => {
		const env = await getProcessEnvWithShellEnv(
			{
				PATH: "/usr/bin:/bin",
				NODE_ENV: "development",
			},
			{
				PATH: "/opt/homebrew/bin:/usr/bin:/bin",
				GITHUB_TOKEN: "ghp_test",
				GH_TOKEN: "ghp_alt",
			},
		);

		expect(env.PATH).toBe("/usr/bin:/bin");
		expect(env.NODE_ENV).toBe("development");
		expect(env.GITHUB_TOKEN).toBe("ghp_test");
		expect(env.GH_TOKEN).toBe("ghp_alt");
	});

	test("applyShellEnvToProcess preserves existing values", async () => {
		const targetEnv: NodeJS.ProcessEnv = {
			NODE_ENV: "production",
			GITHUB_TOKEN: "existing-token",
		};

		await applyShellEnvToProcess(targetEnv, {
			NODE_ENV: "development",
			GITHUB_TOKEN: "shell-token",
			GH_TOKEN: "shell-gh-token",
		});

		expect(targetEnv.NODE_ENV).toBe("production");
		expect(targetEnv.GITHUB_TOKEN).toBe("existing-token");
		expect(targetEnv.GH_TOKEN).toBe("shell-gh-token");
	});

	test("applyShellEnvToProcess ignores empty shell env input", async () => {
		const targetEnv: NodeJS.ProcessEnv = {};

		await applyShellEnvToProcess(targetEnv, {});

		expect(targetEnv).toEqual({});
	});
});

describe("shell env cache", () => {
	test("forceRefresh bypasses cached values", async () => {
		const { clearShellEnvCache, getShellEnvironment } = await import(
			"./shell-env"
		);

		const KEY = "__SUPERSET_SHELL_ENV_REFRESH_TEST__";
		const orig = process.env[KEY];
		clearShellEnvCache();

		try {
			process.env[KEY] = "first";
			const cachedEnv = await getShellEnvironment();
			expect(cachedEnv[KEY]).toBe("first");

			process.env[KEY] = "second";
			const stillCachedEnv = await getShellEnvironment();
			expect(stillCachedEnv[KEY]).toBe("first");

			const refreshedEnv = await getShellEnvironment({ forceRefresh: true });
			expect(refreshedEnv[KEY]).toBe("second");
		} finally {
			if (orig === undefined) delete process.env[KEY];
			else process.env[KEY] = orig;
			clearShellEnvCache();
		}
	});
});

describe("isProcessEnvRich", () => {
	test("non-darwin platforms always report rich (no spawn needed)", () => {
		// Linux and Windows inherit the user's env from the DE /
		// systemd-user / Explorer. The shell spawn hack is only for
		// macOS Finder/Dock launches.
		expect(isProcessEnvRich({ PATH: "/usr/bin:/bin" }, "linux")).toBe(true);
		expect(isProcessEnvRich({ PATH: "" }, "linux")).toBe(true);
		expect(isProcessEnvRich({}, "linux")).toBe(true);
		expect(isProcessEnvRich({ PATH: "/usr/bin:/bin" }, "win32")).toBe(true);
	});

	test("darwin with the minimal launchd GUI PATH is NOT rich", () => {
		expect(
			isProcessEnvRich(
				{ PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
				"darwin",
			),
		).toBe(false);
	});

	test("darwin with empty or missing PATH is NOT rich", () => {
		expect(isProcessEnvRich({ PATH: "" }, "darwin")).toBe(false);
		expect(isProcessEnvRich({}, "darwin")).toBe(false);
	});

	test("darwin with homebrew on PATH is rich", () => {
		expect(
			isProcessEnvRich(
				{ PATH: "/opt/homebrew/bin:/usr/bin:/bin" },
				"darwin",
			),
		).toBe(true);
		expect(
			isProcessEnvRich(
				{ PATH: "/usr/local/bin:/usr/bin:/bin" },
				"darwin",
			),
		).toBe(true);
	});

	test("darwin with a user-install dir on PATH is rich", () => {
		const home = "/Users/alice";
		expect(
			isProcessEnvRich(
				{ PATH: `${home}/.local/bin:/usr/bin`, HOME: home },
				"darwin",
			),
		).toBe(true);
		expect(
			isProcessEnvRich(
				{ PATH: `${home}/.cargo/bin:/usr/bin`, HOME: home },
				"darwin",
			),
		).toBe(true);
	});

	test("darwin with only system dirs outside the minimal set is NOT rich", () => {
		// PATH looks different from the launchd fingerprint but still
		// doesn't include any of the user-install indicators. We
		// conservatively say "not rich" so we fall back to the spawn.
		expect(
			isProcessEnvRich({ PATH: "/some/other/dir:/usr/bin" }, "darwin"),
		).toBe(false);
	});
});
