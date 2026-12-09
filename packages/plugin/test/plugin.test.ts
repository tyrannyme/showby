import { expect, test } from "bun:test";
import type { PluginManifest } from "@showby/protocol";
import { definePlugin, moduleProblems, splitKind, toPluginModule } from "../src/index.ts";

const manifest: PluginManifest = {
  id: "tools",
  name: "Tools",
  version: "1.0.0",
  entry: "index.js",
  kinds: [{ kind: "doc", name: "Doc", match: { ext: [".doc"] }, price: 20 }],
  controls: [{ id: "rate", name: "Rate", answers: true }],
  panels: [{ id: "side", name: "Side", slot: "queue.side" }],
};

test("definePlugin is optional sugar, and problems with a module are named in plain words", () => {
  {
    // definePlugin is optional sugar: the plain object is the same module
    const plain = { controls: { rate: () => {} }, panels: { side: () => {} } };
    expect(definePlugin(plain)).toBe(plain);
    expect(toPluginModule({ default: plain })).toBe(plain);
    expect(moduleProblems(manifest, toPluginModule({ default: plain }))).toEqual([]);
  }
  {
    // problems with a module are named in plain words
    expect(moduleProblems(manifest, null)).toEqual([
      'The module of "tools" exports no plugin object.',
    ]);
    expect(
      moduleProblems(manifest, {
        viewers: { doc: "nope" },
        controls: {},
        panels: { side: () => {} },
      }),
    ).toEqual([
      "viewers.doc is not a function.",
      'The control "rate" is declared in showby.json but not exported.',
    ]);
  }
});

test("a plugin kind is named after its plugin", () => {
  expect(splitKind("tools/doc")).toEqual({ pluginId: "tools", name: "doc" });
  expect(splitKind("clip")).toBeUndefined();
  expect(splitKind("/doc")).toBeUndefined();
});
