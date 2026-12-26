import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "@showby/protocol";
import { createCore, PERSON, sha256Hex } from "../src/index.ts";
import { migrate, SCHEMA_VERSION } from "../src/schema.ts";
import { memorySql, refusal, rig } from "./helpers.ts";

// What getSettings answers: the settings, and the empty price kept for clients older than 0.4.81.
const SHOWN = { ...DEFAULT_SETTINGS, price: {} };

describe("the record", () => {
  test("every change appends an event, an ask has a readable history, and lastSeq is 0 with none", () => {
    {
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
      expect(r.core.events(PERSON, { after: 2, limit: 2 }).events.map((e) => e.seq)).toEqual([
        3, 4,
      ]);

      const detail = r.core.getAsk(PERSON, { id: second.id });
      expect(detail.history.map((h) => h.type)).toEqual([
        "ask.created",
        "ask.unsnoozed",
        "ask.answered",
      ]);
      expect(detail.verdicts).toHaveLength(1);
      expect(detail.ask.verdict).toEqual(detail.verdicts[0]);
    }
    expect(rig().core.lastSeq()).toBe(0);
  });

  test("listAsks filters by lane, state and thing and pages backwards", () => {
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

  test("listAsks searches every word a person reads, case ignored, and the ask's number", () => {
    const r = rig();
    const settle = r.ask({
      project: "landing-party",
      lane: "terrainislands",
      question: "Would you settle here?",
      note: "The north shore",
      thing: "terrain-islands",
      choices: [{ label: "Yes" }, { label: "Further inland", description: "Past the ridge" }],
      files: [r.file("coast.png", { blobMime: "image/png", label: "Dawn light" })],
    }).ask;
    const other = r.ask({ question: "Is the logo too big?", thing: "logo" }).ask;
    r.core.answer(PERSON, {
      id: other.id,
      verdict: { kind: "text", text: "Shrink the shore a bit" },
    });
    const found = (search: string, more = {}) =>
      r.core.listAsks(PERSON, { search, ...more }).asks.map((a) => a.id);
    for (const words of [
      "Would",
      "settle",
      "SETTLE here",
      "terrain-islands",
      "islands",
      "landing-party/terrain",
      "inland",
      "ridge",
      "coast.png",
      "dawn",
      "north",
      `${settle.id}`,
      `#${settle.id}`,
    ])
      expect(found(words)).toEqual([settle.id]);
    expect(found("shore")).toEqual([other.id, settle.id]);
    expect(found("shore", { project: "landing-party" })).toEqual([settle.id]);
    expect(found("settle logo")).toEqual([]);
    expect(found("100%")).toEqual([]);
    expect(found("  ")).toEqual([other.id, settle.id]);
  });

  test("reading the record walks an index, whatever its size, and an old copy gains the indexes", () => {
    const sql = memorySql();
    migrate(sql, SCHEMA_VERSION - 1);
    const core = createCore({ sql, now: () => new Date("2026-11-28T09:00:00.000Z") });
    core.migrate();
    core.registerBlob({ sha256: sha256Hex("p"), size: 1, mime: "image/png" });
    const files = [{ name: "a.png", blob: sha256Hex("p") }];
    const ask = core.ask(PERSON, { project: "game", lane: "main", question: "Q?", files }).ask;
    core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
    const queries: { query: string; params: unknown[] }[] = [];
    const all = sql.all.bind(sql);
    sql.all = (query, ...params) => {
      // The listings, newest first; other reads of asks touch only the unanswered few.
      if (/\basks\b/.test(query) && /DESC LIMIT/.test(query)) queries.push({ query, params });
      return all(query, ...params);
    };
    core.listAsks(PERSON, { kind: "fyi" });
    core.listAsks(PERSON, { project: "game" });
    core.listAsks(PERSON, { project: "game", lane: "main", before: 10 });
    core.lastAnswers(PERSON, { limit: 8 });
    core.listProjects(PERSON, undefined);
    expect(queries.length).toBe(5);
    for (const { query, params } of queries) {
      const plan = sql.db.query(`EXPLAIN QUERY PLAN ${query}`).all(...(params as never[])) as {
        detail: string;
      }[];
      const detail = plan.map((step) => step.detail).join("; ");
      expect(detail).not.toMatch(/SCAN (asks|a)\b|TEMP B-TREE FOR ORDER BY/);
    }
  });

  test("migrating or registering again keeps the data, and a refused operation changes nothing", () => {
    {
      const sql = memorySql();
      const core = createCore({ sql, now: () => new Date() });
      core.migrate();
      core.registerBlob({ sha256: sha256Hex("x"), size: 1 });
      core.migrate();
      expect(core.getBlob(sha256Hex("x"))).toEqual({ sha256: sha256Hex("x"), size: 1 });
      expect(sql.all("SELECT version FROM schema_version")).toEqual([{ version: SCHEMA_VERSION }]);
    }
    {
      const r = rig();
      const sha = sha256Hex("clip");
      r.core.registerBlob({ sha256: sha, size: 10, mime: "video/mp4", duration: 3 });
      r.core.registerBlob({ sha256: sha, size: 10 });
      expect(r.core.getBlob(sha)).toEqual({
        sha256: sha,
        size: 10,
        mime: "video/mp4",
        duration: 3,
      });
      expect(r.core.getBlob(sha256Hex("none"))).toBeNull();
    }
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
      const before = r.core.lastSeq();
      refusal(() => r.ask({ thing: "t9" }));
      expect(r.core.lastSeq()).toBe(before);
      expect(r.core.listAsks(PERSON, undefined).asks).toHaveLength(4);
    }
  });
});

describe("settings", () => {
  test("settings are the defaults until changed, and a change merges", () => {
    const r = rig();
    expect(r.core.getSettings(PERSON, undefined)).toEqual(SHOWN);
    const changed = r.core.putSettings(PERSON, { laneLimit: 6, heldLanes: ["a/*"] });
    expect(changed).toEqual({ ...SHOWN, laneLimit: 6, heldLanes: ["a/*"] });
    expect(r.core.putSettings(PERSON, { notNowMinutes: 5 }).laneLimit).toBe(6);
    expect(r.core.getSettings(PERSON, undefined).notNowMinutes).toBe(5);
    expect(r.core.events(PERSON, undefined).events.at(-1)?.type).toBe("settings.changed");
    expect(refusal(() => r.core.putSettings(PERSON, { laneLimit: -1 })).code).toBe("invalid");
  });

  test("a change may name one key of theme or notify, so two devices' changes both stay", () => {
    const r = rig();
    r.core.putSettings(PERSON, { notify: { held: false } });
    r.core.putSettings(PERSON, { theme: { dark: "ink" } });
    expect(r.core.getSettings(PERSON, undefined)).toEqual({
      ...SHOWN,
      notify: { ...DEFAULT_SETTINGS.notify, held: false },
      theme: { ...DEFAULT_SETTINGS.theme, dark: "ink" },
    });
  });

  test("the window and prices are gone: an older client setting them is refused, and stored ones are dropped", () => {
    const r = rig();
    const error = refusal(() => r.core.putSettings(PERSON, { windowSeconds: 900 } as never));
    expect(error.code).toBe("invalid");
    expect(error.message).toContain('"windowSeconds" is not a setting');
    expect(refusal(() => r.core.putSettings(PERSON, { price: { page: 8 } } as never)).code).toBe(
      "invalid",
    );
    const sql = memorySql();
    // The schema before the window and prices went, before favorites and pages of several files.
    migrate(sql, SCHEMA_VERSION - 4);
    sql.run(
      "INSERT INTO settings (id, value) VALUES (1, ?)",
      JSON.stringify({
        ...DEFAULT_SETTINGS,
        laneLimit: 7,
        windowSeconds: 900,
        price: { page: 60 },
      }),
    );
    migrate(sql);
    const core = createCore({ sql, now: () => new Date() });
    expect(core.getSettings(PERSON, undefined)).toEqual({ ...SHOWN, laneLimit: 7 });
  });
});

describe("themes", () => {
  const theme = {
    id: "dusk",
    name: "Dusk",
    scheme: "dark" as const,
    tokens: { background: "#101010", accent: "oklch(0.7 0.1 250)" },
  };

  test("the person adds, lists, replaces and deletes themes, and an old stored theme stays readable", () => {
    {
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
    }
    {
      const r = rig();
      const old = { ...theme, id: "old", tokens: { border: "#ccc", background: "#111" } };
      r.sql.run("INSERT INTO themes (id, value) VALUES (?, ?)", old.id, JSON.stringify(old));
      expect(r.core.listThemes(PERSON, undefined).themes).toEqual([old]);
    }
  });

  test("a built-in id, a rule, an unknown token or a wrong value is refused, naming each", () => {
    {
      const r = rig();
      for (const id of ["room", "paper"]) {
        expect(refusal(() => r.core.putTheme(PERSON, { ...theme, id })).code).toBe("invalid");
      }
    }
    {
      const r = rig();
      for (const tokens of <Record<string, string>[]>[
        { "Bad Name": "red" },
        { background: "red; display: none" },
        { x: "}" },
      ]) {
        expect(refusal(() => r.core.putTheme(PERSON, { ...theme, tokens })).code).toBe("invalid");
      }
      expect(r.core.putTheme(PERSON, { ...theme, builtin: true }).builtin).toBeUndefined();
    }
    {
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
    }
  });
});

describe("plugins", () => {
  test("a plugin is a manifest plus uploaded files with safe paths, off until turned on", () => {
    {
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
    }
    {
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
    }
  });
});

test("an answer is marked unread after an hour, until an agent reads it or a week passes", () => {
  const r = rig();
  const answered = () => {
    const { ask } = r.ask({ choices: [{ label: "Yes" }, { label: "No" }], again: true });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "choice", choice: 0 } });
    return ask.id;
  };
  const unread = (id: number) => r.core.getAsk(PERSON, { id }).ask.unread;
  const read = answered();
  expect(unread(read)).toBeUndefined();
  r.advance(3601);
  expect(unread(read)).toBe(true);
  expect(r.core.lastAnswers(PERSON, undefined).asks[0]!.unread).toBe(true);
  r.core.ack(PERSON, { ids: r.core.inbox(PERSON, { lane: "lane-a" }).letters.map((l) => l.id) });
  expect(unread(read)).toBeUndefined();
  const never = answered();
  r.advance(6 * 24 * 3600);
  expect(unread(never)).toBe(true);
  r.advance(2 * 24 * 3600);
  expect(unread(never)).toBeUndefined();
});
