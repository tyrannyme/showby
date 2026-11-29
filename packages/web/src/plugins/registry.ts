// What the page should show, worked out from the loaded plugins as plain data.
// No DOM and no React here, so every rule can be tested on its own.
import { splitKind, type PluginModule } from "@showby/plugin";
import type {
  Ask,
  InstalledPlugin,
  PluginControl,
  PluginPanel,
  VerdictInput,
} from "@showby/protocol";

export type PluginState = "loading" | "ready" | "failed";

/** One enabled plugin as the host holds it. */
export interface Entry {
  plugin: InstalledPlugin;
  state: PluginState;
  error?: string;
  /** Present once the state is "ready". */
  module?: PluginModule;
}

/** A plugin mount function of one group. */
export type Mount<K extends keyof PluginModule> = NonNullable<PluginModule[K]>[string];

export type ViewerMatch =
  | { entry: Entry; state: "ready"; mount: Mount<"viewers"> }
  | { entry: Entry; state: "loading" }
  | { entry: Entry; state: "failed" };

/**
 * The plugin viewer for a file's kind, if an enabled plugin declares the kind.
 * Undefined means "show the built-in view": a built-in kind, a kind nothing
 * declares, or a declared kind whose module has no viewer for it.
 */
export function resolveViewer(entries: readonly Entry[], kind: string): ViewerMatch | undefined {
  const split = splitKind(kind);
  if (!split) return undefined;
  const entry = entries.find((e) => e.plugin.manifest.id === split.pluginId);
  if (!entry) return undefined;
  if (!(entry.plugin.manifest.kinds ?? []).some((k) => k.kind === split.name)) return undefined;
  if (entry.state === "loading") return { entry, state: "loading" };
  if (entry.state === "failed") return { entry, state: "failed" };
  const mount = entry.module?.viewers?.[split.name];
  return typeof mount === "function" ? { entry, state: "ready", mount } : undefined;
}

export interface ControlMatch {
  entry: Entry;
  control: PluginControl;
  /** "<plugin id>/<control id>" */
  id: string;
  mount: Mount<"controls">;
}

/** Controls of ready plugins that apply to the ask: no `kinds`, or one of its files' kinds. */
export function controlsFor(entries: readonly Entry[], ask: Ask): ControlMatch[] {
  const kinds = new Set(ask.files.map((f) => f.kind));
  const found: ControlMatch[] = [];
  for (const entry of entries) {
    if (entry.state !== "ready") continue;
    for (const control of entry.plugin.manifest.controls ?? []) {
      const mount = entry.module?.controls?.[control.id];
      if (typeof mount !== "function") continue;
      if (control.kinds && !control.kinds.some((k) => kinds.has(k))) continue;
      found.push({ entry, control, id: `${entry.plugin.manifest.id}/${control.id}`, mount });
    }
  }
  return found;
}

export interface PanelMatch {
  entry: Entry;
  panel: PluginPanel;
  /** "<plugin id>/<panel id>" */
  id: string;
  mount: Mount<"panels">;
}

/** Panels of ready plugins in a slot; with `panelId` ("<plugin id>/<panel id>"), only that one. */
export function panelsFor(
  entries: readonly Entry[],
  slot: PluginPanel["slot"],
  panelId?: string,
): PanelMatch[] {
  const found: PanelMatch[] = [];
  for (const entry of entries) {
    if (entry.state !== "ready") continue;
    for (const panel of entry.plugin.manifest.panels ?? []) {
      if (panel.slot !== slot) continue;
      const id = `${entry.plugin.manifest.id}/${panel.id}`;
      if (panelId !== undefined && id !== panelId) continue;
      const mount = entry.module?.panels?.[panel.id];
      if (typeof mount !== "function") continue;
      found.push({ entry, panel, id, mount });
    }
  }
  return found;
}

/** Pages plugins add, for the page's navigation. */
export function pagesOf(entries: readonly Entry[]): { id: string; name: string }[] {
  return panelsFor(entries, "page").map((p) => ({ id: p.id, name: p.panel.name }));
}

/**
 * The verdict a control's `answer(value, text)` gives. Throws in plain words
 * when the control may not answer or the value is not JSON.
 */
export function customVerdict(
  pluginId: string,
  control: PluginControl,
  value: unknown,
  text?: string,
): VerdictInput {
  if (!control.answers) {
    throw new Error(
      `The control "${pluginId}/${control.id}" cannot answer. Add "answers": true to it in showby.json.`,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(JSON.stringify(value) ?? "null");
  } catch {
    throw new Error(`The answer from "${pluginId}/${control.id}" is not JSON.`);
  }
  const line = typeof text === "string" ? text.trim().slice(0, 2000) : "";
  return {
    kind: "custom",
    control: `${pluginId}/${control.id}`,
    value: json,
    ...(line ? { text: line } : {}),
  };
}
