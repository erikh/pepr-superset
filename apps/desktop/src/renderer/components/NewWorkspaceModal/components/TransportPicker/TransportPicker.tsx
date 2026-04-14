// Transport radio-group for the New Workspace modal. Sources the
// list of available transports from `plugins.list` (filtered to
// those that declared a `transport` field on their plugin object).
// Host labels are pulled from `pluginConfig.list` so the radio can
// show e.g. "wsh @ 127.0.0.1:34741" without the user having to
// know which field in the plugin's settings carries the endpoint.
//
// When no transport plugins are installed, the component renders
// nothing — the draft already defaults to "local" and the single
// radio would be visual noise.

import { Label } from "@superset/ui/label";
import { RadioGroup, RadioGroupItem } from "@superset/ui/radio-group";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { useNewWorkspaceModalDraft } from "../../NewWorkspaceModalDraftContext";

interface TransportOption {
	value: string; // plugin name, or "local"
	label: string;
	description: string;
	host: string | null;
}

function formatHost(
	values: Record<string, string | number | boolean | null> | undefined,
): string | null {
	if (!values) return null;
	const host = typeof values.host === "string" ? values.host : null;
	const port = typeof values.port === "number" ? values.port : null;
	if (host === null && port === null) return null;
	if (host !== null && port !== null) return `${host}:${port}`;
	return host ?? (port !== null ? `:${port}` : null);
}

export function TransportPicker() {
	const { draft, updateDraft } = useNewWorkspaceModalDraft();
	const { data: pluginList } = electronTrpc.plugins.list.useQuery();
	const { data: pluginConfig } = electronTrpc.pluginConfig.list.useQuery();

	const transportPlugins = (pluginList?.plugins ?? []).filter(
		(p) => p.transport !== null && p.status === "loaded",
	);

	if (transportPlugins.length === 0) {
		return null;
	}

	const options: TransportOption[] = [
		{
			value: "local",
			label: "Local",
			description: "Run against the local filesystem.",
			host: null,
		},
		...transportPlugins.map((p) => {
			const entry = (pluginConfig?.plugins ?? []).find(
				(c) => c.pkg === p.name,
			);
			return {
				value: p.name,
				label: p.transport?.name ?? p.name,
				description: p.transport?.description ?? "",
				host: formatHost(entry?.values),
			};
		}),
	];

	const onChange = (value: string) => {
		if (value === "local") {
			updateDraft({ transport: "local", transportHost: null });
			return;
		}
		const option = options.find((o) => o.value === value);
		updateDraft({
			transport: value,
			transportHost: option?.host ?? null,
		});
	};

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
						className="flex items-center gap-2.5 cursor-pointer rounded-md px-2 py-1.5 hover:bg-accent/40"
					>
						<RadioGroupItem value={option.value} />
						<span className="text-sm font-medium">{option.label}</span>
						{option.host !== null && (
							<span className="text-xs text-muted-foreground font-mono">
								@ {option.host}
							</span>
						)}
						{option.description && (
							<span className="text-xs text-muted-foreground ml-auto truncate">
								{option.description}
							</span>
						)}
					</label>
				))}
			</RadioGroup>
		</div>
	);
}
