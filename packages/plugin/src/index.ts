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
  /** Called on every change of state or time. Returns unsubscribe. */
  subscribe(listener: () => void): () => void;
  /**
   * A viewer with its own clock registers here so the transport can drive it
   * and learn its length. Returns unregister.
   */
  join(member: {
    duration: number;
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

/** Identity function that gives a plugin's default export its types. */
export function definePlugin(plugin: PluginModule): PluginModule {
  return plugin;
}

export type { Ask, ShowbyEvent, TakeFile, Verdict };
