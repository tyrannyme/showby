// Wires the plugin host to the page: the client, the live feed and React.
import { client, onEvent } from "@/lib/client";
import { useMemo, useSyncExternalStore } from "react";
import { PluginHost, statusesOf, type PluginStatus } from "./host.ts";
import { pagesOf, type Entry } from "./registry.ts";

export const host = new PluginHost({
  importModule: (url) => import(/* @vite-ignore */ url),
  urlFor: (id, path) => client.pluginUrl(id, path),
});

const appearance = new Set<() => void>();

/** Called when the theme or the colour scheme changes. Returns unsubscribe. */
export function onAppearance(listener: () => void): () => void {
  appearance.add(listener);
  return () => appearance.delete(listener);
}

function appearanceChanged() {
  for (const listener of Array.from(appearance)) listener();
}

let started = false;
let refreshing = 0;
let lastFailed = false;

async function refresh() {
  const mine = ++refreshing;
  try {
    const { plugins } = await client.listPlugins();
    if (mine !== refreshing) return;
    lastFailed = false;
    await host.setPlugins(plugins);
  } catch (error) {
    if (mine !== refreshing) return;
    lastFailed = true;
    console.warn("Showby could not list plugins; the page carries on without them.", error);
  }
}

function absolute(url: string) {
  try {
    return new URL(url, window.location.href).href;
  } catch {
    return url;
  }
}

function start() {
  if (started) return;
  started = true;
  void refresh();
  onEvent((event) => {
    if (event.type === "plugin.changed" || lastFailed) void refresh();
    if (event.type === "theme.changed" || event.type === "settings.changed") appearanceChanged();
  });
  if (typeof window === "undefined") return;
  // Errors a plugin throws later, from its own timers and handlers.
  window.addEventListener("error", (event) => {
    const id =
      host.pluginOf(event.filename, absolute) ??
      host.pluginOf((event.error as Error | undefined)?.stack, absolute);
    if (id) host.fail(id, event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as unknown;
    const id = host.pluginOf(reason instanceof Error ? reason.stack : undefined, absolute);
    if (id) host.fail(id, reason);
  });
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", appearanceChanged);
}

function subscribe(listener: () => void) {
  start();
  return host.subscribe(listener);
}

/** The enabled plugins and how each is doing. Starts the host on first use. */
export function usePluginEntries(): readonly Entry[] {
  return useSyncExternalStore(subscribe, host.getSnapshot, host.getSnapshot);
}

/** Per enabled plugin: loading, ready or failed, with the reason. For Settings. */
export function usePluginStatus(): PluginStatus[] {
  const entries = usePluginEntries();
  return useMemo(() => statusesOf(entries), [entries]);
}

/** Pages that plugins add. Render one with `<PluginPanels slot="page" panelId={id} />`. */
export function usePluginPages(): { id: string; name: string }[] {
  const entries = usePluginEntries();
  return useMemo(() => pagesOf(entries), [entries]);
}
