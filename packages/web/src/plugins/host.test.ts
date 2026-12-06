import { describe, expect, test } from "bun:test";
import type { Playback, PluginModule } from "@showby/plugin";
import type { Ask, InstalledPlugin, PluginManifest, TakeFile } from "@showby/protocol";
import { guardPlayback, mountPart, safeMount } from "./guard.ts";
import { PluginHost, statusesOf } from "./host.ts";
import { controlsFor, customVerdict, pagesOf, panelsFor, resolveViewer } from "./registry.ts";

function installed(manifest: Partial<PluginManifest> & { id: string }, enabled = true) {
  return {
    manifest: { name: manifest.id, version: "1.0.0", entry: "index.js", ...manifest },
    enabled,
    files: [],
    installedAt: "2026-11-28T00:00:00.000Z",
  } satisfies InstalledPlugin;
}

function file(kind: string, index = 0): TakeFile {
  return { index, name: `f${index}`, blob: "a".repeat(64), size: 1, mime: "x/y", kind, price: 5 };
}

function ask(...kinds: string[]): Ask {
  return {
    id: 7,
    kind: "ask",
    project: "repo",
    lane: "main",
    question: "Is this right?",
    choices: [],
    files: kinds.map((k, i) => file(k, i)),
    state: "open",
    price: 5,
    createdAt: "",
    queuedAt: "",
  };
}

/** A host whose modules come from a table instead of the network. */
function hostWith(modules: Record<string, () => Promise<unknown>>, timeoutMs = 50) {
  const imported: string[] = [];
  const host = new PluginHost({
    urlFor: (id, path) => `/plugins/${id}/${path}`,
    timeoutMs,
    importModule: (url) => {
      imported.push(url);
      const id = url.split("/")[2]!;
      const load = modules[id];
      return load ? load() : Promise.reject(new Error(`404 ${url}`));
    },
  });
  return { host, imported };
}

const noop = () => {};
const element = {} as HTMLElement;

describe("loading plugins", () => {
  test("X6: a module that throws on load is marked failed and the others still load", async () => {
    const { host } = hostWith({
      broken: () => Promise.reject(new SyntaxError("Unexpected token")),
      good: async () => ({ default: { viewers: { doc: noop } } }),
    });
    await host.setPlugins([installed({ id: "broken" }), installed({ id: "good" })]);
    expect(statusesOf(host.getSnapshot())).toEqual([
      { id: "broken", state: "failed", error: "Unexpected token" },
      { id: "good", state: "ready" },
    ]);
  });

  test("X6: a module that never finishes loading times out", async () => {
    const { host } = hostWith({ slow: () => new Promise(noop) }, 20);
    const done = host.setPlugins([installed({ id: "slow", name: "Slow" })]);
    expect(statusesOf(host.getSnapshot())).toEqual([{ id: "slow", state: "loading" }]);
    await done;
    const [status] = statusesOf(host.getSnapshot());
    expect(status?.state).toBe("failed");
    expect(status?.error).toContain("did not load within");
  });

  test("X6: a module missing a declared control fails with the reason", async () => {
    const { host } = hostWith({ c: async () => ({ default: { controls: {} } }) });
    await host.setPlugins([installed({ id: "c", controls: [{ id: "rate", name: "Rate" }] })]);
    expect(host.getSnapshot()[0]?.error).toContain('"rate" is declared');
  });

  test("X1: a default export of the plain object works, and named exports do too", async () => {
    const { host } = hostWith({
      a: async () => ({ default: { viewers: { doc: noop } } }),
      b: async () => ({ viewers: { doc: noop } }),
    });
    await host.setPlugins([installed({ id: "a" }), installed({ id: "b" })]);
    expect(host.getSnapshot().map((e) => e.state)).toEqual(["ready", "ready"]);
  });

  test("X6: each module loads once, again on a new version, and not at all when disabled", async () => {
    const { host, imported } = hostWith({ p: async () => ({ default: {} }) });
    await host.setPlugins([installed({ id: "p" }), installed({ id: "off" }, false)]);
    await host.setPlugins([installed({ id: "p" })]);
    expect(imported).toHaveLength(1);
    await host.setPlugins([installed({ id: "p", version: "1.0.1" })]);
    expect(imported).toHaveLength(2);
    expect(imported[1]).toStartWith("/plugins/p/index.js?v=");
    await host.setPlugins([]);
    expect(host.getSnapshot()).toEqual([]);
  });

  test("X1: a plugin with no module is ready and only declares kinds", async () => {
    const { host, imported } = hostWith({});
    await host.setPlugins([installed({ id: "k", entry: undefined })]);
    expect(host.getSnapshot()[0]?.state).toBe("ready");
    expect(imported).toEqual([]);
  });

  test("X6: a failure later keeps the first error and tells subscribers", async () => {
    const { host } = hostWith({ p: async () => ({ default: {} }) });
    await host.setPlugins([installed({ id: "p" })]);
    let told = 0;
    host.subscribe(() => told++);
    host.fail("p", new Error("first"));
    host.fail("p", new Error("second"));
    expect(told).toBe(1);
    expect(statusesOf(host.getSnapshot())).toEqual([{ id: "p", state: "failed", error: "first" }]);
  });

  test("X6: an error is traced to the plugin whose files are in its stack", async () => {
    const { host } = hostWith({
      p: async () => ({ default: {} }),
      "p-two": async () => ({ default: {} }),
    });
    await host.setPlugins([installed({ id: "p" }), installed({ id: "p-two" })]);
    expect(host.pluginOf("at tick (http://x/plugins/p-two/index.js:3:9)")).toBe("p-two");
    expect(host.pluginOf("at main (http://x/assets/index.js:1:1)")).toBeUndefined();
  });
});

