import { Alert, AlertDescription, AlertTitle } from "@superset/ui/alert";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { Skeleton } from "@superset/ui/skeleton";
import { toast } from "@superset/ui/sonner";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@superset/ui/table";
import { useState } from "react";
import {
	HiOutlineArrowPath,
	HiOutlineKey,
	HiOutlinePuzzlePiece,
	HiOutlineTrash,
} from "react-icons/hi2";
import { electronTrpc } from "renderer/lib/electron-trpc";

type PluginStatus = "loaded" | "failed" | "unknown";

interface PluginRow {
	name: string;
	declaredVersion: string;
	status: PluginStatus;
	installedVersion: string | null;
	error: string | null;
}

function statusLabel(status: PluginStatus): string {
	switch (status) {
		case "loaded":
			return "Active";
		case "failed":
			return "Failed";
		case "unknown":
			return "Pending restart";
	}
}

function statusColor(status: PluginStatus): string {
	switch (status) {
		case "loaded":
			return "text-emerald-600 dark:text-emerald-400";
		case "failed":
			return "text-red-600 dark:text-red-400";
		case "unknown":
			return "text-amber-600 dark:text-amber-400";
	}
}

export function PluginsSettings() {
	const utils = electronTrpc.useContext();
	const { data, isLoading } = electronTrpc.plugins.list.useQuery();
	const installMutation = electronTrpc.plugins.install.useMutation();
	const uninstallMutation = electronTrpc.plugins.uninstall.useMutation();
	const restartMutation = electronTrpc.settings.restartApp.useMutation();

	const [packageName, setPackageName] = useState("");
	const [packageVersion, setPackageVersion] = useState("");
	const [restartRequired, setRestartRequired] = useState(false);

	const plugins: PluginRow[] = (data?.plugins ?? []).map((p) => ({
		name: p.name,
		declaredVersion: p.declaredVersion,
		status: p.status as PluginStatus,
		installedVersion: p.installedVersion,
		error: p.error,
	}));
	const pluginsDir = data?.pluginsDir ?? "~/.superset/plugins";
	const githubAuthAvailable = data?.githubAuthAvailable ?? false;

	async function handleInstall(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmedName = packageName.trim();
		if (trimmedName.length === 0) return;
		const trimmedVersion = packageVersion.trim();
		try {
			const result = await installMutation.mutateAsync({
				name: trimmedName,
				version: trimmedVersion.length > 0 ? trimmedVersion : undefined,
			});
			if (!result.success) {
				toast.error(`Install failed: ${result.error ?? "unknown error"}`);
				return;
			}
			toast.success(`Installed ${trimmedName}`);
			setPackageName("");
			setPackageVersion("");
			if (result.restartRequired) {
				setRestartRequired(true);
			}
			await utils.plugins.list.invalidate();
		} catch (error) {
			toast.error(
				`Install failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	async function handleUninstall(name: string) {
		try {
			const result = await uninstallMutation.mutateAsync({ name });
			if (!result.success) {
				toast.error(`Uninstall failed: ${result.error ?? "unknown error"}`);
				return;
			}
			toast.success(`Uninstalled ${name}`);
			if (result.restartRequired) {
				setRestartRequired(true);
			}
			await utils.plugins.list.invalidate();
		} catch (error) {
			toast.error(
				`Uninstall failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	return (
		<div className="flex flex-col gap-6 max-w-3xl">
			<div className="flex items-start gap-3">
				<HiOutlinePuzzlePiece className="h-6 w-6 text-muted-foreground mt-1" />
				<div>
					<h2 className="text-xl font-semibold">Plugins</h2>
					<p className="text-sm text-muted-foreground mt-1">
						Install npm packages to replace or extend Superset's behavior.
						Plugins are stored in{" "}
						<code className="text-xs bg-muted px-1 py-0.5 rounded">
							{pluginsDir}
						</code>
						.
					</p>
				</div>
			</div>

			{restartRequired && (
				<Alert>
					<HiOutlineArrowPath className="h-4 w-4" />
					<AlertTitle>Restart required</AlertTitle>
					<AlertDescription className="flex items-center justify-between gap-3">
						<span>
							Plugin changes take effect after Superset is restarted.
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

			<div className="flex items-center gap-2 text-xs text-muted-foreground">
				<HiOutlineKey className="h-3.5 w-3.5" />
				{githubAuthAvailable ? (
					<span>
						GitHub token detected — private repos can be installed via{" "}
						<code>github:org/repo</code> specs.
					</span>
				) : (
					<span>
						No GitHub token in the environment. Export <code>GITHUB_TOKEN</code>{" "}
						(or <code>GH_TOKEN</code>) from your shell before starting Superset
						to install from private repos.
					</span>
				)}
			</div>

			<form
				onSubmit={handleInstall}
				className="flex flex-col gap-3 p-4 border rounded-md"
			>
				<h3 className="text-sm font-medium">Install from npm</h3>
				<div className="grid grid-cols-[2fr_1fr_auto] gap-2 items-end">
					<div className="flex flex-col gap-1">
						<Label htmlFor="plugin-name" className="text-xs">
							Package name
						</Label>
						<Input
							id="plugin-name"
							placeholder="@pepr-ai/superset-plugin-wsh"
							value={packageName}
							onChange={(e) => setPackageName(e.target.value)}
							disabled={installMutation.isPending}
						/>
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="plugin-version" className="text-xs">
							Version (optional)
						</Label>
						<Input
							id="plugin-version"
							placeholder="latest"
							value={packageVersion}
							onChange={(e) => setPackageVersion(e.target.value)}
							disabled={installMutation.isPending}
						/>
					</div>
					<Button
						type="submit"
						disabled={
							installMutation.isPending || packageName.trim().length === 0
						}
					>
						{installMutation.isPending ? "Installing…" : "Install"}
					</Button>
				</div>
			</form>

			<div>
				<h3 className="text-sm font-medium mb-2">Installed plugins</h3>
				{isLoading ? (
					<Skeleton className="h-20 w-full" />
				) : plugins.length === 0 ? (
					<p className="text-sm text-muted-foreground italic">
						No plugins installed yet.
					</p>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Name</TableHead>
								<TableHead>Version</TableHead>
								<TableHead>Status</TableHead>
								<TableHead className="w-20 text-right">Actions</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{plugins.map((plugin) => (
								<TableRow key={plugin.name}>
									<TableCell className="font-mono text-xs">
										{plugin.name}
									</TableCell>
									<TableCell className="text-xs">
										{plugin.installedVersion ?? plugin.declaredVersion}
									</TableCell>
									<TableCell>
										<span className={`text-xs ${statusColor(plugin.status)}`}>
											{statusLabel(plugin.status)}
										</span>
										{plugin.error && (
											<p className="text-[10px] text-red-500 mt-0.5">
												{plugin.error}
											</p>
										)}
									</TableCell>
									<TableCell className="text-right">
										<Button
											variant="ghost"
											size="sm"
											onClick={() => handleUninstall(plugin.name)}
											disabled={uninstallMutation.isPending}
										>
											<HiOutlineTrash className="h-4 w-4" />
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</div>
		</div>
	);
}
