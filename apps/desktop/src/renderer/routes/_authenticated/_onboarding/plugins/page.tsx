import { Alert, AlertDescription, AlertTitle } from "@superset/ui/alert";
import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { Label } from "@superset/ui/label";
import { toast } from "@superset/ui/sonner";
import { cn } from "@superset/ui/utils";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
	HiOutlineArrowPath,
	HiOutlineCheckCircle,
	HiOutlinePuzzlePiece,
} from "react-icons/hi2";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { markPluginOnboardingSeen } from "./plugin-onboarding-state";

export const Route = createFileRoute("/_authenticated/_onboarding/plugins/")({
	component: PluginsOnboardingPage,
});

interface RecommendedPlugin {
	name: string;
	label: string;
	description: string;
}

const RECOMMENDED: RecommendedPlugin[] = [
	{
		name: "@pepr-ai/superset-plugin-wsh",
		label: "wsh",
		description:
			"Worktree, repo, and config hooks for remote hosts running wsh (RESP2).",
	},
];

function PluginsOnboardingPage() {
	const navigate = useNavigate();
	const utils = electronTrpc.useContext();
	const installMutation = electronTrpc.plugins.install.useMutation();
	const restartMutation = electronTrpc.settings.restartApp.useMutation();

	const [installed, setInstalled] = useState<Set<string>>(new Set());
	const [restartRequired, setRestartRequired] = useState(false);
	const [customName, setCustomName] = useState("");
	const [customVersion, setCustomVersion] = useState("");
	const [showCustom, setShowCustom] = useState(false);

	async function install(name: string, version?: string) {
		try {
			const result = await installMutation.mutateAsync({
				name,
				version: version && version.length > 0 ? version : undefined,
			});
			if (!result.success) {
				toast.error(`Install failed: ${result.error ?? "unknown error"}`);
				return false;
			}
			toast.success(`Installed ${name}`);
			setInstalled((prev) => new Set(prev).add(name));
			if (result.restartRequired) setRestartRequired(true);
			await utils.plugins.list.invalidate();
			return true;
		} catch (error) {
			toast.error(
				`Install failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			return false;
		}
	}

	async function handleCustomInstall(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const trimmedName = customName.trim();
		if (trimmedName.length === 0) return;
		const ok = await install(trimmedName, customVersion.trim());
		if (ok) {
			setCustomName("");
			setCustomVersion("");
		}
	}

	function finish() {
		markPluginOnboardingSeen();
		navigate({ to: "/welcome", replace: true });
	}

	const isInstalling = installMutation.isPending;

	return (
		<div className="flex flex-col h-full w-full relative overflow-hidden bg-background">
			<div className="relative flex flex-1 items-center justify-center overflow-y-auto py-8">
				<div className="flex flex-col items-center w-full max-w-xl px-6 gap-6">
					<div className="flex flex-col items-center gap-2 text-center">
						<HiOutlinePuzzlePiece className="size-8 text-muted-foreground" />
						<h1 className="text-lg font-medium text-foreground">
							Install plugins
						</h1>
						<p className="text-sm text-muted-foreground max-w-md">
							Plugins extend Superset with new transports, hooks, and
							integrations. You can install some now or skip and add them later
							from Settings.
						</p>
					</div>

					{restartRequired && (
						<Alert className="w-full">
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

					<div className="w-full flex flex-col gap-3">
						<h2 className="text-sm font-medium">Recommended</h2>
						{RECOMMENDED.map((plugin) => {
							const isInstalled = installed.has(plugin.name);
							return (
								<div
									key={plugin.name}
									className={cn(
										"flex items-start gap-3 rounded-lg border p-4 transition-colors",
										isInstalled
											? "border-emerald-500/30 bg-emerald-500/5"
											: "border-border/50",
									)}
								>
									<div className="flex-1 min-w-0">
										<div className="flex items-center gap-2">
											<span className="text-sm font-medium text-foreground">
												{plugin.label}
											</span>
											<code className="text-[10px] bg-muted px-1 py-0.5 rounded text-muted-foreground">
												{plugin.name}
											</code>
										</div>
										<p className="text-xs text-muted-foreground mt-1">
											{plugin.description}
										</p>
									</div>
									{isInstalled ? (
										<span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 mt-0.5">
											<HiOutlineCheckCircle className="size-4" />
											Installed
										</span>
									) : (
										<Button
											size="sm"
											variant="outline"
											onClick={() => install(plugin.name)}
											disabled={isInstalling}
										>
											{isInstalling ? "Installing…" : "Install"}
										</Button>
									)}
								</div>
							);
						})}
					</div>

					<div className="w-full">
						{showCustom ? (
							<form
								onSubmit={handleCustomInstall}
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
											placeholder="@scope/superset-plugin-name"
											value={customName}
											onChange={(e) => setCustomName(e.target.value)}
											disabled={isInstalling}
										/>
									</div>
									<div className="flex flex-col gap-1">
										<Label htmlFor="plugin-version" className="text-xs">
											Version
										</Label>
										<Input
											id="plugin-version"
											placeholder="latest"
											value={customVersion}
											onChange={(e) => setCustomVersion(e.target.value)}
											disabled={isInstalling}
										/>
									</div>
									<Button
										type="submit"
										disabled={isInstalling || customName.trim().length === 0}
									>
										{isInstalling ? "Installing…" : "Install"}
									</Button>
								</div>
							</form>
						) : (
							<button
								type="button"
								onClick={() => setShowCustom(true)}
								className="text-xs text-muted-foreground hover:text-foreground transition-colors underline-offset-2 hover:underline"
							>
								Install a different plugin by package name
							</button>
						)}
					</div>

					<div className="w-full flex items-center justify-between pt-2">
						<Button variant="ghost" onClick={finish}>
							Skip for now
						</Button>
						<Button onClick={finish}>Continue</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