describe("mounting safely", () => {
  test("X6: a mount that throws is reported and leaves a harmless unmount", () => {
    const errors: unknown[] = [];
    const unmount = safeMount(
      () => {
        throw new Error("mount");
      },
      element,
      {},
      (e) => errors.push(e),
    );
    unmount();
    expect(errors.map(String)).toEqual(["Error: mount"]);
  });

  test("X6: an unmount that throws is reported and runs once", () => {
    const errors: unknown[] = [];
    let calls = 0;
    const unmount = safeMount(
      () => () => {
        calls++;
        throw new Error("unmount");
      },
      element,
      {},
      (e) => errors.push(e),
    );
    unmount();
    unmount();
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
  });

  test("X6: a listener that throws later is reported, and is dropped on unmount", () => {
    const listeners = new Set<() => void>();
    const playback = {
      playing: false,
      time: 0,
      duration: 1,
      rate: 1,
      play: noop,
      pause: noop,
      seek: noop,
      setRate: noop,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      join: () => noop,
    } satisfies Playback;
    const errors: unknown[] = [];
    const cleanup = mountPart(
      (_el, ctx: { playback: Playback }) => {
        ctx.playback.subscribe(() => {
          throw new Error("later");
        });
      },
      element,
      (subs) => ({ playback: guardPlayback(playback, (e) => errors.push(e), subs) }),
      (e) => errors.push(e),
    );
    for (const listener of listeners) listener();
    expect(errors.map(String)).toEqual(["Error: later"]);
    cleanup();
    expect(listeners.size).toBe(0);
  });
});

describe("what the page shows", () => {
  const viewer = () => {};
  const ready = (manifest: Partial<PluginManifest> & { id: string }, module: PluginModule) => ({
    plugin: installed(manifest),
    state: "ready" as const,
    module,
  });

  test("X1: a plugin kind resolves to its viewer; other kinds fall back", () => {
    const entries = [
      ready(
        { id: "markdown", kinds: [{ kind: "doc", name: "Doc", match: {}, price: 30 }] },
        {
          viewers: { doc: viewer },
        },
      ),
    ];
    expect(resolveViewer(entries, "markdown/doc")).toMatchObject({ state: "ready", mount: viewer });
    expect(resolveViewer(entries, "clip")).toBeUndefined();
    expect(resolveViewer(entries, "markdown/other")).toBeUndefined();
    expect(resolveViewer(entries, "json/doc")).toBeUndefined();
  });

  test("X6: a failed plugin's kind resolves to failed, so the page shows the plain view", () => {
    const entries = [
      {
        plugin: installed({
          id: "markdown",
          kinds: [{ kind: "doc", name: "Doc", match: {}, price: 30 }],
        }),
        state: "failed" as const,
        error: "boom",
      },
    ];
    expect(resolveViewer(entries, "markdown/doc")?.state).toBe("failed");
    expect(controlsFor(entries, ask("markdown/doc"))).toEqual([]);
  });

  test("X2: controls apply when they name one of the ask's kinds or none", () => {
    const entries = [
      ready(
        {
          id: "tools",
          controls: [
            { id: "everywhere", name: "Everywhere" },
            { id: "moving", name: "Moving", kinds: ["clip", "sound"] },
            { id: "docs", name: "Docs", kinds: ["markdown/doc"] },
          ],
        },
        { controls: { everywhere: viewer, moving: viewer, docs: viewer } },
      ),
    ];
    expect(controlsFor(entries, ask("picture")).map((c) => c.id)).toEqual(["tools/everywhere"]);
    expect(controlsFor(entries, ask("picture", "clip")).map((c) => c.id)).toEqual([
      "tools/everywhere",
      "tools/moving",
    ]);
  });

  test("X3: panels are found by slot and by full id, and pages are listed", () => {
    const entries = [
      ready(
        {
          id: "lanes",
          panels: [
            { id: "history", name: "History", slot: "ask.below" },
            { id: "board", name: "Board", slot: "page" },
          ],
        },
        { panels: { history: viewer, board: viewer } },
      ),
    ];
    expect(panelsFor(entries, "ask.below").map((p) => p.id)).toEqual(["lanes/history"]);
    expect(panelsFor(entries, "queue.side")).toEqual([]);
    expect(panelsFor(entries, "page", "lanes/board")).toHaveLength(1);
    expect(panelsFor(entries, "page", "lanes/nope")).toEqual([]);
    expect(pagesOf(entries)).toEqual([{ id: "lanes/board", name: "Board" }]);
  });

  test("X2: a control's answer becomes a custom verdict naming the control", () => {
    const control = { id: "rating", name: "Rating", answers: true };
    expect(customVerdict("rating", control, { score: 4, of: 5 }, "  Four of five ")).toEqual({
      kind: "custom",
      control: "rating/rating",
      value: { score: 4, of: 5 },
      text: "Four of five",
    });
    expect(customVerdict("rating", control, 3, "   ")).toEqual({
      kind: "custom",
      control: "rating/rating",
      value: 3,
    });
    expect(() => customVerdict("loop", { id: "loop", name: "Loop" }, 1)).toThrow(/cannot answer/);
    expect(() => customVerdict("rating", control, 1n)).toThrow(/not JSON/);
  });
});
