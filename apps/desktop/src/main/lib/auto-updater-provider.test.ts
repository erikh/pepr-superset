import { describe, expect, mock, test } from "bun:test";
import {
	type PatchableProvider,
	patchProviderForReleaseTag,
} from "./auto-updater-provider";

describe("patchProviderForReleaseTag", () => {
	function makeFakeProvider(
		responseData: Record<string, unknown>,
	): PatchableProvider {
		return {
			token: "ghp_test_token",
			httpRequest: mock(async () =>
				JSON.stringify(responseData),
			) as PatchableProvider["httpRequest"],
			getLatestVersionInfo: mock(
				async () => ({}),
			) as PatchableProvider["getLatestVersionInfo"],
		};
	}

	test("overrides getLatestVersionInfo to fetch by release tag", async () => {
		const fakeRelease = {
			tag_name: "pepr-linux-x64-latest",
			name: "Pepr Linux x86_64 v1.5.6",
			assets: [
				{
					name: "latest-linux.yml",
					url: "https://api.github.com/repos/pepr-ai/superset/releases/assets/12345",
				},
			],
		};
		const provider = makeFakeProvider(fakeRelease);

		patchProviderForReleaseTag(provider, "pepr-linux-x64-latest");

		const result = await provider.getLatestVersionInfo(undefined);

		expect(result).toEqual(fakeRelease);

		const httpMock = provider.httpRequest as ReturnType<typeof mock>;
		expect(httpMock).toHaveBeenCalledTimes(1);

		const [url, headers, cancellationToken] = httpMock.mock.calls[0] as [
			URL,
			Record<string, string>,
			unknown,
		];
		expect(url.pathname).toBe(
			"/repos/pepr-ai/superset/releases/tags/pepr-linux-x64-latest",
		);
		expect(url.origin).toBe("https://api.github.com");
		expect(headers.authorization).toBe("token ghp_test_token");
		expect(headers.accept).toBe("application/vnd.github.v3+json");
		expect(cancellationToken).toBeUndefined();
	});

	test("uses the provider's current token (supports refresh)", async () => {
		const provider = makeFakeProvider({ tag_name: "t" });
		patchProviderForReleaseTag(provider, "pepr-linux-x64-latest");

		// Simulate token refresh
		provider.token = "ghp_refreshed";
		await provider.getLatestVersionInfo(undefined);

		const httpMock = provider.httpRequest as ReturnType<typeof mock>;
		const [, headers] = httpMock.mock.calls[0] as [URL, Record<string, string>];
		expect(headers.authorization).toBe("token ghp_refreshed");
	});

	test("constructs correct URL for macOS arm64 tag", async () => {
		const provider = makeFakeProvider({
			tag_name: "pepr-macos-arm64-latest",
		});
		patchProviderForReleaseTag(provider, "pepr-macos-arm64-latest");

		await provider.getLatestVersionInfo(undefined);

		const httpMock = provider.httpRequest as ReturnType<typeof mock>;
		const [url] = httpMock.mock.calls[0] as [URL];
		expect(url.pathname).toBe(
			"/repos/pepr-ai/superset/releases/tags/pepr-macos-arm64-latest",
		);
	});

	test("constructs correct URL for Linux aarch64 tag", async () => {
		const provider = makeFakeProvider({
			tag_name: "pepr-linux-aarch64-latest",
		});
		patchProviderForReleaseTag(provider, "pepr-linux-aarch64-latest");

		await provider.getLatestVersionInfo(undefined);

		const httpMock = provider.httpRequest as ReturnType<typeof mock>;
		const [url] = httpMock.mock.calls[0] as [URL];
		expect(url.pathname).toBe(
			"/repos/pepr-ai/superset/releases/tags/pepr-linux-aarch64-latest",
		);
	});
});
