import { describe, expect, test } from "bun:test";
import type { Actor } from "@showby/protocol";
import { createCore, migrate, PERSON, SCHEMA_VERSION, sha256Hex } from "../src/index.ts";
import { memorySql, refusal, rig, type Rig } from "./helpers.ts";

function windowIds(r: Rig): number[] {
  return r.core.queue(PERSON, undefined).window.map((ask) => ask.id);
}

function project(r: Rig, name: string) {
  return r.core.listProjects(PERSON, undefined).projects.find((p) => p.name === name);
}

describe("projects", () => {
  test("an ask belongs to a project, default when it names none; a name has 1 to 100 characters and no slash or star", () => {
    {
      const r = rig();
      const game = r.ask({ project: "game", lane: "main" }).ask;
      expect(game).toMatchObject({ project: "game", lane: "main" });
      const plain = r.core.ask(PERSON, {
        lane: "main",
        question: "q",
        files: [r.file("a.png", { blobMime: "image/png" })],
      }).ask;
      expect(plain).toMatchObject({ project: "default", lane: "main" });
      expect(r.ask({ project: "  tool  " }).ask.project).toBe("tool");
    }
    {
      const r = rig();
      for (const name of ["", "  ", "a/b", "ga*me", "x".repeat(101)]) {
        expect(refusal(() => r.ask({ project: name })).code).toBe("invalid");
      }
      expect(r.ask({ project: "x".repeat(100) }).ask.state).toBe("open");
    }
  });

  test("the lane limit, replacement, letters and events are per lane within its project", () => {
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ project: "game", lane: "main", thing: `t${i}` });
      const full = refusal(() => r.ask({ project: "game", lane: "main", thing: "t4" }));
      expect(full.code).toBe("lane_full");
      expect(full.message).toContain("game/main");
      // The same lane name in another project is another lane.
      const tool = r.ask({ project: "tool", lane: "main", thing: "t0" });
      expect(tool.replaced).toEqual([]);
      expect(tool.ask.state).toBe("open");

      // A thing replaces only within its own project and lane.
      const again = r.ask({ project: "tool", lane: "main", thing: "t0" });
      expect(again.replaced).toEqual([tool.ask.id]);

      // --after naming an ask in another project replaces nothing.
      const across = r.ask({ project: "tool", lane: "main", thing: "x", after: 1 });
      expect(across.replaced).toEqual([]);
      expect(across.warnings.join(" ")).toContain("another lane, not tool/main");

      r.core.answer(PERSON, { id: 1, verdict: { kind: "none" } });
      const letters = r.core.inbox(PERSON, { project: "game", lane: "main" }).letters;
      expect(letters.map((l) => [l.askId, l.project, l.lane])).toEqual([[1, "game", "main"]]);
      expect(r.core.inbox(PERSON, { project: "tool", lane: "main" }).letters).toEqual([]);
      expect(r.core.inbox(PERSON, { lane: "main" }).letters).toEqual([]);
    }
    {
      const r = rig();
      const ask = r.ask({ project: "game", lane: "art" }).ask;
      const [created] = r.core.events(PERSON, undefined).events;
      expect(created).toMatchObject({ askId: ask.id, project: "game", lane: "art" });
    }
  });

  test("a project exists from its first ask, is listed with its counts, and shares the one window by age", () => {
    {
      const r = rig();
      expect(r.core.listProjects(PERSON, undefined).projects).toEqual([]);
      expect(refusal(() => r.core.setProject(PERSON, { name: "game", paused: true })).code).toBe(
        "not_found",
      );
      const first = r.ask({ project: "game", lane: "a" }).ask;
      r.advance(5);
      r.ask({ project: "game", lane: "a", thing: "2" });
      r.core.putSettings(PERSON, { heldLanes: ["game/held"] });
      r.ask({ project: "game", lane: "held" });
      expect(r.core.listProjects(PERSON, undefined).projects).toEqual([
        {
          name: "game",
          paused: false,
          focused: false,
          open: 2,
          inWindow: 2,
          waiting: 0,
          putBack: 0,
          held: 1,
          createdAt: first.createdAt,
          lastAskAt: r.now(),
        },
      ]);
    }
    {
      const r = rig();
      const a = r.ask({ project: "game" }).ask;
      r.advance(1);
      const b = r.ask({ project: "tool" }).ask;
      r.advance(1);
      const c = r.ask({ project: "game", lane: "art" }).ask;
      const q = r.core.queue(PERSON, undefined);
      expect(q.window.map((x) => [x.id, x.project])).toEqual([
        [a.id, "game"],
        [b.id, "tool"],
        [c.id, "game"],
      ]);
      expect(q.focus).toBeNull();
      expect(q.paused).toBe(0);
    }
  });
});

