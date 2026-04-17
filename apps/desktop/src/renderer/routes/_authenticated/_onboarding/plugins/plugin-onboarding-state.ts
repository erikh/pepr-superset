const STORAGE_KEY = "superset.plugin-onboarding-seen";

export function hasSeenPluginOnboarding(): boolean {
	try {
		return localStorage.getItem(STORAGE_KEY) === "true";
	} catch {
		// If storage is unavailable, treat as seen so we don't block forever.
		return true;
	}
}

export function markPluginOnboardingSeen(): void {
	try {
		localStorage.setItem(STORAGE_KEY, "true");
	} catch {
		// best-effort
	}
}

export type OnboardingGateDecision =
	| { action: "wait" }
	| { action: "redirect" }
	| { action: "mark-seen-and-continue" }
	| { action: "continue" };

/**
 * Pure gating decision for the welcome route. Kept free of React and
 * localStorage so it can be unit-tested against every branch.
 */
export function decidePluginOnboardingGate(input: {
	seen: boolean;
	isLoading: boolean;
	pluginCount: number;
}): OnboardingGateDecision {
	if (input.seen) return { action: "continue" };
	if (input.isLoading) return { action: "wait" };
	if (input.pluginCount > 0) return { action: "mark-seen-and-continue" };
	return { action: "redirect" };
}
