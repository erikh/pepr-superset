import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// These tests validate the fork-owned workflow files in .github/. They
// are string-based (not a full YAML parser) because the invariants we
// care about are surface-level: specific keys, steps, and matrix
// entries must be present or absent. String matching keeps the test
// dependency-free and fast.

const REPO_ROOT = join(import.meta.dir, "../../../../..");

const read = (rel: string): string => {
	const abs = join(REPO_ROOT, rel);
	if (!existsSync(abs)) {
		throw new Error(`expected file ${rel} to exist (resolved to ${abs})`);
	}
	return readFileSync(abs, "utf8");
};

describe("fork workflow files", () => {
	describe("build-matrix.yml", () => {
		const content = read(".github/workflows/build-matrix.yml");

		test("ships macOS arm64", () => {
			expect(content).toContain("macOS arm64 (DMG)");
			expect(content).toContain("superset-macos-arm64");
		});

		test("does NOT ship macOS x86_64", () => {
			expect(content.includes("macOS x86_64")).toBe(false);
			expect(content.includes("superset-macos-x64")).toBe(false);
		});

		test("still ships both Linux arches", () => {
			expect(content).toContain("superset-linux-x64");
			expect(content).toContain("superset-linux-aarch64");
		});
	});

	describe("sync-upstream.yml", () => {
		const content = read(".github/workflows/sync-upstream.yml");

		test("installs Claude Code CLI before rebasing", () => {
			expect(content).toContain("Install Claude Code");
			expect(content).toContain("@anthropic-ai/claude-code");
		});

		test("rebase step delegates to claude-rebase.sh", () => {
			expect(content).toContain(".github/scripts/claude-rebase.sh");
		});

		test("passes CLAUDE_CODE_OAUTH_TOKEN to the rebase step, not ANTHROPIC_API_KEY", () => {
			// Avoid putting ${{ ... }} in a JS string literal (Biome complains).
			// Check that the secret and the env var both appear; that's enough
			// to prove the rebase step is wired to the OAuth token secret.
			expect(content).toContain("CLAUDE_CODE_OAUTH_TOKEN");
			expect(content).toContain("secrets.CLAUDE_CODE_OAUTH_TOKEN");
			expect(content.includes("ANTHROPIC_API_KEY")).toBe(false);
		});

		test("release matrix includes the three supported arches", () => {
			expect(content).toContain("pepr-linux-x64-latest");
			expect(content).toContain("pepr-linux-aarch64-latest");
			expect(content).toContain("pepr-macos-arm64-latest");
		});

		test("release matrix does NOT include retired macOS x64", () => {
			expect(content.includes("pepr-macos-x64-latest")).toBe(false);
			expect(content.includes("superset-macos-x64")).toBe(false);
		});

		test("still re-disables upstream workflows after sync", () => {
			expect(content).toContain("Re-disable upstream workflows");
		});

		test("still prunes old releases but preserves rolling tags", () => {
			expect(content).toContain("Prune releases older than 30 days");
			expect(content).toContain("pepr-.*-latest");
		});

		test("force_release input is still wired", () => {
			expect(content).toContain("force_release");
		});
	});

	describe("fork-build.yml", () => {
		const content = read(".github/workflows/fork-build.yml");

		test("gates on upstream CI passing", () => {
			expect(content).toContain("Check upstream CI");
			expect(content).toContain("completed success");
		});

		test("calls the shared build-matrix workflow", () => {
			expect(content).toContain("./.github/workflows/build-matrix.yml");
		});
	});

	describe(".github/prompts/rebase-conflicts.md", () => {
		const content = read(".github/prompts/rebase-conflicts.md");

		test("forbids touching the auth layer", () => {
			const lowered = content.toLowerCase();
			expect(lowered).toContain("superset's auth layer");
			expect(lowered).toContain("never touch");
		});

		test("names fork-owned areas so Claude keeps their side", () => {
			expect(content).toContain("packages/plugin-api");
			expect(content).toContain("apps/desktop/src/main/lib/plugins");
		});

		test("instructs Claude not to run git state-changing commands", () => {
			expect(content).toContain("git add");
			expect(content).toContain("git rebase --continue");
		});

		test("warns that drizzle files must be preserved as upstream-generated", () => {
			expect(content).toContain("packages/db/drizzle");
		});
	});

	describe(".github/scripts/claude-rebase.sh", () => {
		const content = read(".github/scripts/claude-rebase.sh");

		test("requires TARGET_SHA", () => {
			expect(content).toContain("TARGET_SHA");
		});

		test("respects a CLAUDE_BIN override for tests", () => {
			expect(content).toContain("CLAUDE_BIN");
		});

		test("aborts the rebase on unrecoverable failure", () => {
			expect(content).toContain("git rebase --abort");
		});

		test("checks for leftover conflict markers after Claude edits", () => {
			expect(content).toContain("has_conflict_markers");
		});

		test("caps iterations via REBASE_MAX_ITERS", () => {
			expect(content).toContain("REBASE_MAX_ITERS");
		});
	});
});