describe("pause", () => {
  test("a paused project still takes asks, keeps them out of the window, and they rejoin by age; each change is recorded once", () => {
    {
      const r = rig();
      const game = r.ask({ project: "game" }).ask;
      const tool = r.ask({ project: "tool" }).ask;
      const summary = r.core.setProject(PERSON, { name: "game", paused: true });
      expect(summary).toMatchObject({
        name: "game",
        paused: true,
        open: 1,
        inWindow: 0,
        waiting: 1,
      });
      expect(windowIds(r)).toEqual([tool.id]);
      expect(r.core.getAsk(PERSON, { id: game.id }).ask.place).toBe("paused");

      const later = r.ask({ project: "game", thing: "later" }).ask;
      expect(later.place).toBe("paused");
      const q = r.core.queue(PERSON, undefined);
      expect(q.paused).toBe(2);
      expect(q.waiting.count).toBe(0);
      // The lane limit still applies while paused.
      r.ask({ project: "game", thing: "3" });
      r.ask({ project: "game", thing: "4" });
      expect(refusal(() => r.ask({ project: "game", thing: "5" })).code).toBe("lane_full");
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { windowSeconds: 5 });
      const old = r.ask({ project: "game" }).ask;
      r.core.setProject(PERSON, { name: "game", paused: true });
      r.advance(10);
      const newer = r.ask({ project: "tool" }).ask;
      expect(windowIds(r)).toEqual([newer.id]);
      r.advance(10);
      r.core.setProject(PERSON, { name: "game", paused: false });
      const back = r.core.getAsk(PERSON, { id: old.id }).ask;
      expect(back.queuedAt).toBe(old.queuedAt);
      expect(windowIds(r)).toEqual([old.id]);
      expect(r.core.getAsk(PERSON, { id: newer.id }).ask.place).toBe("queued");
    }
    {
      const r = rig();
      r.ask({ project: "game" });
      r.core.setProject(PERSON, { name: "game", paused: true });
      r.core.setProject(PERSON, { name: "game", paused: true });
      r.core.setProject(PERSON, { name: "game", paused: false });
      const types = r.core.events(PERSON, undefined).events.map((e) => [e.type, e.project]);
      expect(types.slice(1)).toEqual([
        ["project.paused", "game"],
        ["project.resumed", "game"],
      ]);
    }
  });

  test("a paused project still gets its letters, and pausing needs the answer scope", () => {
    {
      const r = rig();
      const open = r.ask({ project: "game", lane: "a" }).ask;
      r.core.putSettings(PERSON, { heldLanes: ["game/b"] });
      const held = r.ask({ project: "game", lane: "b" }).ask;
      r.core.setProject(PERSON, { name: "game", paused: true });
      r.core.answer(PERSON, { id: open.id, verdict: { kind: "none" } });
      r.core.return(PERSON, { id: held.id, reason: "Too dark" });
      expect(r.core.inbox(PERSON, { project: "game", lane: "a" }).letters).toHaveLength(1);
      expect(r.core.inbox(PERSON, { project: "game", lane: "b" }).letters).toHaveLength(1);
    }
    {
      const r = rig();
      r.ask({ project: "game" });
      const watcher: Actor = { scopes: ["watch"] };
      expect(refusal(() => r.core.setProject(watcher, { name: "game", paused: true })).code).toBe(
        "forbidden",
      );
      expect(refusal(() => r.core.setFocus(watcher, { project: "game" })).code).toBe("forbidden");
      expect(r.core.listProjects(watcher, undefined).projects).toHaveLength(1);
    }
  });
});

