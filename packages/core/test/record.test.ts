import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { createCore, PERSON, sha256Hex } from "../src/index.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { memorySql, refusal, rig } from "./helpers.ts";

describe("the record", () => {
  test("H2: every change appends an event, and an ask's history is readable", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now" } });
    const second = r.ask({ thing: "logo" }).ask;
    r.core.unsnooze(PERSON, { id: second.id });
    r.core.answer(PERSON, { id: second.id, verdict: { kind: "text", text: "Fine" } });

    const { events, next } = r.core.events(PERSON, undefined);
    expect(events.map((e) => [e.type, e.askId])).toEqual([
      ["ask.created", first.id],
      ["ask.snoozed", first.id],
      ["ask.created", second.id],
      ["ask.superseded", first.id],
      ["ask.unsnoozed", second.id],
      ["ask.answered", second.id],
    ]);
    expect(next).toBe(r.core.lastSeq());
    expect(r.core.events(PERSON, { after: next, wait: 10 })).toEqual({ events: [], next });
    expect(r.core.events(PERSON, { after: 2, limit: 2 }).events.map((e) => e.seq)).toEqual([3, 4]);

    const detail = r.core.getAsk(PERSON, { id: second.id });
    expect(detail.history.map((h) => h.type)).toEqual([
      "ask.created",
      "ask.unsnoozed",
      "ask.answered",
    ]);
    expect(detail.verdicts).toHaveLength(1);
    expect(detail.ask.verdict).toEqual(detail.verdicts[0]);
  });

  test("H2: listAsks filters by lane, state and thing and pages backwards", () => {
    const r = rig();
    for (let i = 0; i < 5; i++) r.ask({ lane: `l${i % 2}`, thing: `t${i}` });
    expect(r.core.listAsks(PERSON, { lane: "l0" }).asks.map((a) => a.id)).toEqual([5, 3, 1]);
    expect(r.core.listAsks(PERSON, { thing: "t3" }).asks.map((a) => a.id)).toEqual([4]);
    const page = r.core.listAsks(PERSON, { limit: 2 });
    expect(page.asks.map((a) => a.id)).toEqual([5, 4]);
    expect(page.next).toBe(4);
    const rest = r.core.listAsks(PERSON, { limit: 2, before: page.next });
    expect(rest.asks.map((a) => a.id)).toEqual([3, 2]);
    expect(r.core.listAsks(PERSON, { before: 2 }).next).toBeUndefined();
    expect(r.core.listAsks(PERSON, { state: "answered" }).asks).toEqual([]);
  });

  test("lastSeq is 0 with no events", () => {
    expect(rig().core.lastSeq()).toBe(0);
  });

  test("migrate is safe to run again and keeps the data", () => {
    const sql = memorySql();
    const core = createCore({ sql, now: () => new Date() });
    core.migrate();
    core.registerBlob({ sha256: sha256Hex("x"), size: 1 });
    core.migrate();
    expect(core.getBlob(sha256Hex("x"))).toEqual({ sha256: sha256Hex("x"), size: 1 });
    expect(sql.all("SELECT version FROM schema_version")).toEqual([{ version: SCHEMA_VERSION }]);
  });

  test("registering a blob again keeps what was known", () => {
    const r = rig();
    const sha = sha256Hex("clip");
    r.core.registerBlob({ sha256: sha, size: 10, mime: "video/mp4", duration: 3 });
    r.core.registerBlob({ sha256: sha, size: 10 });
    expect(r.core.getBlob(sha)).toEqual({ sha256: sha, size: 10, mime: "video/mp4", duration: 3 });
    expect(r.core.getBlob(sha256Hex("none"))).toBeNull();
  });

  test("a refused operation changes nothing", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
    const before = r.core.lastSeq();
    refusal(() => r.ask({ thing: "t9" }));
    expect(r.core.lastSeq()).toBe(before);
    expect(r.core.listAsks(PERSON, undefined).asks).toHaveLength(4);
  });
});

describe("settings", () => {
  test("settings are the defaults until changed, and a change merges", () => {
    const r = rig();
    expect(r.core.getSettings(PERSON, undefined)).toEqual(DEFAULT_SETTINGS);
    const changed = r.core.putSettings(PERSON, { windowSeconds: 300, heldLanes: ["a/*"] });
    expect(changed).toEqual({ ...DEFAULT_SETTINGS, windowSeconds: 300, heldLanes: ["a/*"] });
    expect(r.core.putSettings(PERSON, { notNowMinutes: 5 }).windowSeconds).toBe(300);
    expect(r.core.getSettings(PERSON, undefined).notNowMinutes).toBe(5);
    expect(r.core.events(PERSON, undefined).events.at(-1)?.type).toBe("settings.changed");
    expect(refusal(() => r.core.putSettings(PERSON, { windowSeconds: -1 })).code).toBe("invalid");
  });
});

