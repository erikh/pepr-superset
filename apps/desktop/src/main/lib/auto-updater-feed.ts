import { arch as osArch, platform as osPlatform } from "node:os";

export const GITHUB_OWNER = "pepr-ai";
export const GITHUB_REPO = "superset";

// Each platform+arch has its own rolling release tag on pepr-ai/superset.
// Partitioning releases per-arch avoids electron-builder's fixed latest-*.yml
// filename clobbering when multiple arches share one release. Linux uses
// the Linux ecosystem name `aarch64`; macOS uses Apple's `arm64`. macOS
// x86_64 is intentionally unsupported — the build matrix no longer ships
// that arch.
export function getReleaseTagForTarget(
	platform: NodeJS.Platform = osPlatform(),
	arch: string = osArch(),
): string | null {
	if (platform === "darwin" && arch === "arm64")
		return "pepr-macos-arm64-latest";
	if (platform === "linux" && arch === "x64") return "pepr-linux-x64-latest";
	if (platform === "linux" && arch === "arm64")
		return "pepr-linux-aarch64-latest";
	return null;
}
