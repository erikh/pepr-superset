import { createFileRoute } from "@tanstack/react-router";
import { PluginsSettings } from "./components/PluginsSettings";

export const Route = createFileRoute("/_authenticated/settings/plugins/")({
	component: PluginsSettingsPage,
});

function PluginsSettingsPage() {
	return <PluginsSettings />;
}
