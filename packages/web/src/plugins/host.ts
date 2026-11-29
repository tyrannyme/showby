// Loads enabled plugins and remembers how each one is doing. Plain TypeScript:
// the page wires it to the client and React in hooks.ts, tests wire it to fakes.
import { moduleProblems, toPluginModule } from "@showby/plugin";
import type { InstalledPlugin } from "@showby/protocol";
import { describeError } from "./guard.ts";
import type { Entry } from "./registry.ts";

export interface PluginStatus {
  id: string;
  state: "loading" | "ready" | "failed";
  error?: string;
}

export interface HostOptions {
  /** Loads an ES module by URL. The page passes `(url) => import(url)`. */
  importModule: (url: string) => Promise<unknown>;
  /** URL of a file inside a plugin, as `client.pluginUrl` gives it. */
  urlFor: (pluginId: string, path: string) => string;
  /** How long a module may take to load before it counts as failed. */
  timeoutMs?: number;
}

export const LOAD_TIMEOUT_MS = 10_000;

/** Rejects with a plain-words error if `promise` takes longer than `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} did not load within ${ms / 1000} seconds.`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** What Settings shows for each enabled plugin. */
export function statusesOf(entries: readonly Entry[]): PluginStatus[] {
  return entries.map((e) => ({
    id: e.plugin.manifest.id,
    state: e.state,
    ...(e.error ? { error: e.error } : {}),
  }));
}

/** Identifies one installed copy, so a reinstall or upgrade loads afresh. */
function versionKey(plugin: InstalledPlugin): string {
  return `${plugin.manifest.version}@${plugin.installedAt}`;
}

export class PluginHost {
  private entries = new Map<string, Entry & { key: string }>();
  private snapshot: readonly Entry[] = [];
  private listeners = new Set<() => void>();
  private readonly timeoutMs: number;

  constructor(private readonly options: HostOptions) {
    this.timeoutMs = options.timeoutMs ?? LOAD_TIMEOUT_MS;
  }

  /** The enabled plugins in install order. A new array after every change. */
  getSnapshot = (): readonly Entry[] => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Takes the list from `listPlugins`. Loads each enabled plugin not already
   * loaded at this version, once, and forgets the ones no longer enabled.
   * Resolves when every load it started has finished, failed or timed out.
   */
  setPlugins(plugins: readonly InstalledPlugin[]): Promise<void> {
    const next = new Map<string, Entry & { key: string }>();
    const starts: [InstalledPlugin, string][] = [];
    for (const plugin of plugins) {
      if (!plugin.enabled) continue;
      const id = plugin.manifest.id;
      const key = versionKey(plugin);
      const known = this.entries.get(id);
      if (known && known.key === key) {
        next.set(id, { ...known, plugin });
        continue;
      }
      next.set(id, { plugin, key, state: "loading" });
      starts.push([plugin, key]);
    }
    this.entries = next;
    this.publish();
    return Promise.all(starts.map(([plugin, key]) => this.load(plugin, key))).then(() => undefined);
  }

  /** Marks a plugin failed, keeping the first error. Its parts leave the page. */
  fail(pluginId: string, error: unknown): void {
    const entry = this.entries.get(pluginId);
    if (!entry || entry.state === "failed") return;
    console.warn(`Showby plugin "${pluginId}" failed and was switched off for this page:`, error);
    this.entries.set(pluginId, {
      ...entry,
      state: "failed",
      error: describeError(error),
      module: undefined,
    });
    this.publish();
  }

  /**
   * Finds the plugin whose files appear in an error's source URL or stack, for
   * errors thrown later from a plugin's own timers and handlers.
   */
  pluginOf(
    text: string | undefined,
    resolve: (url: string) => string = (u) => u,
  ): string | undefined {
    if (!text) return undefined;
    for (const id of this.entries.keys()) {
      if (text.includes(resolve(this.options.urlFor(id, "")))) return id;
    }
    return undefined;
  }

  private async load(plugin: InstalledPlugin, key: string): Promise<void> {
    const { manifest } = plugin;
    let outcome: Pick<Entry, "state" | "error" | "module">;
    if (!manifest.entry) {
      // A plugin with no module only declares kinds and their prices.
      outcome = { state: "ready", module: {} };
    } else {
      try {
        const url = `${this.options.urlFor(manifest.id, manifest.entry)}?v=${encodeURIComponent(key)}`;
        const namespace = await withTimeout(
          this.options.importModule(url),
          this.timeoutMs,
          `The plugin "${manifest.name}"`,
        );
        const module = toPluginModule(namespace);
        const problems = moduleProblems(manifest, module);
        outcome = problems.length
          ? { state: "failed", error: problems.join(" ") }
          : { state: "ready", module };
      } catch (error) {
        outcome = { state: "failed", error: describeError(error) };
      }
    }
    const current = this.entries.get(manifest.id);
    if (!current || current.key !== key) return; // replaced or disabled meanwhile
    if (outcome.state === "failed") {
      console.warn(`Showby plugin "${manifest.id}" did not load: ${outcome.error}`);
    }
    this.entries.set(manifest.id, { plugin: current.plugin, key, ...outcome });
    this.publish();
  }

  private publish(): void {
    this.snapshot = [...this.entries.values()];
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
  }
}
