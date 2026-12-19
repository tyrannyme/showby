import { describe, expect, test } from "bun:test";
import { type Actor, type MapEdit, type MapView, type TokenInput } from "@showby/protocol";
import { createCore, migrate, PERSON, SCHEMA_VERSION } from "../src/index.ts";
import { placeNote } from "../src/maps.ts";
import { memorySql, refusal, rig, type Rig } from "./helpers.ts";

let AGENT: Actor;
let WATCHER: Actor;
let OTHER: Actor;

function token(r: Rig, input: Omit<TokenInput, "name">): Actor {
  return r.core.authenticate(r.core.createToken(PERSON, { name: "t", ...input }).secret)!;
}

function setup() {
  const r = rig();
  AGENT = token(r, { scopes: ["ask"], project: "game" });
  WATCHER = token(r, { scopes: ["watch"] });
  OTHER = token(r, { scopes: ["ask"], project: "other" });
  const edit = (
    edits: MapEdit[],
    actor: Actor = AGENT,
    extra: { lane?: string; rev?: number } = {},
  ) =>
    r.core.editMap(actor, {
      project: "game",
      map: "boss",
      lane: actor === PERSON ? undefined : "art",
      ...extra,
      edits,
    });
  return { r, edit };
}

function noOverlaps(map: MapView) {
  const notes = map.notes.filter((n) => !n.removed);
  for (const a of notes) {
    for (const b of notes) {
      if (a === b) continue;
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart).toBe(true);
    }
  }
  const frames = map.frames.filter((f) => !f.removed);
  for (const a of frames) {
    for (const b of frames) {
      if (a === b) continue;
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart).toBe(true);
    }
  }
}

