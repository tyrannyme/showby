// The plugin host: what the rest of the page imports to show plugins.
// Everything here is safe to render whether or not any plugin is installed,
// and a plugin that fails never breaks the page (X6).
export { PluginControls, PluginPanels, PluginViewer } from "./components.tsx";
export { usePluginPages, usePluginStatus } from "./hooks.ts";
export type { PluginStatus } from "./host.ts";
