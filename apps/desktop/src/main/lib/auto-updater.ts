import { EventEmitter } from "node:events";
import { arch as osArch, platform as osPlatform } from "node:os";
import { app, dialog } from "electron";
import { autoUpdater } from "electron-updater";
import { getProcessEnvWithShellPath } from "lib/trpc/routers/workspaces/utils/shell-env";
import { env } from "main/env.main";
import { setSkipQuitConfirmation } from "main/index";
import { AUTO_UPDATE_STATUS, type AutoUpdateStatus } from "shared/auto-update";
import { PLATFORM } from "shared/constants";
import { resolveGithubFeedToken } from "./auto-updater-auth";
import {
	GITHUB_OWNER,
	GITHUB_REPO,
	getReleaseTagForTarget,
} from "./auto-updater-feed";
import {
	type PatchableProvider,
	patchProviderForReleaseTag,
} from "./auto-updater-provider";

/** electron-updater internal: `clientPromise` is not part of the public API. */
interface AutoUpdaterInternal {
	clientPromise: Promise<PatchableProvider>;
}

// electron-updater's internal cache only self-invalidates when the remote
// sha512 differs from cached metadata, so a corrupt cached download (e.g.
// failed Squirrel install) gets retried indefinitely until the user
// manually reinstalls. Reach into the protected helper to clear it.
interface AppUpdaterInternals {
	downloadedUpdateHelper: { clear(): Promise<void> } | null;
}

async function clearCachedUpdate(reason: string): Promise<void> {
	const helper = (autoUpdater as unknown as AppUpdaterInternals)
		.downloadedUpdateHelper;
	if (!helper) return;
	try {
		await helper.clear();
		console.info(`[auto-updater] Cleared cached update (${reason})`);
	} catch (error) {
		console.error("[auto-updater] Failed to clear cached update:", error);
	}
}

const UPDATE_CHECK_INTERVAL_MS = 1000 * 60 * 60 * 4; // 4 hours

const UPDATE_RELEASE_TAG = getReleaseTagForTarget();
const IS_AUTO_UPDATE_PLATFORM =
	(PLATFORM.IS_MAC || PLATFORM.IS_LINUX) && UPDATE_RELEASE_TAG !== null;

export interface AutoUpdateStatusEvent {
	status: AutoUpdateStatus;
	version?: string;
	error?: string;
}

export const autoUpdateEmitter = new EventEmitter();

// Network errors that don't need to be shown to the user
// These are transient/expected and will resolve on retry
const SILENT_ERROR_PATTERNS = [
	"net::ERR_INTERNET_DISCONNECTED",
	"net::ERR_NETWORK_CHANGED",
	"net::ERR_CONNECTION_REFUSED",
	"net::ERR_NAME_NOT_RESOLVED",
	"net::ERR_CONNECTION_TIMED_OUT",
	"net::ERR_CONNECTION_RESET",
	"ENOTFOUND",
	"ETIMEDOUT",
	"ECONNREFUSED",
	"ECONNRESET",
];

function isNetworkError(error: Error | string): boolean {
	const message = typeof error === "string" ? error : error.message;
	return SILENT_ERROR_PATTERNS.some((pattern) => message.includes(pattern));
}

let currentStatus: AutoUpdateStatus = AUTO_UPDATE_STATUS.IDLE;
let currentVersion: string | undefined;
let isDismissed = false;

// Cached GitHub token for the update feed. Resolved once at
// setupAutoUpdater() time and refreshed on every checkForUpdates*()
// call so a token added to ~/.zshrc / ~/.bashrc after startup takes
// effect on the next check without requiring an app restart.
let cachedFeedAuthToken: string | null = null;

async function refreshFeedAuthToken(): Promise<void> {
	cachedFeedAuthToken = await resolveGithubFeedToken(
		getProcessEnvWithShellPath,
	);
	// Update the PrivateGitHubProvider's token in-place so it uses the
	// freshest value on the next request.  The provider is created by
	// setFeedURL and stashed in `clientPromise`.
	try {
		const internal = autoUpdater as unknown as AutoUpdaterInternal;
		const provider = await internal.clientPromise;
		if (provider && cachedFeedAuthToken != null) {
			provider.token = cachedFeedAuthToken;
		}
	} catch {
		// Provider not yet initialized — first check will pick up the token
	}
}

