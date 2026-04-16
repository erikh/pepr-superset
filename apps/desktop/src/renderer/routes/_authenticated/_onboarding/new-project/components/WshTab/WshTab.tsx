import { Button } from "@superset/ui/button";
import { Input } from "@superset/ui/input";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { validateWshUrl } from "./validate-wsh-url";

interface WshTabProps {
	onError: (error: string) => void;
}

/**
 * Create a new project backed by a `wsh://` URL. The project row is
 * just a tracking record — no local repo is cloned, no local git
 * state is created. When the user opens a workspace under this
 * project, the wsh plugin's worktree:create hook drives the remote
 * wsh server via RESP2, running REPO INIT for fresh repos or
 * WORKTREE CREATE on an existing repo.
 */
export function WshTab({ onError }: WshTabProps) {
	const [url, setUrl] = useState("");
	const [defaultBranch, setDefaultBranch] = useState("main");
	const utils = electronTrpc.useUtils();
	const navigate = useNavigate();
	const createFromWshUrl = electronTrpc.projects.createFromWshUrl.useMutation();
	const isLoading = createFromWshUrl.isPending;

	const validation = validateWshUrl(url);
	const isValid = validation.ok;
	// Only show the validation hint after the user has typed something;
	// an empty field on first render shouldn't look like an error.
	const showValidationError = url.trim().length > 0 && !isValid;

	const handleCreate = () => {
		if (!isValid) {
			onError(validation.reason);
			return;
		}
		createFromWshUrl.mutate(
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
					onError(err.message || "Failed to create wsh project");
				},
			},
		);
	};

	return (
		<div className="flex flex-col gap-5">
			<div>
				<label
					htmlFor="wsh-url"
					className="block text-sm font-medium text-foreground mb-2"
				>
					wsh URL
				</label>
				<Input
					id="wsh-url"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
					placeholder="wsh://wsh@127.0.0.1:40039/myrepo"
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
						<code className="text-xs">
							wsh://[user@]host:port/&lt;repo-path&gt;
						</code>
						. A fresh repo is created on the wsh server via{" "}
						<code>REPO INIT</code> if it doesn't exist yet.
					</p>
				)}
			</div>

			<div>
				<label
					htmlFor="wsh-default-branch"
					className="block text-sm font-medium text-foreground mb-2"
				>
					Default branch
				</label>
				<Input
					id="wsh-default-branch"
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
					{isLoading ? "Creating..." : "Create"}
				</Button>
			</div>
		</div>
	);
}