describe("themes", () => {
  const theme = {
    id: "dusk",
    name: "Dusk",
    scheme: "dark" as const,
    tokens: { background: "#101010", accent: "oklch(0.7 0.1 250)" },
  };

  test("T1: the person adds, lists, replaces and deletes their own themes", () => {
    const r = rig();
    expect(r.core.listThemes(PERSON, undefined).themes).toEqual([]);
    expect(r.core.putTheme(PERSON, theme)).toEqual(theme);
    r.core.putTheme(PERSON, { ...theme, name: "Dusk 2" });
    expect(r.core.listThemes(PERSON, undefined).themes).toEqual([{ ...theme, name: "Dusk 2" }]);
    expect(r.core.deleteTheme(PERSON, { id: "dusk" })).toEqual({ deleted: true });
    expect(r.core.deleteTheme(PERSON, { id: "dusk" })).toEqual({ deleted: false });
    expect(r.core.events(PERSON, undefined).events.map((e) => e.type)).toEqual([
      "theme.changed",
      "theme.changed",
      "theme.changed",
    ]);
  });

  test("T1: the built-in themes room and paper cannot be stored", () => {
    const r = rig();
    for (const id of ["room", "paper"]) {
      expect(refusal(() => r.core.putTheme(PERSON, { ...theme, id })).code).toBe("invalid");
    }
  });

  test("T2: a theme holds only custom property values, never rules", () => {
    const r = rig();
    for (const tokens of <Record<string, string>[]>[
      { "Bad Name": "red" },
      { background: "red; display: none" },
      { x: "}" },
    ]) {
      expect(refusal(() => r.core.putTheme(PERSON, { ...theme, tokens })).code).toBe("invalid");
    }
    expect(r.core.putTheme(PERSON, { ...theme, builtin: true }).builtin).toBeUndefined();
  });

  test("T2: a new theme with an unknown token or a wrong value is refused, naming each", () => {
    const r = rig();
    const error = refusal(() =>
      r.core.putTheme(PERSON, {
        ...theme,
        tokens: { border: "#ccc", "font-sans": "Inter", radius: "big", accent: "#0a84ff" },
      }),
    );
    expect(error.code).toBe("invalid");
    expect(error.message).toContain('"border" is not a theme token. Did you mean "line"?');
    expect(error.message).toContain('"font-sans" is not a theme token. Did you mean "type-ui"?');
    expect(error.message).toContain('"radius" is a length');
    expect(error.message).not.toContain("accent");
    expect(r.core.listThemes(PERSON, undefined).themes).toEqual([]);
  });

  test("T2: a theme stored before the token check stays readable", () => {
    const r = rig();
    const old = { ...theme, id: "old", tokens: { border: "#ccc", background: "#111" } };
    r.sql.run("INSERT INTO themes (id, value) VALUES (?, ?)", old.id, JSON.stringify(old));
    expect(r.core.listThemes(PERSON, undefined).themes).toEqual([old]);
  });
});

describe("plugins", () => {
  test("X5: a plugin is a manifest plus registered files, off until the person turns it on", () => {
    const r = rig();
    const entry = r.file("index.js", { blobMime: "text/javascript" });
    const style = r.file("style.css");
    const installed = r.core.putPlugin(PERSON, {
      manifest: { id: "viewer", name: "Viewer", version: "1.0.0", entry: "index.js" },
      files: [
        { path: "index.js", blob: entry.blob },
        { path: "css/style.css", blob: style.blob, mime: "text/css" },
      ],
    });
    expect(installed.enabled).toBe(false);
    expect(installed.files).toEqual([
      { path: "css/style.css", blob: style.blob, size: 100, mime: "text/css" },
      { path: "index.js", blob: entry.blob, size: 100, mime: "text/javascript" },
    ]);
    expect(r.core.pluginBlob("viewer", "index.js")).toBeNull();

    r.core.setPluginEnabled(PERSON, { id: "viewer", enabled: true });
    expect(r.core.pluginBlob("viewer", "index.js")).toEqual({
      blob: entry.blob,
      mime: "text/javascript",
      size: 100,
    });
    expect(r.core.pluginBlob("viewer", "missing.js")).toBeNull();

    // Reinstalling keeps it on.
    expect(
      r.core.putPlugin(PERSON, {
        manifest: { id: "viewer", name: "Viewer", version: "1.0.1", entry: "index.js" },
        files: [{ path: "index.js", blob: entry.blob }],
      }),
    ).toMatchObject({ enabled: true, manifest: { version: "1.0.1" } });
    expect(r.core.pluginBlob("viewer", "css/style.css")).toBeNull();

    expect(r.core.listPlugins(PERSON, undefined).plugins).toHaveLength(1);
    expect(r.core.deletePlugin(PERSON, { id: "viewer" })).toEqual({ deleted: true });
    expect(r.core.deletePlugin(PERSON, { id: "viewer" })).toEqual({ deleted: false });
    expect(r.core.pluginBlob("viewer", "index.js")).toBeNull();
    expect(
      refusal(() => r.core.setPluginEnabled(PERSON, { id: "viewer", enabled: true })).code,
    ).toBe("not_found");
  });

  test("X5: a plugin's files must be uploaded, with safe paths, and include its entry", () => {
    const r = rig();
    const manifest = { id: "p", name: "P", version: "1" };
    const blob = r.file("a.js").blob;
    expect(
      refusal(() =>
        r.core.putPlugin(PERSON, { manifest, files: [{ path: "a.js", blob: "b".repeat(64) }] }),
      ).code,
    ).toBe("missing_blob");
    for (const path of ["../a.js", "/a.js", "a//b.js", "a\\b.js", "./a.js"]) {
      expect(
        refusal(() => r.core.putPlugin(PERSON, { manifest, files: [{ path, blob }] })).code,
      ).toBe("invalid");
    }
    expect(
      refusal(() =>
        r.core.putPlugin(PERSON, {
          manifest,
          files: [
            { path: "a.js", blob },
            { path: "a.js", blob },
          ],
        }),
      ).code,
    ).toBe("invalid");
    expect(
      refusal(() =>
        r.core.putPlugin(PERSON, { manifest: { ...manifest, entry: "main.js" }, files: [] }),
      ).code,
    ).toBe("invalid");
  });
});
