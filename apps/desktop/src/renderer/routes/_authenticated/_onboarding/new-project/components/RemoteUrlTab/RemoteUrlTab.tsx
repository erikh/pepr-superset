import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { validateRemoteUrl } from "./validate-remote-url";

interface RemoteUrlTabProps {
	onError: (error: string) => void;
}

/**
 * Create a new project from a URL claimed by a plugin-registered
 * project scheme. Superset itself has no knowledge of any specific
 * URL scheme; this tab enumerates whatever schemes the currently-
 * installed plugins advertise via `listRemoteUrlSchemes`, uses their
 * placeholders for inline validation feedback, and submits to the
 * generic `createFromRemoteUrl` mutation.
 *
 * The project row is just a tracking record — no local repo is
 * cloned, no local git state is created. When a workspace is later
 * opened under this project, the plugin's `worktree:create` handler
 * drives the remote backend via whatever wire protocol the plugin
 * implements.
 */
export function RemoteUrlTab({ onError }: RemoteUrlTabProps) {
	const [url, setUrl] = useState("");
	const [defaultBranch, setDefaultBranch] = useState("main");
	const { data: schemes = [], isLoading: isLoadingSchemes } =
		electronTrpc.projects.listRemoteUrlSchemes.useQuery();
	const utils = electronTrpc.useUtils();
	const navigate = useNavigate();
	const createFromRemoteUrl =
		electronTrpc.projects.createFromRemoteUrl.useMutation();
	const isCreating = createFromRemoteUrl.isPending;
	const isLoading = isCreating || isLoadingSchemes;

	const validation = validateRemoteUrl(url, schemes);
	const isValid = validation.ok;
	// Only show the validation hint after the user has typed
	// something; an empty field on first render shouldn't look like an
	// error.
	const showValidationError = url.trim().length > 0 && !isValid;

	const placeholder =
		schemes.length > 0 ? schemes[0].urlPlaceholder : "scheme://host/path";

	const handleCreate = () => {
		if (!validation.ok) {
			onError(validation.reason);
			return;
		}
		createFromRemoteUrl.mutate(
			{ url: url.trim(), defaultBranch: defaultBranch.trim() || "main" },
			{
				onSuccess: ({ project }) => {
					utils.projects.getRecents.invalidate();
					setUrl("");
					setDefaultBranch("main");
					navigate({
						to: "/project/$projectId",
						params: { projectId: project.id },
						replace: true,
					});
				},
				onError: (err) => {
					onError(err.message || "Failed to create remote project");
				},
			},
		);
	};

	return (
		<div className="flex flex-col gap-5">
			<div>
				<label
					htmlFor="remote-url"
					className="block text-sm font-medium text-foreground mb-2"
				>
					Project URL
				</label>
				<Input
					id="remote-url"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
					placeholder={placeholder}
					disabled={isLoading}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !isLoading && isValid) {
							handleCreate();
						}
					}}
					aria-invalid={showValidationError || undefined}
					autoFocus
				/>
				{showValidationError ? (
					<p className="mt-1.5 text-xs text-destructive">
						{(validation as { ok: false; reason: string }).reason}
					</p>
				) : (
					<p className="mt-1.5 text-xs text-muted-foreground">
						{schemes.length === 0
							? "Install a plugin that registers a remote URL scheme to use this tab."
							: schemes.length === 1
								? `Handled by the ${schemes[0].label} plugin.`
								: `Supported schemes: ${schemes.map((s) => s.label).join(", ")}.`}
					</p>
				)}
			</div>

			<div>
				<label
					htmlFor="remote-default-branch"
					className="block text-sm font-medium text-foreground mb-2"
				>
					Default branch
				</label>
				<Input
					id="remote-default-branch"
					value={defaultBranch}
					onChange={(e) => setDefaultBranch(e.target.value)}
					placeholder="main"
					disabled={isLoading}
				/>
				<p className="mt-1.5 text-xs text-muted-foreground">
					Used as the starting point for the first workspace. Change later in
					project settings.
				</p>
			</div>

			<div className="flex justify-end pt-2 border-t border-border/40">
				<Button
					onClick={handleCreate}
					disabled={isLoading || !isValid}
					size="sm"
				>
					{isCreating ? "Creating..." : "Create"}
				</Button>
			</div>
		</div>
	);
}