function emitStatus(
	status: AutoUpdateStatus,
	version?: string,
	error?: string,
): void {
	currentStatus = status;
	currentVersion = version;

	if (isDismissed && status === AUTO_UPDATE_STATUS.READY) {
		return;
	}

	autoUpdateEmitter.emit("status-changed", { status, version, error });
}

export function getUpdateStatus(): AutoUpdateStatusEvent {
	if (isDismissed && currentStatus === AUTO_UPDATE_STATUS.READY) {
		return { status: AUTO_UPDATE_STATUS.IDLE };
	}
	return { status: currentStatus, version: currentVersion };
}

export function installUpdate(): void {
	if (env.NODE_ENV === "development") {
		console.info("[auto-updater] Install skipped in dev mode");
		emitStatus(AUTO_UPDATE_STATUS.IDLE);
		return;
	}
	setSkipQuitConfirmation();
	autoUpdater.quitAndInstall(false, true);
}

export function dismissUpdate(): void {
	isDismissed = true;
	autoUpdateEmitter.emit("status-changed", { status: AUTO_UPDATE_STATUS.IDLE });
}

export function checkForUpdates(): void {
	if (env.NODE_ENV === "development" || !IS_AUTO_UPDATE_PLATFORM) {
		return;
	}
	isDismissed = false;
	emitStatus(AUTO_UPDATE_STATUS.CHECKING);
	void refreshFeedAuthToken()
		.then(() => autoUpdater.checkForUpdates())
		.catch((error) => {
			if (isNetworkError(error)) {
				console.info("[auto-updater] Network unavailable, will retry later");
				emitStatus(AUTO_UPDATE_STATUS.IDLE);
				return;
			}
			console.error("[auto-updater] Failed to check for updates:", error);
			emitStatus(AUTO_UPDATE_STATUS.ERROR, undefined, error.message);
		});
}

export function checkForUpdatesInteractive(): void {
	if (env.NODE_ENV === "development") {
		dialog.showMessageBox({
			type: "info",
			title: "Updates",
			message: "Auto-updates are disabled in development mode.",
		});
		return;
	}
	if (!IS_AUTO_UPDATE_PLATFORM) {
		dialog.showMessageBox({
			type: "info",
			title: "Updates",
			message: "Auto-updates are only available on macOS and Linux.",
		});
		return;
	}

	isDismissed = false;
	emitStatus(AUTO_UPDATE_STATUS.CHECKING);

	void refreshFeedAuthToken()
		.then(() => autoUpdater.checkForUpdates())
		.then((result) => {
			if (
				!result?.updateInfo ||
				result.updateInfo.version === app.getVersion()
			) {
				emitStatus(AUTO_UPDATE_STATUS.IDLE);
				dialog.showMessageBox({
					type: "info",
					title: "No Updates",
					message: "You're up to date!",
					detail: `Version ${app.getVersion()} is the latest version.`,
				});
			}
		})
		.catch((error) => {
			if (isNetworkError(error)) {
				console.info("[auto-updater] Network unavailable");
				emitStatus(AUTO_UPDATE_STATUS.IDLE);
				dialog.showMessageBox({
					type: "info",
					title: "No Internet Connection",
					message:
						"Unable to check for updates. Please check your internet connection.",
				});
				return;
			}
			console.error("[auto-updater] Failed to check for updates:", error);
			emitStatus(AUTO_UPDATE_STATUS.ERROR, undefined, error.message);
			dialog.showMessageBox({
				type: "error",
				title: "Update Error",
				message: "Failed to check for updates. Please try again later.",
			});
		});
}

export function simulateUpdateReady(): void {
	if (env.NODE_ENV !== "development") return;
	isDismissed = false;
	emitStatus(AUTO_UPDATE_STATUS.READY, "99.0.0-test");
}

export function simulateDownloading(): void {
	if (env.NODE_ENV !== "development") return;
	isDismissed = false;
	emitStatus(AUTO_UPDATE_STATUS.DOWNLOADING, "99.0.0-test");
}

export function simulateError(): void {
	if (env.NODE_ENV !== "development") return;
	isDismissed = false;
	emitStatus(
		AUTO_UPDATE_STATUS.ERROR,
		undefined,
		"Simulated error for testing",
	);
}