describe("focus", () => {
  test("with a focus only that project enters the window, and the focus names a project that has asked", () => {
    {
      const r = rig();
      const game = r.ask({ project: "game" }).ask;
      const tool = r.ask({ project: "tool" }).ask;
      expect(r.core.setFocus(PERSON, { project: "tool" })).toEqual({ focus: "tool" });
      const q = r.core.queue(PERSON, undefined);
      expect(q.window.map((a) => a.id)).toEqual([tool.id]);
      expect(q.focus).toBe("tool");
      expect(q.paused).toBe(1);
      expect(r.core.getAsk(PERSON, { id: game.id }).ask.place).toBe("paused");
      expect(project(r, "tool")?.focused).toBe(true);
      expect(project(r, "game")?.focused).toBe(false);

      expect(r.core.setFocus(PERSON, { project: null })).toEqual({ focus: null });
      expect(windowIds(r)).toEqual([game.id, tool.id]);
      const changes = r.core
        .events(PERSON, undefined)
        .events.filter((e) => e.type === "focus.changed");
      expect(changes.map((e) => e.data)).toEqual([
        { focus: "tool", was: null },
        { focus: null, was: "tool" },
      ]);
    }
    {
      const r = rig();
      expect(refusal(() => r.core.setFocus(PERSON, { project: "game" })).code).toBe("not_found");
      expect(r.core.setFocus(PERSON, { project: null })).toEqual({ focus: null });
      expect(r.core.events(PERSON, undefined).events).toEqual([]);
    }
  });

  test("the last of pause and focus wins, so the window never goes empty between them", () => {
    {
      const r = rig();
      const game = r.ask({ project: "game" }).ask;
      const tool = r.ask({ project: "tool" }).ask;
      r.core.setFocus(PERSON, { project: "game" });
      const summary = r.core.setProject(PERSON, { name: "game", paused: true });
      expect(summary).toMatchObject({ paused: true, focused: false });
      const q = r.core.queue(PERSON, undefined);
      expect(q.focus).toBeNull();
      expect(q.window.map((a) => a.id)).toEqual([tool.id]);
      expect(r.core.getAsk(PERSON, { id: game.id }).ask.place).toBe("paused");
    }
    {
      const r = rig();
      const game = r.ask({ project: "game" }).ask;
      r.ask({ project: "tool" });
      r.core.setProject(PERSON, { name: "game", paused: true });
      r.core.setFocus(PERSON, { project: "game" });
      expect(project(r, "game")).toMatchObject({ paused: false, focused: true });
      expect(windowIds(r)).toEqual([game.id]);
      const types = r.core.events(PERSON, undefined).events.map((e) => e.type);
      expect(types.slice(-2)).toEqual(["project.resumed", "focus.changed"]);
    }
  });
});

