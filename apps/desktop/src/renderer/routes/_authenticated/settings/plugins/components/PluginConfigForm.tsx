// Renders an auto-form for a plugin's declared configSchema. The
// schema + current values come from the `pluginConfig.list` tRPC
// query; the renderer never sees secret plaintext — for secret
// fields, `secretsSet[key]` is a bool and the field renders as
// "****** (set)" with a "Clear" action and a replace input.
//
// Dirty state is tracked per-field; Save fires one `update` mutation
// per dirty field, sequentially, and invalidates `list`. All plugin
// config changes take effect after an app restart (the plugin's own
// snapshot of values is captured in `register()` at startup), so a
// "restart required" banner surfaces once any field has been
// successfully saved.

import { Alert, AlertDescription, AlertTitle } from "@superset/ui/alert";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { Skeleton } from "@superset/ui/skeleton";
import { toast } from "@superset/ui/sonner";
import { Switch } from "@superset/ui/switch";
import { useMemo, useState } from "react";
import {
	HiOutlineArrowPath,
	HiOutlineExclamationTriangle,
	HiOutlinePuzzlePiece,
} from "react-icons/hi2";
import { electronTrpc } from "renderer/lib/electron-trpc";

type PrimitiveValue = string | number | boolean | null;

interface PluginConfigFormProps {
	pkg: string;
}

interface PluginSchemaField {
	key: string;
	type: "string" | "number" | "boolean" | "secret";
	label: string;
	description?: string;
	default?: string | number | boolean | null;
	required?: boolean;
	placeholder?: string;
}

interface PluginListEntry {
	pkg: string;
	pluginDir: string;
	schema: readonly PluginSchemaField[];
	values: Record<string, PrimitiveValue>;
	secretsSet: Record<string, boolean>;
}

function formatDefault(
	value: string | number | boolean | null | undefined,
): string {
	if (value === null || value === undefined) return "(none)";
	if (typeof value === "string" && value.length === 0) return "(empty)";
	return String(value);
}