export function setupAutoUpdater(): void {
	if (env.NODE_ENV === "development" || !IS_AUTO_UPDATE_PLATFORM) {
		return;
	}

	if (UPDATE_RELEASE_TAG === null) {
		console.info(
			`[auto-updater] No release tag for platform=${osPlatform()} arch=${osArch()}; auto-update disabled.`,
		);
		return;
	}

	autoUpdater.autoDownload = true;
	autoUpdater.autoInstallOnAppQuit = true;
	autoUpdater.disableDifferentialDownload = true;

	// Use electron-updater's PrivateGitHubProvider which fetches release
	// assets via the GitHub API (not browser download URLs).  Browser
	// download URLs return 404 for private repos regardless of auth.
	autoUpdater.setFeedURL({
		provider: "github",
		owner: GITHUB_OWNER,
		repo: GITHUB_REPO,
		private: true,
	});

	// Patch the provider to resolve the platform-specific release tag
	// instead of the single "Latest" release on GitHub.
	const internal = autoUpdater as unknown as AutoUpdaterInternal;
	internal.clientPromise = internal.clientPromise.then((provider) => {
		patchProviderForReleaseTag(provider, UPDATE_RELEASE_TAG);
		return provider;
	});

	console.info(
		`[auto-updater] Initialized: version=${app.getVersion()}, platform=${osPlatform()}, arch=${osArch()}, releaseTag=${UPDATE_RELEASE_TAG}`,
	);

	// Best-effort token resolution at startup so the first scheduled
	// check already carries Authorization. `checkForUpdates*()` also
	// refreshes per-call, so a token exported after startup is picked
	// up without a restart.
	void refreshFeedAuthToken().then(() => {
		console.info(
			`[auto-updater] GitHub token for feed: ${cachedFeedAuthToken === null ? "none" : "present"}`,
		);
	});

	autoUpdater.on("error", (error) => {
		if (isNetworkError(error)) {
			console.info("[auto-updater] Network unavailable, will retry later");
			emitStatus(AUTO_UPDATE_STATUS.IDLE);
			return;
		}
		console.error(
			`[auto-updater] Error during update (currentVersion=${app.getVersion()}):`,
			error?.message || error,
		);
		void clearCachedUpdate(`error: ${error?.message ?? "unknown"}`);
		emitStatus(AUTO_UPDATE_STATUS.ERROR, undefined, error.message);
	});

	autoUpdater.on("checking-for-update", () => {
		console.info(
			`[auto-updater] Checking for updates... (currentVersion=${app.getVersion()}, releaseTag=${UPDATE_RELEASE_TAG})`,
		);
		emitStatus(AUTO_UPDATE_STATUS.CHECKING);
	});

	autoUpdater.on("update-available", (info) => {
		console.info(
			`[auto-updater] Update available: ${app.getVersion()} → ${info.version} (files: ${info.files?.map((f: { url: string }) => f.url).join(", ")})`,
		);
		emitStatus(AUTO_UPDATE_STATUS.DOWNLOADING, info.version);
	});

	autoUpdater.on("update-not-available", (info) => {
		console.info(
			`[auto-updater] No updates available (currentVersion=${app.getVersion()}, latestVersion=${info.version})`,
		);
		emitStatus(AUTO_UPDATE_STATUS.IDLE);
	});

	autoUpdater.on("download-progress", (progress) => {
		console.info(
			`[auto-updater] Download progress: ${progress.percent.toFixed(1)}% (${(progress.transferred / 1024 / 1024).toFixed(1)}MB / ${(progress.total / 1024 / 1024).toFixed(1)}MB)`,
		);
	});

	autoUpdater.on("update-downloaded", (info) => {
		console.info(
			`[auto-updater] Update downloaded: ${app.getVersion()} → ${info.version}. Ready to install.`,
		);
		emitStatus(AUTO_UPDATE_STATUS.READY, info.version);
	});

	const interval = setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
	interval.unref();

	if (app.isReady()) {
		void checkForUpdates();
	} else {
		app
			.whenReady()
			.then(() => checkForUpdates())
			.catch((error) => {
				console.error("[auto-updater] Failed to start update checks:", error);
			});
	}
}
