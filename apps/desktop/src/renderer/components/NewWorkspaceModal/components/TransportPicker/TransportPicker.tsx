// Transport radio-group for the New Workspace modal.
//
// Sources the list of available transports from `plugins.list`
// (filtered to those that declared a `transport` field on their
// plugin object). Each non-local option resolves to an ssh:// URL
// persisted on the workspace row as `transportHost`; the plugin
// parses that URL at hook-dispatch time to decide which remote
// server to talk to. Authentication uses the local ssh-agent
// ($SSH_AUTH_SOCK); the plugin no longer offers key-file config.
//
// When no transport plugins are installed, the component renders
// nothing — the draft already defaults to "local" and the single
// radio would be visual noise.

import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { RadioGroup, RadioGroupItem } from "@superset/ui/radio-group";
import { useEffect, useMemo } from "react";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { useNewWorkspaceModalDraft } from "../../NewWorkspaceModalDraftContext";

interface TransportOption {
	value: string; // plugin name, or "local"
	label: string;
	description: string;
	defaultUrl: string | null;
}

/**
 * Build a sensible starting ssh URL for a plugin transport from
 * whatever `pluginConfig` values the plugin exposes. Legacy
 * versions of the wsh plugin surfaced `host`/`port`/`username` as
 * configSchema fields; if any are still present we use them to
 * seed the URL input. Newer plugins won't have these fields and
 * the caller gets an empty string they can type into.
 */
function buildDefaultUrl(
	values: Record<string, string | number | boolean | null> | undefined,
): string | null {
	if (!values) return null;
	const host = typeof values.host === "string" ? values.host : null;
	const port = typeof values.port === "number" ? values.port : null;
	const username =
		typeof values.username === "string" && values.username.length > 0
			? values.username
			: null;
	if (host === null && port === null) return null;
	const user = username ?? "wsh";
	if (host !== null && port !== null) return `ssh://${user}@${host}:${port}`;
	if (host !== null) return `ssh://${user}@${host}`;
	return null;
}

function isValidSshUrl(value: string): boolean {
	if (value.length === 0) return false;
	const withScheme = value.startsWith("ssh://") ? value : `ssh://${value}`;
	try {
		const url = new URL(withScheme);
		if (url.hostname.length === 0) return false;
		if (url.port.length > 0) {
			const p = Number.parseInt(url.port, 10);
			if (!Number.isFinite(p) || p <= 0 || p > 65535) return false;
		}
		return true;
	} catch {
		return false;
	}
}

export function TransportPicker() {
	const { draft, updateDraft } = useNewWorkspaceModalDraft();
	const { data: pluginList } = electronTrpc.plugins.list.useQuery();
	const { data: pluginConfig } = electronTrpc.pluginConfig.list.useQuery();

	const transportPlugins = useMemo(
		() =>
			(pluginList?.plugins ?? []).filter(
				(p) => p.transport !== null && p.status === "loaded",
			),
		[pluginList],
	);

	const options: TransportOption[] = useMemo(
		() => [
			{
				value: "local",
				label: "Local",
				description: "Run against the local filesystem.",
				defaultUrl: null,
			},
			...transportPlugins.map((p) => {
				const entry = (pluginConfig?.plugins ?? []).find(
					(c) => c.pkg === p.name,
				);
				return {
					value: p.name,
					label: p.transport?.name ?? p.name,
					description: p.transport?.description ?? "",
					defaultUrl: buildDefaultUrl(entry?.values),
				};
			}),
		],
		[transportPlugins, pluginConfig],
	);

	// When the user picks a plugin transport for the first time (no
	// transportHost in the draft yet) seed the URL input with the
	// plugin's configSchema-derived default so they don't have to type
	// from scratch. Never clobber a value they've already edited.
	useEffect(() => {
		if (draft.transport === "local") return;
		if (draft.transportHost !== null && draft.transportHost.length > 0) return;
		const option = options.find((o) => o.value === draft.transport);
		if (option?.defaultUrl) {
			updateDraft({ transportHost: option.defaultUrl });
		}
	}, [draft.transport, draft.transportHost, options, updateDraft]);

	if (transportPlugins.length === 0) {
		return null;
	}

	const onChange = (value: string) => {
		if (value === "local") {
			updateDraft({ transport: "local", transportHost: null });
			return;
		}
		const option = options.find((o) => o.value === value);
		updateDraft({
			transport: value,
			transportHost: option?.defaultUrl ?? null,
		});
	};

	const isNonLocal = draft.transport !== "local";
	const currentUrl = draft.transportHost ?? "";
	const urlInvalid =
		isNonLocal && currentUrl.length > 0 && !isValidSshUrl(currentUrl);
	const urlEmpty = isNonLocal && currentUrl.length === 0;

	return (
		<div className="flex flex-col gap-2 px-4 pt-3 pb-1">
			<Label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
				Transport
			</Label>
			<RadioGroup
				value={draft.transport}
				onValueChange={onChange}
				className="flex flex-col gap-1.5"
			>
				{options.map((option) => (
					<label
						key={option.value}
						htmlFor={`transport-option-${option.value}`}
						className="flex items-center gap-2.5 cursor-pointer rounded-md px-2 py-1.5 hover:bg-accent/40"
					>
						<RadioGroupItem
							id={`transport-option-${option.value}`}
							value={option.value}
						/>
						<span className="text-sm font-medium">{option.label}</span>
						{option.description && (
							<span className="text-xs text-muted-foreground ml-auto truncate">
								{option.description}
							</span>
						)}
					</label>
				))}
			</RadioGroup>

			{isNonLocal && (
				<div className="flex flex-col gap-1 mt-2 mx-2">
					<Label
						htmlFor="transport-ssh-url"
						className="text-xs font-medium text-muted-foreground"
					>
						SSH URL
					</Label>
					<Input
						id="transport-ssh-url"
						type="text"
						placeholder="ssh://wsh@host:port"
						value={currentUrl}
						onChange={(e) => updateDraft({ transportHost: e.target.value })}
						className="font-mono text-xs"
						aria-invalid={urlInvalid || undefined}
					/>
					{urlInvalid && (
						<p className="text-[11px] text-destructive">
							Expected an ssh:// URL, e.g. <code>ssh://wsh@127.0.0.1:22</code>
						</p>
					)}
					{urlEmpty && (
						<p className="text-[11px] text-destructive">
							An SSH URL is required for this transport.
						</p>
					)}
					<p className="text-[11px] text-muted-foreground/70">
						Authentication uses your local ssh-agent ($SSH_AUTH_SOCK). If the
						workspace branch doesn&apos;t exist on the remote, it will be
						created from the Base branch selected below.
					</p>
				</div>
			)}
		</div>
	);
}
