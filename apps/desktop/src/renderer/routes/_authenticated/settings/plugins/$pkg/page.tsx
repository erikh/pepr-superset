import { createFileRoute } from "@tanstack/react-router";
import { PluginConfigForm } from "../components/PluginConfigForm";

export const Route = createFileRoute("/_authenticated/settings/plugins/$pkg/")(
	{
		component: PluginConfigPage,
	},
);

function PluginConfigPage() {
	const { pkg } = Route.useParams();
	return <PluginConfigForm pkg={decodeURIComponent(pkg)} />;
}