export function PluginConfigForm({ pkg }: PluginConfigFormProps) {
	const utils = electronTrpc.useContext();
	const { data, isLoading } = electronTrpc.pluginConfig.list.useQuery();
	const updateMutation = electronTrpc.pluginConfig.update.useMutation();

	const [dirty, setDirty] = useState<Record<string, PrimitiveValue>>({});
	const [restartRequired, setRestartRequired] = useState(false);
	const restartMutation = electronTrpc.settings.restartApp.useMutation();

	const entry: PluginListEntry | undefined = useMemo(() => {
		return (data?.plugins ?? []).find((p) => p.pkg === pkg) as
			| PluginListEntry
			| undefined;
	}, [data, pkg]);

	if (isLoading) {
		return (
			<div className="flex flex-col gap-6 max-w-2xl">
				<Skeleton className="h-8 w-48" />
				<Skeleton className="h-40 w-full" />
			</div>
		);
	}

	if (entry === undefined) {
		return (
			<div className="flex flex-col gap-6 max-w-2xl">
				<div className="flex items-start gap-3">
					<HiOutlinePuzzlePiece className="h-6 w-6 text-muted-foreground mt-1" />
					<div>
						<h2 className="text-xl font-semibold">Plugin configuration</h2>
						<p className="text-sm text-muted-foreground mt-1">
							Plugin <code className="text-xs">{pkg}</code> is not currently
							loaded, or has no declared configSchema.
						</p>
					</div>
				</div>
			</div>
		);
	}

	const encryptionAvailable = data?.encryptionAvailable ?? false;

	function currentValue(field: PluginSchemaField): PrimitiveValue {
		if (field.key in dirty) return dirty[field.key];
		if (field.type === "secret") {
			// Never round-trip plaintext; secrets show as a placeholder.
			return null;
		}
		const existing = entry?.values[field.key];
		if (existing !== undefined) return existing;
		return field.default ?? null;
	}

	function onChange(field: PluginSchemaField, value: PrimitiveValue) {
		setDirty((prev) => ({ ...prev, [field.key]: value }));
	}

	function onClearSecret(field: PluginSchemaField) {
		setDirty((prev) => ({ ...prev, [field.key]: null }));
	}

	async function onSave() {
		if (entry === undefined) return;
		const keys = Object.keys(dirty);
		if (keys.length === 0) return;
		try {
			for (const key of keys) {
				const value = dirty[key];
				// Skip empty-string for secret fields — the host rejects
				// these as a safety measure; dropping dirty state for the
				// key is equivalent to a no-op.
				const field = entry.schema.find((f) => f.key === key);
				if (field === undefined) continue;
				if (field.type === "secret" && value === "") continue;
				await updateMutation.mutateAsync({
					pkg: entry.pkg,
					key,
					value,
				});
			}
			toast.success(`Saved ${keys.length} change(s)`);
			setDirty({});
			setRestartRequired(true);
			await utils.pluginConfig.list.invalidate();
		} catch (error) {
			toast.error(
				`Save failed: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	const isDirty = Object.keys(dirty).length > 0;

	return (
		<div className="flex flex-col gap-6 max-w-2xl">
			<div className="flex items-start gap-3">
				<HiOutlinePuzzlePiece className="h-6 w-6 text-muted-foreground mt-1" />
				<div>
					<h2 className="text-xl font-semibold">{entry.pkg}</h2>
					<p className="text-sm text-muted-foreground mt-1">
						Settings for this plugin. Changes take effect after Superset is
						restarted.
					</p>
				</div>
			</div>

			{!encryptionAvailable &&
				entry.schema.some((f) => f.type === "secret") && (
					<Alert variant="destructive">
						<HiOutlineExclamationTriangle className="h-4 w-4" />
						<AlertTitle>Secure storage is unavailable</AlertTitle>
						<AlertDescription>
							Secrets for this plugin will be stored in plaintext on disk.
							Install a keyring service (libsecret / kwallet / Keychain) or run
							Superset from a graphical session to enable encryption.
						</AlertDescription>
					</Alert>
				)}

			{restartRequired && (
				<Alert>
					<HiOutlineArrowPath className="h-4 w-4" />
					<AlertTitle>Restart required</AlertTitle>
					<AlertDescription className="flex items-center justify-between gap-3">
						<span>
							Plugin configuration changes take effect after Superset is
							restarted.
						</span>
						<Button
							size="sm"
							onClick={() => restartMutation.mutate()}
							disabled={restartMutation.isPending}
						>
							{restartMutation.isPending ? "Restarting…" : "Restart now"}
						</Button>
					</AlertDescription>
				</Alert>
			)}

			<div className="flex flex-col gap-5">
				{entry.schema.map((field) => {
					const value = currentValue(field);
					const isSet = entry.secretsSet[field.key] === true;
					const description = field.description;

					return (
						<div key={field.key} className="flex flex-col gap-1.5">
							<Label htmlFor={`plugin-field-${field.key}`} className="text-sm">
								{field.label}
								{field.required && (
									<span className="text-red-500 ml-0.5">*</span>
								)}
							</Label>
							{description && (
								<p className="text-xs text-muted-foreground">{description}</p>
							)}

							{field.type === "string" && (
								<Input
									id={`plugin-field-${field.key}`}
									type="text"
									placeholder={field.placeholder}
									value={
										typeof value === "string" ? value : (value ?? "").toString()
									}
									onChange={(e) => onChange(field, e.target.value)}
								/>
							)}

							{field.type === "number" && (
								<Input
									id={`plugin-field-${field.key}`}
									type="number"
									placeholder={field.placeholder}
									value={
										typeof value === "number"
											? value
											: value === null
												? ""
												: Number(value)
									}
									onChange={(e) => {
										const raw = e.target.value;
										if (raw.length === 0) {
											onChange(field, null);
											return;
										}
										const n = Number(raw);
										onChange(field, Number.isFinite(n) ? n : null);
									}}
								/>
							)}

							{field.type === "boolean" && (
								<div className="flex items-center gap-2 h-9">
									<Switch
										id={`plugin-field-${field.key}`}
										checked={Boolean(value)}
										onCheckedChange={(checked) => onChange(field, checked)}
									/>
								</div>
							)}

							{field.type === "secret" && (
								<div className="flex items-center gap-2">
									<Input
										id={`plugin-field-${field.key}`}
										type="password"
										placeholder={
											isSet
												? "********** (already set — type to replace)"
												: (field.placeholder ?? "")
										}
										value={typeof value === "string" ? value : ""}
										onChange={(e) => onChange(field, e.target.value)}
									/>
									{isSet && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											onClick={() => onClearSecret(field)}
										>
											Clear
										</Button>
									)}
								</div>
							)}

							<p className="text-[10px] text-muted-foreground/70">
								default: <code>{formatDefault(field.default)}</code>
							</p>
						</div>
					);
				})}
			</div>

			<div className="flex items-center gap-2 pt-2 border-t">
				<Button
					onClick={onSave}
					disabled={!isDirty || updateMutation.isPending}
				>
					{updateMutation.isPending ? "Saving…" : "Save changes"}
				</Button>
				<Button
					variant="ghost"
					onClick={() => setDirty({})}
					disabled={!isDirty || updateMutation.isPending}
				>
					Discard
				</Button>
				<span className="text-xs text-muted-foreground ml-auto">
					loaded from <code className="text-[10px]">{entry.pluginDir}</code>
				</span>
			</div>
		</div>
	);
}