describe("maps", () => {
  test("the first edit makes the map; it is never an ask and wakes no one", () => {
    const { r, edit } = setup();
    expect(refusal(() => r.core.getMap(PERSON, { project: "game", map: "boss" })).code).toBe(
      "not_found",
    );
    const { map, ids } = edit([{ op: "add", text: "Circular pit" }]);
    expect(ids).toEqual([1]);
    expect(map.notes[0]).toMatchObject({ id: 1, text: "Circular pit", added: { by: "game/art" } });
    expect(r.core.queue(PERSON, undefined).window).toEqual([]);
    expect(r.core.inbox(AGENT, { project: "game", lane: "art" }).letters).toEqual([]);
    expect(r.core.listMaps(PERSON, undefined).maps.map((m) => `${m.project}/${m.name}`)).toEqual([
      "game/boss",
    ]);
  });

  test("who may read, edit and mark seen", () => {
    const { r, edit } = setup();
    edit([{ op: "add", text: "a" }]);
    const where = { project: "game", map: "boss" };
    expect(r.core.getMap(WATCHER, where).notes).toHaveLength(1);
    expect(r.core.getMap(AGENT, where).notes).toHaveLength(1);
    // Outside its token's projects, a map looks as if it did not exist.
    expect(refusal(() => r.core.getMap(OTHER, where)).code).toBe("not_found");
    expect(r.core.listMaps(OTHER, undefined).maps).toEqual([]);
    expect(
      refusal(() =>
        r.core.editMap(OTHER, { ...where, lane: "x", edits: [{ op: "add", text: "b" }] }),
      ).code,
    ).toBe("not_found");
    expect(
      refusal(() =>
        r.core.editMap(WATCHER, { ...where, lane: "x", edits: [{ op: "add", text: "b" }] }),
      ).code,
    ).toBe("forbidden");
    // An agent says its lane; the person's own edit says none.
    expect(
      refusal(() => r.core.editMap(AGENT, { ...where, edits: [{ op: "add", text: "b" }] })).code,
    ).toBe("invalid");
    const laneBound = token(r, { scopes: ["ask"], project: "game", lane: "art*" });
    expect(
      refusal(() =>
        r.core.editMap(laneBound, { ...where, lane: "audio", edits: [{ op: "add", text: "b" }] }),
      ).code,
    ).toBe("forbidden");
    const mine = r.core.editMap(PERSON, { ...where, edits: [{ op: "add", text: "mine" }] });
    expect(mine.map.notes.at(-1)!.added.by).toBe("person");
    // On the person's own machine an agent names its lane, and is an agent.
    const local = r.core.editMap(PERSON, {
      ...where,
      lane: "design",
      edits: [{ op: "add", text: "c" }],
    });
    expect(local.map.notes.at(-1)!.added.by).toBe("game/design");
    expect(refusal(() => r.core.seeMap(AGENT, where)).code).toBe("forbidden");
    expect(r.core.seeMap(PERSON, where).seen).toBe(local.map.rev);
  });

  test("an edit to something changed since it was read is refused; adding never is; a call is all or nothing", () => {
    const { r, edit } = setup();
    const first = edit([
      { op: "add", text: "one" },
      { op: "add", text: "two" },
    ]);
    const read = first.map.rev;
    // Another agent changes #1 after this one read the map.
    edit([{ op: "edit", id: 1, text: "one, fixed" }], AGENT, { lane: "design" });
    const stale = refusal(() =>
      edit([{ op: "move", id: 1, x: 500, y: 500 }], AGENT, { rev: read }),
    );
    expect(stale.code).toBe("conflict");
    expect(stale.message).toContain("game/design");
    expect(stale.hint).toContain("showby map show game/boss");
    // Its own changes never get in its way, and adding never conflicts.
    expect(edit([{ op: "edit", id: 2, text: "two, mine" }], AGENT, { rev: read }).ids).toEqual([2]);
    expect(
      edit(
        [
          { op: "edit", id: 2, text: "two, again" },
          { op: "add", text: "three" },
        ],
        AGENT,
        { rev: read },
      ).ids,
    ).toEqual([2, 3]);
    // One bad edit and nothing of the call is kept.
    const before = r.core.getMap(PERSON, { project: "game", map: "boss" });
    expect(
      refusal(() =>
        edit([
          { op: "add", text: "four", ref: "f" },
          { op: "link", from: "f", to: 99 },
        ]),
      ).code,
    ).toBe("not_found");
    expect(r.core.getMap(PERSON, { project: "game", map: "boss" })).toEqual(before);
  });

  test("nothing is deleted: removing and bringing back change state, and every change is kept", () => {
    const { r, edit } = setup();
    edit([
      { op: "add", text: "a", ref: "a" },
      { op: "add", text: "b", link: ["a"] },
    ]);
    const removed = edit([{ op: "remove", id: 1 }]).map;
    expect(removed.notes.find((n) => n.id === 1)).toMatchObject({ removed: true, text: "a" });
    expect(refusal(() => edit([{ op: "edit", id: 1, text: "x" }])).hint).toContain("restore");
    const back = edit([{ op: "restore", id: 1 }]).map;
    expect(back.notes.find((n) => n.id === 1)!.removed).toBeUndefined();
    expect(back.links).toMatchObject([{ id: 3, from: 2, to: 1 }]);
    const history = r.sql
      .all<{ what: string }>("SELECT what FROM map_changes ORDER BY rev")
      .map((c) => c.what);
    expect(history).toEqual(["add", "add", "add", "remove", "restore"]);
    expect(r.sql.all("SELECT * FROM events WHERE type = 'map.changed'")).toHaveLength(3);
  });

  test("a placed note never lands on another, beside what it links to and inside the frame it names", () => {
    const { edit } = setup();
    edit([
      { op: "frame", title: "Arena", ref: "arena" },
      { op: "frame", title: "Attacks", ref: "attacks" },
    ]);
    for (let i = 0; i < 12; i++) {
      edit([{ op: "add", text: `arena ${i} `.repeat(i + 1), frame: "Arena" }]);
      edit([{ op: "add", text: `attack ${i}`, frame: "attacks" }]);
    }
    const clip = edit([{ op: "add", text: "Beside #5", link: [5] }]).map;
    noOverlaps(clip);
    const arena = clip.frames.find((f) => f.title === "Arena")!;
    const inArena = clip.notes.filter((n) => n.frame === arena.id);
    // Twelve put there, and the one beside #5, which is in Arena.
    expect(inArena).toHaveLength(13);
    for (const n of inArena)
      expect(n.x >= arena.x && n.y >= arena.y && n.x + n.w <= arena.x + arena.w).toBe(true);
    // Beside #5, and in its frame.
    const five = clip.notes.find((n) => n.id === 5)!;
    const beside = clip.notes.at(-1)!;
    expect(beside.frame).toBe(five.frame!);
    expect(Math.hypot(beside.x - five.x, beside.y - five.y)).toBeLessThan(500);
    // A free note keeps clear of every frame.
    const free = edit([{ op: "add", text: "loose" }]).map.notes.at(-1)!;
    expect(free.frame).toBeUndefined();
    noOverlaps(edit([{ op: "move", id: 5, near: 7 }]).map);
  });

  test("a note joins a frame beside its notes even when frames already overlap", () => {
    const { edit } = setup();
    // Music's top note sits under Arena's tall one, so the two frames' boxes meet.
    let map = edit([
      { op: "frame", title: "Arena", x: 0, y: 0 },
      { op: "frame", title: "Music", x: 0, y: 500 },
      { op: "add", text: "tall\n".repeat(20), frame: "Arena", x: 20, y: 40 },
      { op: "add", text: "drums", frame: "Music", x: 20, y: 480 },
      ...[1, 2, 3, 4, 5].map((i): MapEdit => ({
        op: "add",
        text: "more",
        frame: "Music",
        x: 20,
        y: 520 + i * 90,
      })),
    ]).map;
    map = edit([{ op: "add", text: "loops", frame: "Music", near: 4 }]).map;
    const drums = map.notes.find((n) => n.id === 4)!;
    const loops = map.notes.at(-1)!;
    expect(loops.frame).toBe(2);
    expect(Math.hypot(loops.x - drums.x, loops.y - drums.y)).toBeLessThan(300);
    noOverlaps({ ...map, frames: [] });
  });

  test("a note put in a frame by name reads on in it, right of or below its notes", () => {
    const { edit } = setup();
    let map = edit([
      { op: "frame", title: "Attacks", x: 0, y: 0 },
      { op: "add", text: "tall\n".repeat(14), frame: "Attacks", x: 20, y: 56 },
      { op: "add", text: "short", frame: "Attacks", x: 240, y: 56 },
      { op: "frame", title: "Music", x: -900, y: 0 },
      { op: "add", text: "elsewhere", frame: "Music", x: -880, y: 56 },
    ]).map;
    const before = map.frames[0]!;
    // Linked to a note in another frame, it still goes where Attacks reads on.
    map = edit([
      { op: "add", text: "next", frame: "Attacks" },
      { op: "add", text: "stinger", frame: "Attacks", link: [5] },
    ]).map;
    const frame = map.frames[0]!;
    expect([frame.x, frame.y]).toEqual([before.x, before.y]);
    for (const next of map.notes.slice(-2)) {
      expect(next.frame).toBe(frame.id);
      expect(next.x).toBeGreaterThanOrEqual(frame.x + 20);
      expect(next.y).toBeGreaterThanOrEqual(frame.y + 56);
    }
    noOverlaps(map);
    // Under a note: its left edge, one gap below.
    const short = map.notes.find((n) => n.id === 3)!;
    const under = edit([{ op: "move", id: 6, below: 3 }]).map.notes.find((n) => n.id === 6)!;
    expect([under.x, under.y]).toEqual([short.x, short.y + short.h + 24]);
    // With no room right under it, still under it: never above.
    const lower = edit([{ op: "add", text: "lower", below: 3 }]).map.notes.at(-1)!;
    expect(lower.y).toBeGreaterThanOrEqual(short.y + short.h + 24);
  });

  test("placement is pure: the nearest free spot, clear of notes", () => {
    const notes = [{ x: 0, y: 0, w: 196, h: 80 }];
    const spot = placeNote({ w: 196, h: 80 }, { x: 0, y: 0 }, notes, []);
    expect(spot.x >= 196 + 24 || spot.y >= 80 + 24).toBe(true);
    expect(placeNote({ w: 196, h: 80 }, { x: 0, y: 0 }, [], [])).toEqual({ x: 0, y: 0 });
  });

  test("since the person looked: agents' new, moved, edited and removed things, not the person's own", () => {
    const { r, edit } = setup();
    const where = { project: "game", map: "boss" };
    edit([
      { op: "frame", title: "Arena", x: 0, y: 0 },
      { op: "frame", title: "Open", x: 1000, y: 0 },
      { op: "add", text: "moves", frame: "Open" },
      { op: "add", text: "edited" },
      { op: "add", text: "goes" },
    ]);
    expect(r.core.getMap(PERSON, where).seenAt).toBeUndefined();
    r.core.seeMap(PERSON, where);
    expect(r.core.listMaps(PERSON, undefined).maps[0]!.unseen).toBe(0);
    expect(r.core.getMap(PERSON, where).seenAt).toBeString();
    const was = r.core.getMap(PERSON, where).notes.find((n) => n.id === 3)!;
    edit([
      { op: "move", id: 3, frame: "Arena" },
      { op: "edit", id: 4, text: "edited, again" },
      { op: "remove", id: 5 },
    ]);
    edit([
      { op: "add", text: "new", ref: "n" },
      { op: "add", text: "came and went", ref: "g" },
      { op: "remove", id: "g" },
    ]);
    r.core.editMap(PERSON, { ...where, edits: [{ op: "add", text: "the person's own" }] });
    const map = r.core.getMap(PERSON, where);
    expect(map.changes.map((c) => [c.item, c.what])).toEqual([
      [3, "moved"],
      [4, "edited"],
      [5, "removed"],
      [6, "new"],
    ]);
    expect(map.changes[0]!.from).toEqual({ x: was.x, y: was.y, frame: 2 });
    expect(r.core.listMaps(PERSON, undefined).maps[0]!.unseen).toBe(4);
    // Looking at the second change sees it and those before it.
    r.core.seeMap(PERSON, { ...where, through: map.changes[1]!.rev });
    expect(r.core.getMap(PERSON, where).changes.map((c) => c.item)).toEqual([5, 6]);
    r.core.seeMap(PERSON, where);
    expect(r.core.getMap(PERSON, where).changes).toEqual([]);
    // The marker never goes back.
    expect(r.core.seeMap(PERSON, { ...where, through: 1 }).seen).toBe(map.rev);
  });

  test("a note shows only a picture or a clip, its poster checked, served to whoever may read the map", () => {
    const { r, edit } = setup();
    const page = r.file("page.html", { blobMime: "text/html" });
    expect(
      refusal(() => edit([{ op: "add", file: { name: "page.html", blob: page.blob } }])).code,
    ).toBe("invalid");
    const clip = r.file("beam.mp4", { blobMime: "video/mp4", blobDuration: 6 });
    const poster = r.file("poster.png", { blobMime: "image/png" });
    const big = r.file("poster.jpg", { blobMime: "image/gif" });
    expect(
      refusal(() =>
        edit([{ op: "add", file: { name: "beam.mp4", blob: clip.blob, poster: big.blob } }]),
      ).code,
    ).toBe("invalid");
    const { map } = edit([
      {
        op: "add",
        file: { name: "beam.mp4", blob: clip.blob, poster: poster.blob, width: 1280, height: 720 },
      },
    ]);
    expect(map.notes[0]!.file).toMatchObject({ kind: "clip", duration: 6, mime: "video/mp4" });
    expect(map.notes[0]!.h).toBe(Math.round(240 * 0.5625) + 46 + 26);
    expect(r.core.mapFileBlob(WATCHER, map.id, 1, false)).toMatchObject({
      blob: clip.blob,
      mime: "video/mp4",
    });
    expect(r.core.mapFileBlob(AGENT, map.id, 1, true)).toMatchObject({ blob: poster.blob });
    expect(r.core.mapFileBlob(OTHER, map.id, 1, false)).toBeNull();
  });

  test("a deleted map is out of the way, keeps everything, and comes back whole", () => {
    const { r, edit } = setup();
    const where = { project: "game", map: "boss" };
    const clip = r.file("beam.mp4", { blobMime: "video/mp4", blobDuration: 6 });
    const { map } = edit([
      { op: "add", text: "pit", ref: "p" },
      { op: "add", file: { name: "beam.mp4", blob: clip.blob }, link: ["p"] },
    ]);
    r.core.editMap(PERSON, { project: "game", map: "music", edits: [{ op: "add", text: "x" }] });
    const before = r.core.getMap(PERSON, where);
    const names = (deleted?: boolean) =>
      r.core.listMaps(PERSON, { deleted }).maps.map((m) => m.name);

    // An agent deletes it as its lane; it leaves the list and the unseen count, and so its files.
    expect(r.core.deleteMap(AGENT, { ...where, lane: "art" }).deleted).toEqual({
      by: "game/art",
      at: r.now(),
    });
    expect(names()).toEqual(["music"]);
    expect(r.core.listMaps(PERSON, { deleted: true }).maps).toMatchObject([
      { name: "boss", unseen: 2, deleted: { by: "game/art" } },
    ]);
    expect(r.core.mapFileBlob(PERSON, map.id, 2, false)).toBeNull();

    // By name it is refused, saying who deleted it and how to bring it back; an edit makes no new map.
    for (const fn of [
      () => r.core.getMap(WATCHER, where),
      () => r.core.seeMap(PERSON, where),
      () => edit([{ op: "add", text: "new" }]),
    ]) {
      const no = refusal(fn);
      expect(no.code).toBe("conflict");
      expect(no.message).toContain("deleted by game/art");
      expect(no.hint).toContain("showby map undelete game/boss");
    }
    expect(r.sql.all("SELECT id FROM maps WHERE name = 'boss'")).toHaveLength(1);
    expect(r.sql.all("SELECT * FROM events WHERE type = 'map.changed'")).toHaveLength(3);

    // Only those who may edit it may delete it or bring it back; the person may.
    expect(refusal(() => r.core.undeleteMap(WATCHER, where)).code).toBe("forbidden");
    expect(refusal(() => r.core.undeleteMap(OTHER, { ...where, lane: "x" })).code).toBe(
      "not_found",
    );
    expect(r.core.undeleteMap(PERSON, where).deleted).toBeUndefined();
    expect(r.core.getMap(PERSON, where)).toEqual(before);
    expect(names().sort()).toEqual(["boss", "music"]);
    expect(names(true)).toEqual([]);
    expect(r.core.listMaps(PERSON, undefined).maps.find((m) => m.name === "boss")!.unseen).toBe(2);
    expect(r.core.mapFileBlob(PERSON, map.id, 2, false)).toMatchObject({ blob: clip.blob });
    // Twice is once: nothing more is recorded.
    r.core.undeleteMap(PERSON, where);
    expect(r.sql.all("SELECT * FROM events WHERE type = 'map.changed'")).toHaveLength(4);
    expect(refusal(() => r.core.deleteMap(PERSON, { project: "game", map: "none" })).code).toBe(
      "not_found",
    );
  });

  test("a database from before deleting keeps its maps, and they can be deleted", () => {
    const sql = memorySql();
    migrate(sql, SCHEMA_VERSION - 1);
    const old = createCore({ sql, now: () => new Date("2026-12-01T00:00:00.000Z") });
    old.editMap(PERSON, { project: "game", map: "boss", edits: [{ op: "add", text: "pit" }] });
    const core = createCore({ sql, now: () => new Date("2026-12-02T00:00:00.000Z") });
    core.migrate();
    expect(core.listMaps(PERSON, undefined).maps).toMatchObject([{ name: "boss", notes: 1 }]);
    core.deleteMap(PERSON, { project: "game", map: "boss" });
    expect(core.listMaps(PERSON, { deleted: true }).maps[0]!.deleted).toEqual({
      by: "person",
      at: "2026-12-02T00:00:00.000Z",
    });
    core.undeleteMap(PERSON, { project: "game", map: "boss" });
    expect(core.getMap(PERSON, { project: "game", map: "boss" }).notes[0]!.text).toBe("pit");
  });

  test("a renamed map keeps everything, answers to its old name, and never takes another map's name", () => {
    const { r, edit } = setup();
    const where = { project: "game", map: "boss" };
    edit([{ op: "add", text: "pit" }]);
    const read = r.core.getMap(AGENT, where).rev;
    r.core.editMap(PERSON, { project: "game", map: "music", edits: [{ op: "add", text: "x" }] });
    r.core.editMap(PERSON, { project: "game", map: "old", edits: [{ op: "add", text: "x" }] });
    r.core.deleteMap(PERSON, { project: "game", map: "old" });

    // Another map's name, alive or deleted, is refused and says which.
    const live = refusal(() => r.core.renameMap(PERSON, { ...where, to: "music" }));
    expect([live.code, live.message]).toEqual([
      "conflict",
      "game already has a map called music, so game/boss was not renamed.",
    ]);
    const gone = refusal(() => r.core.renameMap(PERSON, { ...where, to: "old" }));
    expect(gone.message).toContain("deleted map");
    expect(gone.hint).toContain("showby map undelete game/old");
    expect(refusal(() => r.core.renameMap(WATCHER, { ...where, to: "x" })).code).toBe("forbidden");
    expect(refusal(() => r.core.renameMap(OTHER, { ...where, lane: "x", to: "x" })).code).toBe(
      "not_found",
    );

    const renamed = r.core.renameMap(AGENT, { ...where, lane: "art", to: "boss-fight" });
    expect(renamed).toMatchObject({ name: "boss-fight", notes: 1, changedBy: "game/art" });
    expect(r.core.listMaps(PERSON, undefined).maps.map((m) => m.name)).not.toContain("boss");
    // The old name finds the map, so an agent that read it edits it, checked against its read.
    expect(r.core.getMap(WATCHER, where).name).toBe("boss-fight");
    const { map } = edit([{ op: "add", text: "spikes" }], AGENT, { rev: read });
    expect([map.name, map.notes.length]).toEqual(["boss-fight", 2]);
    expect(r.sql.all("SELECT id FROM maps WHERE project = 'game'")).toHaveLength(3);
    expect(r.sql.all("SELECT * FROM events WHERE type = 'map.changed'").at(-2)).toMatchObject({
      data: JSON.stringify({ map: "boss-fight", from: "boss", rev: renamed.rev, by: "game/art" }),
    });
    // A name taken back by a rename is that map's again.
    r.core.renameMap(PERSON, { project: "game", map: "music", to: "boss" });
    expect(r.core.getMap(PERSON, where).notes.map((n) => n.text)).toEqual(["x"]);
    expect(r.core.getMap(PERSON, { project: "game", map: "boss-fight" }).notes).toHaveLength(2);
  });

  test("a picture's caption and width are kept, and an agent's resize keeps notes apart", () => {
    const { r, edit } = setup();
    const shot = r.file("shot.png", { blobMime: "image/png" });
    const file = { name: "shot.png", blob: shot.blob, width: 1600, height: 900 };
    expect(refusal(() => edit([{ op: "add", text: "x", caption: "no" }])).code).toBe("invalid");
    const { map } = edit([
      { op: "add", file, caption: "The pit at dusk", w: 410 },
      { op: "add", text: "right of it", near: 1 },
    ]);
    // 410 snaps to two notes' width.
    expect(map.notes[0]).toMatchObject({ caption: "The pit at dusk", w: 416, h: 234 + 46 });
    noOverlaps(map);

    // Growing it by command moves it clear of its neighbour; the person's stays where it is.
    const grown = edit([{ op: "edit", id: 1, w: 636 }]).map;
    expect(grown.notes[0]!.w).toBe(636);
    noOverlaps(grown);
    const by = (actor: Actor, w: number) =>
      r.core.editMap(actor, { project: "game", map: "boss", edits: [{ op: "edit", id: 1, w }] }).map
        .notes[0]!;
    const before = grown.notes[0]!;
    expect(by(PERSON, 5000)).toMatchObject({ w: 960, x: before.x, y: before.y });
    expect(by(PERSON, 10).w).toBe(120);

    // A new file keeps the chosen width and the caption; an empty caption takes it away.
    const other = r.file("other.png", { blobMime: "image/png" });
    const swapped = edit([
      { op: "edit", id: 1, file: { name: "other.png", blob: other.blob, width: 100, height: 100 } },
    ]).map.notes[0]!;
    expect(swapped).toMatchObject({ w: 120, caption: "The pit at dusk" });
    const bare = edit([{ op: "edit", id: 1, caption: "" }]).map.notes[0]!;
    expect(bare.caption).toBeUndefined();
    expect(r.core.getMap(PERSON, { project: "game", map: "boss" }).notes[0]!.file!.name).toBe(
      "other.png",
    );
  });

  test("a frame's colour is given when it is made, kept, changed, and refused when not a known name", () => {
    const { r, edit } = setup();
    const made = edit([
      { op: "frame", title: "Phases" },
      { op: "frame", title: "Arena" },
      { op: "frame", title: "Feel", color: "ochre" },
    ]).map;
    expect(made.frames.map((f) => f.color)).toEqual(["blue", "teal", "ochre"]);
    // The next after the last, passing over what live frames use.
    expect(edit([{ op: "frame", title: "Attacks" }]).map.frames[3]!.color).toBe("violet");
    edit([{ op: "remove", id: 2 }]);
    expect(edit([{ op: "frame", title: "More" }]).map.frames[4]!.color).toBe("slate");
    expect(r.core.getMap(PERSON, { project: "game", map: "boss" }).frames[0]!.color).toBe("blue");
    r.core.seeMap(PERSON, { project: "game", map: "boss" });
    const changed = edit([{ op: "edit", id: 1, color: "Rose" }]).map;
    expect(changed.frames[0]).toMatchObject({ title: "Phases", color: "rose" });
    expect(changed.changes.find((c) => c.item === 1)?.what).toBe("edited");
    const pink = refusal(() => edit([{ op: "edit", id: 1, color: "pink" }]));
    expect(pink.message).toContain('"pink" is not a frame colour');
    expect(pink.hint).toContain("blue, teal, rose");
    expect(refusal(() => edit([{ op: "frame", title: "X", color: "red" }])).code).toBe("invalid");
    edit([{ op: "add", text: "a note", ref: "n" }]);
    expect(refusal(() => edit([{ op: "edit", id: 6, color: "blue" }])).code).toBe("invalid");
  });

  test("frames from before colours get stable colours by their place, and nothing is rewritten", () => {
    const { r, edit } = setup();
    edit([
      { op: "frame", title: "One" },
      { op: "frame", title: "Two" },
      { op: "frame", title: "Three" },
    ]);
    // As the released code stored them: no colour.
    for (const row of r.sql.all<{ id: number; data: string }>("SELECT id, data FROM map_items")) {
      const { color: _, ...data } = JSON.parse(row.data) as Record<string, unknown>;
      r.sql.run("UPDATE map_items SET data = ? WHERE id = ?", JSON.stringify(data), row.id);
    }
    const before = r.sql.all<{ data: string }>("SELECT data FROM map_items ORDER BY id");
    const read = () => r.core.getMap(PERSON, { project: "game", map: "boss" }).frames;
    expect(read().map((f) => f.color)).toEqual(["blue", "teal", "rose"]);
    expect(read().map((f) => f.color)).toEqual(["blue", "teal", "rose"]);
    expect(r.sql.all<{ data: string }>("SELECT data FROM map_items ORDER BY id")).toEqual(before);
    // Removing one keeps the others' colours, and a new frame takes the next.
    edit([{ op: "remove", id: 2 }]);
    expect(edit([{ op: "frame", title: "Four" }]).map.frames.map((f) => f.color)).toEqual([
      "blue",
      "teal",
      "rose",
      "ochre",
    ]);
  });

  test("a link is an arrow from one note to another; linking them the other way turns it around", () => {
    const { r, edit } = setup();
    edit([
      { op: "add", text: "a" },
      { op: "add", text: "b" },
      { op: "link", from: 1, to: 2 },
    ]);
    expect(edit([{ op: "link", from: 1, to: 2 }]).map.links).toMatchObject([
      { id: 3, from: 1, to: 2 },
    ]);
    const turned = edit([{ op: "link", from: 2, to: 1 }]);
    expect(turned.ids).toEqual([3]);
    expect(turned.map.links).toMatchObject([
      { id: 3, from: 2, to: 1, changed: { by: "game/art" } },
    ]);
    // Changed by the person since the agent read it, the agent's turn is refused.
    const rev = turned.map.rev;
    r.core.editMap(PERSON, {
      project: "game",
      map: "boss",
      edits: [{ op: "link", from: 1, to: 2 }],
    });
    expect(refusal(() => edit([{ op: "link", from: 2, to: 1 }], AGENT, { rev })).code).toBe(
      "conflict",
    );
    expect(r.core.getMap(PERSON, { project: "game", map: "boss" }).links[0]).toMatchObject({
      from: 1,
      to: 2,
    });
  });

  test("limits refuse", () => {
    const { r } = setup();
    for (let i = 0; i < 100; i++) {
      r.core.editMap(PERSON, { project: "game", map: `m${i}`, edits: [{ op: "add", text: "x" }] });
    }
    const full = refusal(() =>
      r.core.editMap(PERSON, {
        project: "game",
        map: "one-more",
        edits: [{ op: "add", text: "x" }],
      }),
    );
    expect(full.message).toContain("100 maps");
    expect(r.core.listMaps(PERSON, undefined).maps).toHaveLength(100);
  });
});
