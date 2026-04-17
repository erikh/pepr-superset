// Regression tests for auth-functions token persistence.
//
// Bug: users were seeing the GitHub OAuth flow every time Superset
// started, which means the token round-trip (saveToken → loadToken)
// was silently failing across restarts. loadToken() catches every
// error and returns `{ token: null, expiresAt: null }`, so any
// failure in decrypt / readFile / path resolution shows up to the
// user as "please sign in" without a log line to explain why.
//
// The invariant we want is simple: a token written via saveToken
// must be readable via loadToken in a fresh module load, using a
// stable machine id. This test locks that down.

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

// Set SUPERSET_HOME_DIR BEFORE any import that transitively loads
// app-environment.ts — TOKEN_FILE is a const captured at module load.
// `beforeAll` runs AFTER top-level awaits, so we have to do this at
// file scope, not inside a hook.
const tmpHome = mkdtempSync(join(tmpdir(), "superset-auth-test-"));
const originalHome = process.env.SUPERSET_HOME_DIR;
process.env.SUPERSET_HOME_DIR = tmpHome;

afterAll(() => {
	if (originalHome === undefined) {
		delete process.env.SUPERSET_HOME_DIR;
	} else {
		process.env.SUPERSET_HOME_DIR = originalHome;
	}
	if (existsSync(tmpHome)) {
		rmSync(tmpHome, { recursive: true, force: true });
	}
});

const { TOKEN_FILE, loadToken, saveToken } = await import("./auth-functions");

describe("auth-functions token persistence", () => {
	beforeEach(() => {
		if (existsSync(TOKEN_FILE)) {
			rmSync(TOKEN_FILE, { force: true });
		}
	});

	afterEach(() => {
		if (existsSync(TOKEN_FILE)) {
			rmSync(TOKEN_FILE, { force: true });
		}
	});

	test("TOKEN_FILE resolves under SUPERSET_HOME_DIR", () => {
		expect(TOKEN_FILE.startsWith(tmpHome + sep)).toBe(true);
		expect(TOKEN_FILE.endsWith("auth-token.enc")).toBe(true);
	});

	test("saveToken then loadToken returns the same token (restart invariant)", async () => {
		const token = "gho_test_token_12345";
		const expiresAt = "2099-01-01T00:00:00.000Z";

		await saveToken({ token, expiresAt });
		expect(existsSync(TOKEN_FILE)).toBe(true);

		const loaded = await loadToken();
		expect(loaded.token).toBe(token);
		expect(loaded.expiresAt).toBe(expiresAt);
	});

	test("loadToken returns nulls when no token file exists", async () => {
		const loaded = await loadToken();
		expect(loaded).toEqual({ token: null, expiresAt: null });
	});

	test("saveToken overwrites a prior token (no stale data)", async () => {
		await saveToken({ token: "first", expiresAt: "2099-01-01T00:00:00.000Z" });
		await saveToken({
			token: "second",
			expiresAt: "2099-12-31T00:00:00.000Z",
		});

		const loaded = await loadToken();
		expect(loaded.token).toBe("second");
		expect(loaded.expiresAt).toBe("2099-12-31T00:00:00.000Z");
	});

	test("saved token file is not plaintext (encryption on disk)", async () => {
		const token = "gho_secret_token_should_not_appear_on_disk";
		await saveToken({ token, expiresAt: "2099-01-01T00:00:00.000Z" });

		const raw = await Bun.file(TOKEN_FILE).bytes();
		const asString = new TextDecoder().decode(raw);
		expect(asString).not.toContain(token);
	});
});
