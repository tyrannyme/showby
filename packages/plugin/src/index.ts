// What a plugin's module sees. A plugin is a folder with a `showby.json`
// manifest (PluginManifest) and, optionally, an ES module whose default export
// is the result of definePlugin(). The page loads the module from
// /plugins/<id>/<entry> and calls its mount functions with a plain DOM element,
// so a plugin can use any framework or none.
import type {
  Ask,
  PluginManifest,
  ShowbyClient,
  ShowbyEvent,
  TakeFile,
  Verdict,
} from "@showby/protocol";

export type { PluginManifest };

/** Return this from a mount function to clean up when the element goes away. */
export type Unmount = () => void;

/**
 * The shared transport for one ask. Every viewer on screen follows it, which
 * is how several options play in step (R2).
 */
export interface Playback {
  readonly playing: boolean;
  /** Seconds from the start. */
  readonly time: number;
  /** Length of the longest file taking part, in seconds. */
  readonly duration: number;
  readonly rate: number;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setRate(rate: number): void;
  /** True when playback starts again from 0 at the end. */
  readonly loop?: boolean;
  setLoop?(loop: boolean): void;
  /** Called on every change of state or time. Returns unsubscribe. */
  subscribe(listener: () => void): () => void;
  /**
   * A viewer with its own clock registers here so the transport can drive it
   * and learn its length. Returns unregister.
   */
  join(member: {
    duration: number;
    /** The member's own current time, when it can tell; lets the transport correct drift. */
    readonly time?: number;
    play(): void;
    pause(): void;
    seek(seconds: number): void;
    setRate(rate: number): void;
  }): () => void;
}

export interface ViewerContext {
  ask: Ask;
  file: TakeFile;
  /** Same-origin URL of the file's bytes. Supports Range requests. */
  url: string;
  playback: Playback;
  /** True when this file is the one in focus, if several are shown. */
  focused: boolean;
  /** Called when `focused` or the theme changes. Returns unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface ControlContext {
  ask: Ask;
  playback: Playback;
  /** URL of one of the ask's files. */
  fileUrl(index: number): string;
  /**
   * Give the verdict. Reaches the agent as a "custom" verdict carrying
   * `value`, which must be JSON. Only for controls declared with `answers`.
   */
  answer(value: unknown, text?: string): Promise<void>;
}

export interface PanelContext {
  client: ShowbyClient;
  /** The ask in front of the person, when the panel sits on an ask. */
  ask?: Ask;
  /** Called for every event in the feed. Returns unsubscribe. */
  onEvent(listener: (event: ShowbyEvent) => void): () => void;
}

export interface PluginModule {
  /** Keyed by the local kind name from the manifest. */
  viewers?: Record<string, (element: HTMLElement, context: ViewerContext) => Unmount | void>;
  /** Keyed by the control id from the manifest. */
  controls?: Record<string, (element: HTMLElement, context: ControlContext) => Unmount | void>;
  /** Keyed by the panel id from the manifest. */
  panels?: Record<string, (element: HTMLElement, context: PanelContext) => Unmount | void>;
}

/**
 * Identity function that gives a plugin's default export its types. Optional:
 * the page cannot resolve "@showby/plugin" at run time, so a plugin loaded
 * straight from /plugins/<id>/ exports the plain object instead.
 */
export function definePlugin(plugin: PluginModule): PluginModule {
  return plugin;
}

/** "<plugin id>/<kind>", the kind a file of a plugin's kind carries. */
export function fullKind(pluginId: string, kind: string): string {
  return `${pluginId}/${kind}`;
}

/** Splits "<plugin id>/<name>". Undefined for a built-in kind such as "clip". */
export function splitKind(kind: string): { pluginId: string; name: string } | undefined {
  const slash = kind.indexOf("/");
  if (slash <= 0 || slash === kind.length - 1) return undefined;
  return { pluginId: kind.slice(0, slash), name: kind.slice(slash + 1) };
}

/**
 * Turns what `import()` returned into a PluginModule: the default export, or
 * else the named exports `viewers`, `controls` and `panels`.
 */
export function toPluginModule(namespace: unknown): PluginModule {
  if (namespace && typeof namespace === "object") {
    const record = namespace as Record<string, unknown>;
    const chosen = record.default !== undefined ? record.default : record;
    if (chosen && typeof chosen === "object") return chosen as PluginModule;
  }
  return {} as PluginModule;
}

/**
 * Plain-words problems with a module against its manifest, empty when it is
 * fine. A declared kind may go without a viewer (the page shows its built-in
 * view), but every declared control and panel needs its mount function.
 */
export function moduleProblems(manifest: PluginManifest, module: unknown): string[] {
  const problems: string[] = [];
  if (!module || typeof module !== "object") {
    return [`The module of "${manifest.id}" exports no plugin object.`];
  }
  const record = module as Record<string, unknown>;
  for (const group of ["viewers", "controls", "panels"] as const) {
    const value = record[group];
    if (value === undefined) continue;
    if (!value || typeof value !== "object") {
      problems.push(`"${group}" must be an object of mount functions.`);
      continue;
    }
    for (const [name, mount] of Object.entries(value)) {
      if (typeof mount !== "function") problems.push(`${group}.${name} is not a function.`);
    }
  }
  const has = (group: "controls" | "panels", id: string) =>
    typeof (record[group] as Record<string, unknown> | undefined)?.[id] === "function";
  for (const control of manifest.controls ?? []) {
    if (!has("controls", control.id)) {
      problems.push(`The control "${control.id}" is declared in showby.json but not exported.`);
    }
  }
  for (const panel of manifest.panels ?? []) {
    if (!has("panels", panel.id)) {
      problems.push(`The panel "${panel.id}" is declared in showby.json but not exported.`);
    }
  }
  return problems;
}

export type { Ask, ShowbyEvent, TakeFile, Verdict };
