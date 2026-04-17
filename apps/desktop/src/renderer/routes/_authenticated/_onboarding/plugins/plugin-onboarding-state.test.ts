import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

const storage = new Map<string, string>();
const mockLocalStorage = {
	getItem: mock((key: string) => storage.get(key) ?? null),
	setItem: mock((key: string, value: string) => storage.set(key, value)),
	removeItem: mock((key: string) => storage.delete(key)),
	clear: mock(() => storage.clear()),
	get length() {
		return storage.size;
	},
	key: mock((_index: number) => null as string | null),
};

Object.defineProperty(globalThis, "localStorage", {
	value: mockLocalStorage,
	writable: true,
	configurable: true,
});

const {
	hasSeenPluginOnboarding,
	markPluginOnboardingSeen,
	decidePluginOnboardingGate,
} = await import("./plugin-onboarding-state");

beforeEach(() => {
	storage.clear();
	mockLocalStorage.getItem.mockClear();
	mockLocalStorage.setItem.mockClear();
});

afterEach(() => {
	storage.clear();
});

describe("plugin-onboarding-state", () => {
	it("returns false when the flag has never been set", () => {
		expect(hasSeenPluginOnboarding()).toBe(false);
	});

	it("returns true after markPluginOnboardingSeen()", () => {
		markPluginOnboardingSeen();
		expect(hasSeenPluginOnboarding()).toBe(true);
	});

	it("persists the flag under a stable key", () => {
		markPluginOnboardingSeen();
		expect(storage.get("superset.plugin-onboarding-seen")).toBe("true");
	});

	it("treats a non-'true' value as not seen", () => {
		storage.set("superset.plugin-onboarding-seen", "false");
		expect(hasSeenPluginOnboarding()).toBe(false);
	});

	it("fails safe to 'seen' when localStorage throws on read", () => {
		mockLocalStorage.getItem.mockImplementationOnce(() => {
			throw new Error("storage unavailable");
		});
		expect(hasSeenPluginOnboarding()).toBe(true);
	});

	it("does not throw when localStorage throws on write", () => {
		mockLocalStorage.setItem.mockImplementationOnce(() => {
			throw new Error("storage unavailable");
		});
		expect(() => markPluginOnboardingSeen()).not.toThrow();
	});
});

describe("decidePluginOnboardingGate", () => {
	it("continues immediately when the flag is already set", () => {
		expect(
			decidePluginOnboardingGate({
				seen: true,
				isLoading: true,
				pluginCount: 0,
			}),
		).toEqual({ action: "continue" });
	});

	it("waits while the plugin list query is loading", () => {
		expect(
			decidePluginOnboardingGate({
				seen: false,
				isLoading: true,
				pluginCount: 0,
			}),
		).toEqual({ action: "wait" });
	});

	it("redirects to /plugins when unseen and zero plugins are installed", () => {
		expect(
			decidePluginOnboardingGate({
				seen: false,
				isLoading: false,
				pluginCount: 0,
			}),
		).toEqual({ action: "redirect" });
	});

	it("auto-marks seen when plugins are already installed", () => {
		expect(
			decidePluginOnboardingGate({
				seen: false,
				isLoading: false,
				pluginCount: 2,
			}),
		).toEqual({ action: "mark-seen-and-continue" });
	});
});
