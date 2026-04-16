import { parseWshUrl } from "@pepr-ai/superset-plugin-api";

export type WshUrlValidationResult =
	| { ok: true }
	| { ok: false; reason: string };

/**
 * Validates a user-entered wsh URL for the New Project form. The
 * backend also rejects pathless URLs, but we mirror the check
 * client-side so the Create button disables immediately instead of
 * firing a round-trip just to surface the same error. Extracted from
 * WshTab.tsx so it can be unit-tested without React / Electron /
 * tRPC deps.
 */
export function validateWshUrl(raw: string): WshUrlValidationResult {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return { ok: false, reason: "Enter a wsh URL." };
	}
	let parsed: ReturnType<typeof parseWshUrl>;
	try {
		parsed = parseWshUrl(trimmed);
	} catch (error) {
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
	if (parsed.path.replace(/\/+/g, "").length === 0) {
		return {
			ok: false,
			reason: "URL must include a repo path, e.g. wsh://wsh@host:22/myrepo",
		};
	}
	return { ok: true };
}