describe("the record and tokens by project", () => {
  test("the record reads by project, and held lanes match <project>/<lane>", () => {
    {
      const r = rig();
      const a = r.ask({ project: "game", lane: "main" }).ask;
      const b = r.ask({ project: "tool", lane: "main" }).ask;
      const byProject = (name: string, lane?: string) =>
        r.core.listAsks(PERSON, { project: name, lane }).asks.map((x) => x.id);
      expect(byProject("game")).toEqual([a.id]);
      expect(byProject("tool", "main")).toEqual([b.id]);
      expect(byProject("none")).toEqual([]);
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["game/art*", "tool/*"] });
      expect(r.ask({ project: "game", lane: "art-ui" }).ask.state).toBe("held");
      expect(r.ask({ project: "game", lane: "code" }).ask.state).toBe("open");
      expect(r.ask({ project: "tool", lane: "anything" }).ask.state).toBe("held");
      expect(r.ask({ project: "default", lane: "tool" }).ask.state).toBe("open");
    }
  });

  test("a token limited by project and lane patterns may only ask, withdraw, read and ack within them", () => {
    {
      const r = rig();
      const agent: Actor = { scopes: ["ask"], project: "game" };
      const mine = r.ask({ project: "game", lane: "walk" }, agent).ask;
      const refused = refusal(() => r.ask({ project: "tool", lane: "walk" }, agent));
      expect(refused.code).toBe("forbidden");
      expect(refused.message).toContain('projects matching "game"');
      expect(refusal(() => r.ask({ lane: "walk" }, agent)).code).toBe("forbidden");

      const theirs = r.ask({ project: "tool", lane: "walk" }).ask;
      expect(refusal(() => r.core.withdraw(agent, { id: theirs.id })).code).toBe("not_found");
      expect(refusal(() => r.core.inbox(agent, { project: "tool", lane: "walk" })).code).toBe(
        "forbidden",
      );
      r.core.answer(PERSON, { id: theirs.id, verdict: { kind: "none" } });
      r.core.answer(PERSON, { id: mine.id, verdict: { kind: "none" } });
      const theirLetter = r.core.inbox(PERSON, { project: "tool", lane: "walk" }).letters[0]!;
      const myLetter = r.core.inbox(agent, { project: "game", lane: "walk" }).letters[0]!;
      expect(r.core.ack(agent, { ids: [theirLetter.id, myLetter.id] })).toEqual({ acked: 1 });
      expect(r.core.inbox(PERSON, { project: "tool", lane: "walk" }).letters).toHaveLength(1);
    }
    {
      const r = rig();
      const agent: Actor = { scopes: ["ask"], project: "ga*", lane: "art*" };
      expect(r.ask({ project: "game", lane: "art-ui" }, agent).ask.state).toBe("open");
      expect(r.ask({ project: "gallery", lane: "art" }, agent).ask.state).toBe("open");
      expect(refusal(() => r.ask({ project: "game", lane: "code" }, agent)).code).toBe("forbidden");
      expect(refusal(() => r.ask({ project: "tool", lane: "art" }, agent)).code).toBe("forbidden");
      const theirs = r.ask({ project: "game", lane: "code" }).ask;
      expect(refusal(() => r.core.withdraw(agent, { id: theirs.id })).code).toBe("not_found");
    }
  });

  test("a token keeps its project pattern and says so", () => {
    const r = rig();
    const { token, secret } = r.core.createToken(PERSON, {
      name: "agent",
      scopes: ["ask"],
      project: "game",
      lane: "art*",
    });
    expect(token).toMatchObject({ project: "game", lane: "art*" });
    const actor = r.core.authenticate(secret)!;
    expect(actor).toMatchObject({ project: "game", lane: "art*" });
    expect(r.core.me(actor, undefined)).toMatchObject({ project: "game", lane: "art*" });
  });
});

