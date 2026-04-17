import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { StartView } from "renderer/screens/main/components/StartView";
import {
	decidePluginOnboardingGate,
	hasSeenPluginOnboarding,
	markPluginOnboardingSeen,
} from "../plugins/plugin-onboarding-state";

export const Route = createFileRoute("/_authenticated/_onboarding/welcome/")({
	component: WelcomePage,
});

function WelcomePage() {
	const [seen, setSeen] = useState(() => hasSeenPluginOnboarding());
	const { data, isLoading } = electronTrpc.plugins.list.useQuery(undefined, {
		enabled: !seen,
	});
	const pluginCount = data?.plugins.length ?? 0;

	const decision = decidePluginOnboardingGate({ seen, isLoading, pluginCount });

	useEffect(() => {
		if (decision.action === "mark-seen-and-continue") {
			markPluginOnboardingSeen();
			setSeen(true);
		}
	}, [decision.action]);

	if (decision.action === "wait") return null;
	if (decision.action === "redirect") return <Navigate to="/plugins" replace />;
	return <StartView />;
}