/** A database at schema 2, the last before projects, with rows in it. */
function oldDatabase() {
  const sql = memorySql();
  migrate(sql, 2);
  const ask = (id: number, lane: string, state: string, at: string) =>
    sql.run(
      `INSERT INTO asks (id, lane, question, choices, state, price, created_at, queued_at)
       VALUES (?, ?, 'q', '[]', ?, 5, ?, ?)`,
      id,
      lane,
      state,
      at,
      at,
    );
  ask(1, "showby/main", "open", "2026-11-01T00:00:00.000Z");
  ask(2, "garden/remote", "answered", "2026-11-02T00:00:00.000Z");
  ask(3, "loose", "open", "2026-11-03T00:00:00.000Z");
  ask(4, "showby/feature/x", "open", "2026-11-04T00:00:00.000Z");
  ask(5, "/odd", "open", "2026-11-05T00:00:00.000Z");
  sql.run(
    "INSERT INTO ask_files (ask_id, idx, name, blob, size, mime, kind, price) VALUES (1, 0, 'a.png', ?, 1, 'image/png', 'picture', 5)",
    sha256Hex("a"),
  );
  sql.run(
    "INSERT INTO letters (lane, ask_id, kind, at) VALUES ('garden/remote', 2, 'verdict', '2026-11-02T00:00:00.000Z')",
  );
  sql.run(
    "INSERT INTO events (at, type, ask_id, lane) VALUES ('2026-11-01T00:00:00.000Z', 'ask.created', 1, 'showby/main')",
  );
  sql.run(
    "INSERT INTO events (at, type, ask_id, lane) VALUES ('2026-11-03T00:00:00.000Z', 'ask.created', 3, 'loose')",
  );
  sql.run("INSERT INTO events (at, type) VALUES ('2026-11-03T00:00:00.000Z', 'settings.changed')");
  const token = (name: string, lane: string | null) =>
    sql.run(
      "INSERT INTO tokens (name, scopes, lane, secret_hash, created_at) VALUES (?, '[\"ask\"]', ?, ?, '2026-11-01T00:00:00.000Z')",
      name,
      lane,
      sha256Hex(name),
    );
  token("whole", "showby/*");
  token("part", "garden/re*");
  token("bare", "loose");
  token("star", "*");
  token("free", null);
  sql.run(
    "INSERT INTO settings (id, value) VALUES (1, ?)",
    JSON.stringify({ heldLanes: ["intern/*", "loose", "*"], windowSeconds: 900 }),
  );
  return sql;
}

describe("the migration to projects", () => {
  test("the migration splits existing lanes at their first slash, once", () => {
    {
      const sql = oldDatabase();
      const core = createCore({ sql, now: () => new Date("2026-11-28T00:00:00.000Z") });
      core.migrate();
      const asks = core
        .listAsks(PERSON, undefined)
        .asks.map((a) => [a.id, a.project, a.lane])
        .toSorted((a, b) => (a[0] as number) - (b[0] as number));
      expect(asks).toEqual([
        [1, "showby", "main"],
        [2, "garden", "remote"],
        [3, "default", "loose"],
        [4, "showby", "feature/x"],
        [5, "default", "/odd"],
      ]);
      expect(core.inbox(PERSON, { project: "garden", lane: "remote" }).letters).toHaveLength(1);
      const events = core.events(PERSON, undefined).events.map((e) => [e.project, e.lane]);
      expect(events).toEqual([
        ["showby", "main"],
        ["default", "loose"],
        [undefined, undefined],
      ]);
      expect(
        core.listProjects(PERSON, undefined).projects.map((p) => [p.name, p.createdAt]),
      ).toEqual([
        ["default", "2026-11-03T00:00:00.000Z"],
        ["garden", "2026-11-02T00:00:00.000Z"],
        ["showby", "2026-11-01T00:00:00.000Z"],
      ]);
      const tokens = core
        .listTokens(PERSON, undefined)
        .tokens.map((t) => [t.name, t.project, t.lane]);
      expect(tokens).toEqual([
        ["whole", "showby", undefined],
        ["part", "garden", "re*"],
        ["bare", "default", "loose"],
        ["star", undefined, undefined],
        ["free", undefined, undefined],
      ]);
      const settings = core.getSettings(PERSON, undefined);
      expect(settings.heldLanes).toEqual(["intern/*", "default/loose", "*"]);
      expect(settings.windowSeconds).toBe(900);
      // The window still works over the moved rows.
      expect(core.queue(PERSON, undefined).window.map((a) => a.id)).toEqual([1, 3, 4, 5]);
    }
    {
      const sql = oldDatabase();
      const core = createCore({ sql, now: () => new Date() });
      core.migrate();
      const before = sql.all("SELECT id, project, lane FROM asks ORDER BY id");
      core.migrate();
      migrate(sql);
      expect(sql.all("SELECT id, project, lane FROM asks ORDER BY id")).toEqual(before);
      expect(sql.all("SELECT version FROM schema_version")).toEqual([{ version: SCHEMA_VERSION }]);
    }
  });
});
