// Maps: notes, links and frames on a free canvas, edited by the person and by agents. Nothing is
// deleted: removing changes an item's state, deleting a map only puts it out of the way, and every
// change is a row in map_changes, the map's history, whose number (`rev`) only grows.
import {
  type Actor,
  type BlobRecord,
  type Output,
  type EventType,
  FRAME_COLORS,
  type FrameColor,
  MAPS,
  type MapChange,
  type MapEdit,
  type MapFile,
  type MapFileInput,
  type MapFrame,
  type MapLink,
  type MapNote,
  type MapRef,
  type MapSummary,
  type MapView,
  mediaWidth,
  POSTER_MAX_BYTES,
  POSTER_TYPES,
  ShowbyError,
} from "@showby/protocol";
import type { Sql } from "./ports.ts";
import { matchesPattern, present } from "./util.ts";

export const MAP_TABLES = [
  `CREATE TABLE maps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    name TEXT NOT NULL,
    next_item INTEGER NOT NULL DEFAULT 1,
    rev INTEGER NOT NULL DEFAULT 0,
    seen INTEGER NOT NULL DEFAULT 0,
    seen_at TEXT,
    created_at TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    changed_by TEXT NOT NULL,
    UNIQUE (project, name)
  )`,
  `CREATE TABLE map_items (
    map_id INTEGER NOT NULL,
    id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0,
    data TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    added_rev INTEGER NOT NULL,
    changed_by TEXT NOT NULL,
    changed_at TEXT NOT NULL,
    changed_rev INTEGER NOT NULL,
    PRIMARY KEY (map_id, id)
  )`,
  `CREATE TABLE map_changes (
    rev INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id INTEGER NOT NULL,
    item INTEGER NOT NULL,
    at TEXT NOT NULL,
    by TEXT NOT NULL,
    what TEXT NOT NULL,
    before TEXT,
    after TEXT
  )`,
  `CREATE INDEX map_changes_map ON map_changes (map_id, rev)`,
];

export const PERSON_BY = "person";

const FRAME_PAD = MAPS.framePad;
const FRAME_TOP = MAPS.frameTop;
const EMPTY_FRAME = { w: 240, h: 120 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type NoteData = {
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  file?: MapFile;
  caption?: string;
  frame?: number;
};
/** A frame from before colours has none stored: it has one by its place among the frames. */
type FrameData = { title: string; x: number; y: number; color?: FrameColor };
type LinkData = { from: number; to: number };
type Data = NoteData | FrameData | LinkData;
type Kind = "note" | "frame" | "link";
type What = "add" | "edit" | "move" | "shift" | "remove" | "restore" | "rename";

interface Item {
  id: number;
  kind: Kind;
  removed: boolean;
  data: Data;
  added: { by: string; at: string; rev: number };
  changed: { by: string; at: string; rev: number };
}
interface ItemRow {
  id: number;
  kind: Kind;
  removed: number;
  data: string;
  added_by: string;
  added_at: string;
  added_rev: number;
  changed_by: string;
  changed_at: string;
  changed_rev: number;
}
interface MapRow {
  id: number;
  project: string;
  name: string;
  next_item: number;
  rev: number;
  seen: number;
  seen_at: string | null;
  changed_at: string;
  changed_by: string;
  deleted_at: string | null;
  deleted_by: string | null;
}
interface ChangeRow {
  rev: number;
  item: number;
  at: string;
  by: string;
  what: What;
  before: string | null;
}

/**
 * A note's box: words are 196 wide and as tall as their lines are likely to be; a picture or clip
 * keeps its shape at the width given, with its caption's lines under it.
 */
export function noteSize(note: {
  text?: string;
  file?: Pick<MapFile, "kind" | "width" | "height">;
  caption?: string;
  w?: number;
}): {
  w: number;
  h: number;
} {
  if (note.file) {
    const { width, height, kind } = note.file;
    const ratio = width && height ? Math.min(1.5, Math.max(0.3, height / width)) : 0.5625;
    // A tall picture is as narrow as a note of words, so it does not tower.
    const w =
      note.w !== undefined ? mediaWidth(note.w) : ratio > 1 ? MAPS.noteWidth : MAPS.mediaWidth;
    // At 11.5 px a character is about 6 units wide; counting 6.6 errs toward a taller box.
    const lines = note.caption ? Math.ceil(note.caption.length / Math.floor((w - 28) / 6.6)) : 1;
    return { w, h: Math.round(w * ratio) + 36 + (lines - 1) * 16 + (kind === "clip" ? 26 : 0) };
  }
  // At 13 px a character is about 6.5 units wide; counting 7.2 errs toward a taller box.
  const perLine = Math.floor((MAPS.noteWidth - 28) / 7.2);
  let lines = 0;
  for (const line of (note.text ?? "").split("\n")) {
    // A list item is drawn 16 units in.
    const item = /^\s*([-*+]|\d+\.)\s+/.test(line);
    const words = line
      .replace(/^\s*(#+|[-*+]|\d+\.)\s+/, "")
      .replace(/[*_`[\]]|\(https?:[^)]*\)/g, "");
    lines += words.trim() ? Math.ceil(words.length / (item ? perLine - 3 : perLine)) : 0.4;
  }
  return { w: MAPS.noteWidth, h: Math.round(22 + Math.max(1, lines) * 18.5) };
}

const overlaps = (a: Rect, b: Rect, gap = 0) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** A frame's box around a note placed in it. */
const framed = (r: Rect): Rect => ({
  x: r.x - FRAME_PAD,
  y: r.y - FRAME_TOP,
  w: r.w + 2 * FRAME_PAD,
  h: r.h + FRAME_TOP + FRAME_PAD,
});

/**
 * Where a note of `size` goes: the free spot nearest `target`, at least `MAPS.gap` from every
 * note. In a frame (`grow`, its box), the frame grown around the note must not meet another
 * frame; outside any frame the note keeps clear of every frame (`frames`). Pure.
 */
export function placeNote(
  size: { w: number; h: number },
  target: { x: number; y: number },
  notes: Rect[],
  frames: Rect[],
  grow?: Rect,
  onward = false,
  /** Never above this: under a note stays under it. */
  floor = -Infinity,
): { x: number; y: number } {
  // Frames the frame already meets do not count against it growing, or nothing would fit.
  const apart = grow ? frames.filter((f) => !overlaps(grow, f, 8)) : frames;
  // Put in a frame by name alone, a note goes right of or below its notes first, as one reads.
  const fits = (x: number, y: number) => {
    const r = { x, y, w: size.w, h: size.h };
    if (y < floor || notes.some((n) => overlaps(r, n, MAPS.gap))) return false;
    if (!grow) return !frames.some((f) => overlaps(r, f, MAPS.gap));
    if (onward && (x < grow.x + FRAME_PAD || y < grow.y + FRAME_TOP)) return false;
    const box = union(grow, framed(r));
    return (
      !frames.some((f) => overlaps(framed(r), f, 8)) && !apart.some((f) => overlaps(box, f, 8))
    );
  };
  return ring(size, target, fits) ?? ((onward = false), ring(size, target, fits)) ?? under();
  function under() {
    // Nothing near is free: under everything there always is room.
    const bottom = Math.max(
      ...[...notes, ...frames, ...(grow ? [grow] : [])].map((r) => r.y + r.h),
    );
    return { x: target.x, y: bottom + MAPS.gap * 2 };
  }
}

function ring(
  size: { w: number; h: number },
  target: { x: number; y: number },
  fits: (x: number, y: number) => boolean,
): { x: number; y: number } | undefined {
  const step = 24;
  for (let ring = 0; ring <= 120; ring++) {
    let best: { x: number; y: number; d: number } | undefined;
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const x = target.x + i * step;
        const y = target.y + j * step;
        // Below or to the right of the target reads as "next to it", so those come first.
        const d = Math.hypot(i, j) + (j < 0 ? 0.5 : 0) + (i < 0 ? 0.25 : 0);
        if ((!best || d < best.d) && fits(x, y)) best = { x, y, d };
      }
    }
    if (best) return { x: best.x, y: best.y };
  }
  return undefined;
}

type Emit = (
  type: EventType,
  at: string,
  extra?: { project?: string; lane?: string; data?: unknown },
) => void;

export function createMaps(deps: {
  sql: Sql;
  emit: Emit;
  getBlob: (sha256: string) => BlobRecord | null;
}) {
  const { sql, emit } = deps;

  const readsAll = (actor: Actor) =>
    actor.scopes.some((s) => s === "answer" || s === "review" || s === "watch");
  const inPattern = (actor: Actor, project: string) =>
    actor.project === undefined || matchesPattern(actor.project, project);
  const mayRead = (actor: Actor, project: string) =>
    readsAll(actor) || (actor.scopes.includes("ask") && inPattern(actor, project));
  const mayEdit = (actor: Actor, project: string) =>
    actor.scopes.includes("answer") || (actor.scopes.includes("ask") && inPattern(actor, project));

  function noSuchMap(project: string, name: string) {
    return new ShowbyError("not_found", `There is no map ${project}/${name}.`, {
      hint: `A map exists from its first edit. List the project's maps with: showby map list --project ${project}`,
    });
  }

  /** A deleted map is refused by name, so its name stays its own until it is brought back. */
  function deleted(map: MapRow) {
    const who = map.deleted_by === PERSON_BY ? "the person" : map.deleted_by;
    const at = `${map.deleted_at!.slice(0, 16).replace("T", " ")} UTC`;
    return new ShowbyError(
      "conflict",
      `The map ${map.project}/${map.name} was deleted by ${who} at ${at}. Nothing on it was lost.`,
      {
        hint: `Bring it back with: showby map undelete ${map.project}/${map.name} (on the Maps page: o, under Deleted).`,
      },
    );
  }

  function mapRow(project: string, name: string): MapRow | undefined {
    return sql.all<MapRow>("SELECT * FROM maps WHERE project = ? AND name = ?", project, name)[0];
  }

  /** The map by its name, or by a name it had, while no other map has taken that name. */
  function resolve(project: string, name: string): MapRow | undefined {
    return (
      mapRow(project, name) ??
      sql.all<MapRow>(
        `SELECT m.* FROM map_changes c JOIN maps m ON m.id = c.map_id
         WHERE c.what = 'rename' AND m.project = ? AND c.before = ? ORDER BY c.rev DESC LIMIT 1`,
        project,
        JSON.stringify(name),
      )[0]
    );
  }

  function loadItems(mapId: number): Map<number, Item> {
    const rows = sql.all<ItemRow>("SELECT * FROM map_items WHERE map_id = ? ORDER BY id", mapId);
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          kind: r.kind,
          removed: r.removed === 1,
          data: JSON.parse(r.data) as Data,
          added: { by: r.added_by, at: r.added_at, rev: r.added_rev },
          changed: { by: r.changed_by, at: r.changed_at, rev: r.changed_rev },
        },
      ]),
    );
  }

  const noteRect = (d: NoteData): Rect => ({ x: d.x, y: d.y, w: d.w, h: d.h });

  /** Each live frame's box: around its live notes, or its own place when it has none. */
  function frameBoxes(items: Map<number, Item>): Map<number, Rect> {
    const boxes = new Map<number, Rect>();
    const members = new Map<number, Rect>();
    for (const item of items.values()) {
      if (item.kind !== "note" || item.removed) continue;
      const d = item.data as NoteData;
      if (d.frame === undefined) continue;
      const r = framed(noteRect(d));
      const had = members.get(d.frame);
      members.set(d.frame, had ? union(had, r) : r);
    }
    for (const item of items.values()) {
      if (item.kind !== "frame" || item.removed) continue;
      const d = item.data as FrameData;
      boxes.set(item.id, members.get(item.id) ?? { x: d.x, y: d.y, ...EMPTY_FRAME });
    }
    return boxes;
  }

  /** The note's frame, when that frame is live. */
  function liveFrame(items: Map<number, Item>, d: NoteData): number | undefined {
    const frame = d.frame === undefined ? undefined : items.get(d.frame);
    return frame && !frame.removed ? frame.id : undefined;
  }

  /**
   * A frame's colour: the one stored, or, for a frame made before colours, the one its place
   * among the map's frames gives. Frames are never deleted, so that place never changes.
   */
  function colorOf(items: Map<number, Item>, frame: Item): FrameColor {
    const stored = (frame.data as FrameData).color;
    if (stored) return stored;
    const rank = [...items.values()].filter((i) => i.kind === "frame" && i.id < frame.id).length;
    return FRAME_COLORS[rank % FRAME_COLORS.length]!;
  }

  /** A new frame's colour: the next after the last frame's, passing over those live frames use while any is free. */
  function nextColor(items: Map<number, Item>): FrameColor {
    const frames = [...items.values()].filter((i) => i.kind === "frame");
    const last = frames.at(-1);
    const used = new Set(frames.filter((f) => !f.removed).map((f) => colorOf(items, f)));
    const start = last ? FRAME_COLORS.indexOf(colorOf(items, last)) + 1 : 0;
    const order = FRAME_COLORS.map((_, i) => FRAME_COLORS[(start + i) % FRAME_COLORS.length]!);
    return order.find((c) => !used.has(c)) ?? order[0]!;
  }

  function changesOf(map: MapRow, items: Map<number, Item>): MapChange[] {
    const rows = sql.all<ChangeRow>(
      "SELECT rev, item, at, by, what, before FROM map_changes WHERE map_id = ? AND rev > ? ORDER BY rev",
      map.id,
      map.seen,
    );
    const byItem = new Map<number, ChangeRow[]>();
    for (const row of rows) byItem.set(row.item, [...(byItem.get(row.item) ?? []), row]);
    const out: MapChange[] = [];
    for (const [id, all] of byItem) {
      const item = items.get(id);
      const agent = all.filter((r) => r.by !== PERSON_BY && r.what !== "shift");
      const last = agent.at(-1);
      if (!item || item.kind === "link" || !last) continue;
      const added = agent.some((r) => r.what === "add" || r.what === "restore");
      let what: MapChange["what"] | undefined;
      let from: MapChange["from"];
      if (item.removed) what = !added && last.what === "remove" ? "removed" : undefined;
      else if (added) what = "new";
      else if (agent.some((r) => r.what === "edit")) what = "edited";
      else if (agent.some((r) => r.what === "move") && item.kind === "note") {
        const before = JSON.parse(
          all.find((r) => r.what === "move")!.before ?? "{}",
        ) as Partial<NoteData>;
        const now = item.data as NoteData;
        const moved = before.x !== now.x || before.y !== now.y || before.frame !== now.frame;
        if (moved && before.x !== undefined && before.y !== undefined) {
          what = "moved";
          from = present({ x: before.x, y: before.y, frame: before.frame });
        }
      }
      if (what)
        out.push(present({ item: id, what, by: last.by, at: last.at, rev: last.rev, from }));
    }
    return out.sort((a, b) => a.rev - b.rev);
  }

  function stamps(item: Item) {
    return {
      added: item.added,
      changed: item.changed,
      ...(item.removed ? { removed: true as const } : {}),
    };
  }

  function view(map: MapRow, items = loadItems(map.id)): MapView {
    const boxes = frameBoxes(items);
    const notes: MapNote[] = [];
    const frames: MapFrame[] = [];
    const links: MapLink[] = [];
    for (const item of items.values()) {
      if (item.kind === "note") {
        const d = item.data as NoteData;
        notes.push({
          id: item.id,
          kind: "note",
          ...stamps(item),
          ...d,
          frame: liveFrame(items, d),
        });
        if (notes.at(-1)!.frame === undefined) delete notes.at(-1)!.frame;
      } else if (item.kind === "frame") {
        const d = item.data as FrameData;
        const box = boxes.get(item.id) ?? { x: d.x, y: d.y, ...EMPTY_FRAME };
        frames.push({
          id: item.id,
          kind: "frame",
          ...stamps(item),
          title: d.title,
          color: colorOf(items, item),
          ...box,
        });
      } else links.push({ id: item.id, kind: "link", ...stamps(item), ...(item.data as LinkData) });
    }
    return {
      id: map.id,
      project: map.project,
      name: map.name,
      rev: map.rev,
      seen: map.seen,
      ...(map.seen_at ? { seenAt: map.seen_at } : {}),
      notes,
      frames,
      links,
      changes: changesOf(map, items),
    };
  }

  function unseen(map: MapRow): number {
    if (map.rev <= map.seen) return 0;
    const agent = sql.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM map_changes WHERE map_id = ? AND rev > ? AND by <> ?",
      map.id,
      map.seen,
      PERSON_BY,
    )[0]!.n;
    return agent === 0 ? 0 : changesOf(map, loadItems(map.id)).length;
  }

  function summary(map: MapRow): MapSummary {
    const counts = sql.all<{ kind: Kind; n: number }>(
      "SELECT kind, COUNT(*) AS n FROM map_items WHERE map_id = ? AND removed = 0 GROUP BY kind",
      map.id,
    );
    const n = (kind: Kind) => counts.find((c) => c.kind === kind)?.n ?? 0;
    return {
      id: map.id,
      project: map.project,
      name: map.name,
      notes: n("note"),
      frames: n("frame"),
      links: n("link"),
      rev: map.rev,
      unseen: unseen(map),
      changedAt: map.changed_at,
      changedBy: map.changed_by,
      ...(map.deleted_at ? { deleted: { by: map.deleted_by!, at: map.deleted_at } } : {}),
    };
  }

  function readable(actor: Actor, project: string, name: string): MapRow {
    const map = resolve(project, name);
    if (!map || !mayRead(actor, project)) throw noSuchMap(project, name);
    if (map.deleted_at) throw deleted(map);
    return map;
  }

  /** Who the edit is by: the agent whose lane it names, or else the person. */
  function editor(actor: Actor, project: string, lane: string | undefined): string {
    if (lane !== undefined) {
      if (
        !actor.scopes.includes("answer") &&
        actor.lane !== undefined &&
        !matchesPattern(actor.lane, lane)
      ) {
        throw new ShowbyError(
          "forbidden",
          `This token may only use lanes matching "${actor.lane}", and "${lane}" does not match.`,
          {
            hint: "Edit with a lane that matches the token's pattern (--lane), or use a token made for this one.",
          },
        );
      }
      return `${project}/${lane}`;
    }
    if (actor.scopes.includes("answer")) return PERSON_BY;
    throw new ShowbyError(
      "invalid",
      "An agent's edit names its lane, so the map says who made it.",
      {
        hint: 'Send "lane" with the edit; showby map does this for you.',
      },
    );
  }

  function editMap(
    actor: Actor,
    input: { project: string; map: string; rev?: number; lane?: string; edits: MapEdit[] },
    now: string,
  ): Output<"editMap"> {
    const { project } = input;
    if (!mayEdit(actor, project)) throw noSuchMap(project, input.map);
    const by = editor(actor, project, input.lane);
    let map = resolve(project, input.map);
    if (map?.deleted_at) throw deleted(map);
    if (!map) {
      const count = sql.all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM maps WHERE project = ?",
        project,
      )[0]!.n;
      if (count >= MAPS.perProject) {
        throw new ShowbyError(
          "invalid",
          `${project} already has ${MAPS.perProject} maps, deleted ones included, the most a project may have.`,
          {
            hint: `Add to one of them instead; list them with: showby map list --project ${project}`,
          },
        );
      }
      map = sql.all<MapRow>(
        "INSERT INTO maps (project, name, created_at, changed_at, changed_by) VALUES (?, ?, ?, ?, ?) RETURNING *",
        project,
        input.map,
        now,
        now,
        by,
      )[0]!;
    }
    const m = map;
    const place = `${project}/${m.name}`;
    const items = loadItems(m.id);
    const refs = new Map<string, number>();
    const dirty = new Set<Item>();
    let next = m.next_item;
    let rev = m.rev;

    const show = (ref: MapRef) => (typeof ref === "number" ? `#${ref}` : `"${ref}"`);
    function find(ref: MapRef, kinds: Kind[]): Item {
      let id: number | undefined;
      if (typeof ref === "number") id = ref;
      else id = refs.get(ref) ?? (/^#?\d+$/.test(ref) ? Number(ref.replace("#", "")) : undefined);
      let item = id === undefined ? undefined : items.get(id);
      if (!item && typeof ref === "string" && kinds.includes("frame")) {
        const title = ref.toLowerCase();
        const named = [...items.values()].filter(
          (i) =>
            i.kind === "frame" && !i.removed && (i.data as FrameData).title.toLowerCase() === title,
        );
        if (named.length > 1) {
          throw new ShowbyError(
            "invalid",
            `${named.length} frames on ${place} are called "${ref}".`,
            {
              hint: `Name the frame by its id instead: ${named.map((i) => `#${i.id}`).join(" or ")}.`,
            },
          );
        }
        item = named[0];
      }
      if (!item) {
        const title = typeof ref === "string" && !/^#?\d+$/.test(ref) && kinds.includes("frame");
        throw new ShowbyError("not_found", `There is no ${show(ref)} on ${place}.`, {
          hint: title
            ? `Make the frame first: showby map frame ${place} "${ref}", or read the map to see its frames: showby map show ${place}`
            : `Read the map again to see what is there: showby map show ${place}`,
        });
      }
      if (!kinds.includes(item.kind)) {
        throw new ShowbyError(
          "invalid",
          `#${item.id} is a ${item.kind}, not a ${kinds.join(" or ")}.`,
          {
            hint: `Read the map again to see what is there: showby map show ${place}`,
          },
        );
      }
      return item;
    }
    const live = (ref: MapRef, kinds: Kind[]) => {
      const item = find(ref, kinds);
      if (item.removed) {
        throw new ShowbyError("invalid", `#${item.id} was removed.`, {
          hint: `Bring it back first with: showby map restore ${place} ${item.id}`,
        });
      }
      return item;
    };
    /** Something changed since the editor read the map, by someone else, is not theirs to overwrite. */
    function unchanged(item: Item) {
      if (input.rev === undefined || item.changed.rev <= input.rev || item.changed.by === by)
        return;
      const who = item.changed.by === PERSON_BY ? "the person" : item.changed.by;
      throw new ShowbyError(
        "conflict",
        `#${item.id} was changed by ${who} after you read the map, so this edit was not made.`,
        {
          hint: `Read the map again (showby map show ${place}) and make your edit to what is there now.`,
        },
      );
    }
    function record(item: Item, what: What, before?: unknown, after?: unknown) {
      rev = sql.all<{ rev: number }>(
        "INSERT INTO map_changes (map_id, item, at, by, what, before, after) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING rev",
        m.id,
        item.id,
        now,
        by,
        what,
        before === undefined ? null : JSON.stringify(before),
        after === undefined ? null : JSON.stringify(after),
      )[0]!.rev;
      item.changed = { by, at: now, rev };
      if (what === "add") item.added = item.changed;
      dirty.add(item);
    }
    function add(kind: Kind, data: Data, ref?: string): Item {
      if (ref !== undefined && refs.has(ref)) {
        throw new ShowbyError("invalid", `Two edits give the name "${ref}".`, {
          hint: "Give each new item its own ref.",
        });
      }
      const stamp = { by, at: now, rev: 0 };
      const item: Item = { id: next++, kind, removed: false, data, added: stamp, changed: stamp };
      items.set(item.id, item);
      if (ref !== undefined) refs.set(ref, item.id);
      record(item, "add", undefined, data);
      return item;
    }
    function file(input: MapFileInput): MapFile {
      const blob = deps.getBlob(input.blob);
      if (!blob) {
        throw new ShowbyError("missing_blob", `The bytes of "${input.name}" were never uploaded.`, {
          hint: "Upload the file first (PUT /api/blobs/<sha256>); showby map add --file does this for you.",
        });
      }
      const mime = blob.mime ?? "";
      const kind = mime.startsWith("image/")
        ? "picture"
        : mime.startsWith("video/")
          ? "clip"
          : undefined;
      if (!kind) {
        throw new ShowbyError(
          "invalid",
          `"${input.name}" is not a picture or a clip, which is all a map shows.`,
          {
            hint: "Show other files in an ask (showby ask), or put their words in a note.",
          },
        );
      }
      if (input.poster !== undefined) {
        const poster = deps.getBlob(input.poster);
        if (
          kind !== "clip" ||
          !poster ||
          !POSTER_TYPES.some((t) => t === poster.mime) ||
          poster.size > POSTER_MAX_BYTES
        ) {
          throw new ShowbyError(
            "invalid",
            `The poster of "${input.name}" must be an uploaded PNG, JPEG or WebP of at most ${POSTER_MAX_BYTES / 1024} KB, and only a clip has one.`,
            { hint: "Leave the poster out; the page shows the clip without a thumbnail." },
          );
        }
      }
      return present({
        name: input.name,
        blob: blob.sha256,
        mime,
        kind,
        size: blob.size,
        duration: blob.duration,
        poster: input.poster,
        width: input.width,
        height: input.height,
      }) as MapFile;
    }
    /** The free spot for a note: in `frame` (its box grows), or outside every frame. */
    function spot(
      size: { w: number; h: number },
      target: { x: number; y: number },
      frame: number | undefined,
      self?: number,
      onward = false,
      floor?: number,
    ) {
      const boxes = frameBoxes(items);
      const notes = [...items.values()]
        .filter((i) => i.kind === "note" && !i.removed && i.id !== self)
        .map((i) => noteRect(i.data as NoteData));
      const others = [...boxes].filter(([id]) => id !== frame).map(([, box]) => box);
      // Leaving this note out of its frame's box, so the frame does not hold it in place.
      const grow = frame === undefined ? undefined : frameBoxesWithout(self).get(frame);
      return placeNote(size, target, notes, others, grow, onward, floor);
    }
    function frameBoxesWithout(self?: number) {
      if (self === undefined) return frameBoxes(items);
      const copy = new Map(items);
      copy.delete(self);
      return frameBoxes(copy);
    }
    /** Under a note means below its bottom edge, wherever there is room. */
    function floorOf(
      near: { item: Item; below: boolean } | undefined,
      frame?: number,
      self?: number,
    ) {
      return near?.below ? aim(near, frame, self).y : undefined;
    }
    /** The note an edit is to go next to: right of `near`, or under `below`. */
    function beside(edit: { near?: MapRef; below?: MapRef }) {
      if (edit.near !== undefined && edit.below !== undefined) {
        throw new ShowbyError("invalid", "Give near or below, not both.");
      }
      const ref = edit.near ?? edit.below;
      return ref === undefined ? undefined : { item: live(ref, ["note"]), below: !!edit.below };
    }
    /** Where to aim: right of or under `near`, inside the frame's top left, or under everything. */
    function aim(
      near: { item: Item; below: boolean } | undefined,
      frame: number | undefined,
      self?: number,
    ): { x: number; y: number } {
      if (near) {
        const d = near.item.data as NoteData;
        return near.below
          ? { x: d.x, y: d.y + d.h + MAPS.gap }
          : { x: d.x + d.w + MAPS.gap, y: d.y };
      }
      if (frame !== undefined) {
        const box = frameBoxesWithout(self).get(frame)!;
        return { x: box.x + FRAME_PAD, y: box.y + FRAME_TOP };
      }
      const rects = [...items.values()]
        .filter((i) => i.kind === "note" && !i.removed && i.id !== self)
        .map((i) => noteRect(i.data as NoteData));
      const all = [...rects, ...frameBoxes(items).values()];
      if (all.length === 0) return { x: 0, y: 0 };
      return {
        x: Math.min(...all.map((r) => r.x)),
        y: Math.max(...all.map((r) => r.y + r.h)) + MAPS.gap * 2,
      };
    }
    function color(name: string): FrameColor {
      const known = FRAME_COLORS.find((c) => c === name.trim().toLowerCase());
      if (known) return known;
      throw new ShowbyError("invalid", `"${name}" is not a frame colour.`, {
        hint: `Use one of: ${FRAME_COLORS.join(", ")}.`,
      });
    }
    function mediaOnly() {
      return new ShowbyError("invalid", "Only a picture or clip has a caption or a width.", {
        hint: "Change a note's words with text; a note of words is always 196 wide.",
      });
    }
    function bothOrNeither(edit: { x?: number; y?: number }) {
      if ((edit.x === undefined) !== (edit.y === undefined)) {
        throw new ShowbyError("invalid", "A place needs both x and y.", {
          hint: "Give both, or neither and let Showby place it.",
        });
      }
      return edit.x !== undefined;
    }
    function link(from: Item, to: Item, ref?: string): Item {
      if (from.id === to.id)
        throw new ShowbyError("invalid", `A note cannot be linked to itself (#${from.id}).`);
      const existing = [...items.values()].find((i) => {
        const d = i.data as LinkData;
        return (
          i.kind === "link" &&
          !i.removed &&
          ((d.from === from.id && d.to === to.id) || (d.from === to.id && d.to === from.id))
        );
      });
      if (existing) {
        if (ref !== undefined) refs.set(ref, existing.id);
        // Linked the other way: the arrow turns around.
        const d = existing.data as LinkData;
        if (d.from !== from.id) {
          unchanged(existing);
          record(existing, "edit", { ...d }, { from: from.id, to: to.id });
          Object.assign(d, { from: from.id, to: to.id });
        }
        return existing;
      }
      return add("link", { from: from.id, to: to.id }, ref);
    }

    function apply(edit: MapEdit): number {
      switch (edit.op) {
        case "add": {
          if ((edit.text === undefined) === (edit.file === undefined)) {
            throw new ShowbyError(
              "invalid",
              "A note is words (text) or a picture or clip (file), and only one of them.",
            );
          }
          const frame = edit.frame === undefined ? undefined : live(edit.frame, ["frame"]).id;
          const linked = (edit.link ?? []).map((ref) => live(ref, ["note"]));
          // Beside the first linked note in the frame named, or in any when none is named.
          const first = linked.find(
            (l) => frame === undefined || liveFrame(items, l.data as NoteData) === frame,
          );
          const near = beside(edit) ?? (first && { item: first, below: false });
          const f = edit.file === undefined ? undefined : file(edit.file);
          if (!f && (edit.caption !== undefined || edit.w !== undefined)) throw mediaOnly();
          const caption = edit.caption || undefined;
          const size = noteSize({ text: edit.text, file: f, caption, w: edit.w });
          const where = frame ?? (near ? liveFrame(items, near.item.data as NoteData) : undefined);
          const at = bothOrNeither(edit)
            ? { x: edit.x!, y: edit.y! }
            : spot(size, aim(near, where), where, undefined, !near, floorOf(near, where));
          const data: NoteData = present({
            ...at,
            ...size,
            text: edit.text,
            file: f,
            caption,
            frame: where,
          });
          const note = add("note", data, edit.ref);
          for (const other of linked) link(note, other);
          return note.id;
        }
        case "edit": {
          const item = live(edit.id, ["note", "frame"]);
          unchanged(item);
          if (item.kind === "frame") {
            const none = edit.title === undefined && edit.color === undefined;
            if (none || edit.text !== undefined || edit.file !== undefined) {
              throw new ShowbyError(
                "invalid",
                `#${item.id} is a frame: change its title (title) or colour (color).`,
              );
            }
            const d = item.data as FrameData;
            const was = { title: d.title, color: colorOf(items, item) };
            const now = {
              title: edit.title ?? d.title,
              color: edit.color === undefined ? was.color : color(edit.color),
            };
            if (now.title !== was.title || now.color !== was.color) {
              record(item, "edit", was, now);
              Object.assign(d, now);
            }
            return item.id;
          }
          if (edit.color !== undefined)
            throw new ShowbyError("invalid", `#${item.id} is a note: only a frame has a colour.`);
          const d = item.data as NoteData;
          if (d.file) {
            if (edit.text !== undefined) {
              throw new ShowbyError(
                "invalid",
                `#${item.id} is a ${d.file.kind}: give it a caption, another file, a width or a new file name (title).`,
                {
                  hint: "Put more words beside it in a note of their own, linked to it.",
                },
              );
            }
            const f = edit.file ? file(edit.file) : { ...d.file, name: edit.title ?? d.file.name };
            const caption = edit.caption === undefined ? d.caption : edit.caption || undefined;
            // A width someone chose stays with a new file and a new caption.
            const chosen = d.w === noteSize({ file: d.file }).w ? undefined : d.w;
            const size = noteSize({ file: f, caption, w: edit.w ?? chosen });
            const was = { file: d.file, caption: d.caption, w: d.w, h: d.h, x: d.x, y: d.y };
            const after = { file: f, caption, ...size, x: d.x, y: d.y };
            // An agent's picture that grew onto another moves to the nearest free spot; the
            // person's stays where they put it, as their drags do.
            if (by !== PERSON_BY && (size.w !== d.w || size.h !== d.h))
              Object.assign(after, spot(size, d, liveFrame(items, d), item.id));
            if (JSON.stringify(present(after)) !== JSON.stringify(present(was))) {
              record(item, "edit", present(was), present(after));
              Object.assign(d, after);
              if (caption === undefined) delete d.caption;
            }
            return item.id;
          }
          if (edit.caption !== undefined || edit.w !== undefined) throw mediaOnly();
          if (edit.text === undefined || edit.file !== undefined || edit.title !== undefined) {
            throw new ShowbyError("invalid", `#${item.id} is a note of words: change them (text).`);
          }
          if (d.text !== edit.text) {
            record(item, "edit", { text: d.text }, { text: edit.text });
            Object.assign(d, { text: edit.text, h: noteSize({ text: edit.text }).h });
          }
          return item.id;
        }
        case "move": {
          const item = live(edit.id, ["note", "frame"]);
          unchanged(item);
          const placed = bothOrNeither(edit);
          const near = beside(edit);
          if (!placed && !near && edit.frame === undefined) {
            throw new ShowbyError(
              "invalid",
              `Say where #${item.id} goes: a place (x and y), next to a note (near or below) or a frame.`,
            );
          }
          if (item.kind === "frame") {
            if (!placed || near || edit.frame !== undefined) {
              throw new ShowbyError(
                "invalid",
                `#${item.id} is a frame: move it to a place (x and y), and its notes go with it.`,
              );
            }
            const box = frameBoxes(items).get(item.id)!;
            const dx = edit.x! - box.x;
            const dy = edit.y! - box.y;
            if (dx === 0 && dy === 0) return item.id;
            const d = item.data as FrameData;
            record(item, "move", { x: box.x, y: box.y }, { x: edit.x, y: edit.y });
            Object.assign(d, { x: d.x + dx, y: d.y + dy });
            for (const note of items.values()) {
              const n = note.data as NoteData;
              if (note.kind !== "note" || note.removed || n.frame !== item.id) continue;
              record(note, "shift", { x: n.x, y: n.y }, { x: n.x + dx, y: n.y + dy });
              Object.assign(n, { x: n.x + dx, y: n.y + dy });
            }
            return item.id;
          }
          const d = item.data as NoteData;
          if (near?.item.id === item.id)
            throw new ShowbyError("invalid", `#${item.id} cannot go next to itself.`);
          let frame = liveFrame(items, d);
          if (edit.frame !== undefined)
            frame = edit.frame === null ? undefined : live(edit.frame, ["frame"]).id;
          else if (near) frame = liveFrame(items, near.item.data as NoteData);
          const at = placed
            ? { x: edit.x!, y: edit.y! }
            : spot(
                d,
                near || frame !== undefined ? aim(near, frame, item.id) : d,
                frame,
                item.id,
                !near,
                floorOf(near, frame, item.id),
              );
          const before = present({ x: d.x, y: d.y, frame: liveFrame(items, d) });
          if (before.x === at.x && before.y === at.y && before.frame === frame) return item.id;
          record(item, "move", before, present({ ...at, frame }));
          Object.assign(d, at);
          if (frame === undefined) delete d.frame;
          else d.frame = frame;
          return item.id;
        }
        case "link":
          return link(live(edit.from, ["note"]), live(edit.to, ["note"]), edit.ref).id;
        case "unlink": {
          let item: Item | undefined;
          if (edit.id !== undefined) item = live(edit.id, ["link"]);
          else if (edit.from !== undefined && edit.to !== undefined) {
            const a = find(edit.from, ["note"]).id;
            const b = find(edit.to, ["note"]).id;
            item = [...items.values()].find((i) => {
              const d = i.data as LinkData;
              return (
                i.kind === "link" &&
                !i.removed &&
                ((d.from === a && d.to === b) || (d.from === b && d.to === a))
              );
            });
            if (!item)
              throw new ShowbyError("not_found", `#${a} and #${b} are not linked on ${place}.`);
          } else
            throw new ShowbyError(
              "invalid",
              "Unlink names a link (id), or the two notes it joins (from and to).",
            );
          unchanged(item);
          record(item, "remove");
          item.removed = true;
          return item.id;
        }
        case "frame": {
          const notes = (edit.notes ?? []).map((ref) => live(ref, ["note"]));
          let at: { x: number; y: number };
          if (bothOrNeither(edit)) at = { x: edit.x!, y: edit.y! };
          else if (notes.length > 0) {
            const box = notes.map((n) => framed(noteRect(n.data as NoteData))).reduce(union);
            at = { x: box.x, y: box.y };
          } else {
            const boxes = [...frameBoxes(items).values()];
            const rects = [...items.values()]
              .filter((i) => i.kind === "note" && !i.removed)
              .map((i) => noteRect(i.data as NoteData));
            const all = [...rects, ...boxes];
            // Right of everything, at the top: a new frame has room to grow down.
            const target =
              all.length === 0
                ? { x: 0, y: 0 }
                : {
                    x: Math.max(...all.map((r) => r.x + r.w)) + MAPS.gap * 2,
                    y: Math.min(...all.map((r) => r.y)),
                  };
            at = placeNote(EMPTY_FRAME, target, all, []);
          }
          const hue = edit.color === undefined ? nextColor(items) : color(edit.color);
          const frame = add("frame", { title: edit.title, ...at, color: hue }, edit.ref);
          for (const note of notes) {
            unchanged(note);
            const d = note.data as NoteData;
            record(note, "move", present({ x: d.x, y: d.y, frame: liveFrame(items, d) }), {
              x: d.x,
              y: d.y,
              frame: frame.id,
            });
            d.frame = frame.id;
          }
          return frame.id;
        }
        case "remove":
        case "restore": {
          const item = find(edit.id, ["note", "frame", "link"]);
          const removing = edit.op === "remove";
          if (item.removed === removing) return item.id;
          unchanged(item);
          record(item, edit.op);
          item.removed = removing;
          return item.id;
        }
      }
    }

    const ids = input.edits.map(apply);
    if (items.size > MAPS.itemsMax) {
      throw new ShowbyError(
        "invalid",
        `${place} would hold ${items.size} notes, frames and links; a map holds at most ${MAPS.itemsMax}, removed ones included.`,
        {
          hint: "Start another map for the rest.",
        },
      );
    }
    for (const item of dirty) {
      sql.run(
        `INSERT INTO map_items (map_id, id, kind, removed, data, added_by, added_at, added_rev, changed_by, changed_at, changed_rev)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (map_id, id) DO UPDATE SET removed = excluded.removed, data = excluded.data,
           changed_by = excluded.changed_by, changed_at = excluded.changed_at, changed_rev = excluded.changed_rev`,
        m.id,
        item.id,
        item.kind,
        item.removed ? 1 : 0,
        JSON.stringify(item.data),
        item.added.by,
        item.added.at,
        item.added.rev,
        item.changed.by,
        item.changed.at,
        item.changed.rev,
      );
    }
    if (dirty.size > 0) {
      sql.run(
        "UPDATE maps SET next_item = ?, rev = ?, changed_at = ?, changed_by = ? WHERE id = ?",
        next,
        rev,
        now,
        by,
        m.id,
      );
      Object.assign(m, { next_item: next, rev, changed_at: now, changed_by: by });
      emit("map.changed", now, { project, lane: input.lane, data: { map: m.name, rev, by } });
    }
    return { map: view(m, items), ids };
  }

  type Place = { project: string; map: string; lane?: string };
  /** Deleting changes nothing on the map, so bringing it back gives it back whole. */
  function setDeleted(actor: Actor, input: Place, now: string, deleting: boolean): MapSummary {
    const { project } = input;
    const map = resolve(project, input.map);
    if (!map || !mayEdit(actor, project)) throw noSuchMap(project, input.map);
    const by = editor(actor, project, input.lane);
    if (!!map.deleted_at !== deleting) {
      Object.assign(map, { deleted_at: deleting ? now : null, deleted_by: deleting ? by : null });
      sql.run(
        "UPDATE maps SET deleted_at = ?, deleted_by = ? WHERE id = ?",
        map.deleted_at,
        map.deleted_by,
        map.id,
      );
      emit("map.changed", now, {
        project,
        lane: input.lane,
        data: { map: map.name, rev: map.rev, by, deleted: deleting },
      });
    }
    return summary(map);
  }

  /** A new name, kept in the map's history, so the old one still finds the map. */
  function renameMap(actor: Actor, input: Place & { to: string }, now: string): MapSummary {
    const { project, to } = input;
    const map = resolve(project, input.map);
    if (!map || !mayEdit(actor, project)) throw noSuchMap(project, input.map);
    const by = editor(actor, project, input.lane);
    if (map.deleted_at) throw deleted(map);
    if (to === map.name) return summary(map);
    const taken = mapRow(project, to);
    if (taken?.deleted_at) {
      throw new ShowbyError(
        "conflict",
        `${project}/${to} is the name of a deleted map, so ${project}/${map.name} was not renamed.`,
        {
          hint: `Choose another name, or bring that map back with: showby map undelete ${project}/${to}`,
        },
      );
    }
    if (taken) {
      throw new ShowbyError(
        "conflict",
        `${project} already has a map called ${to}, so ${project}/${map.name} was not renamed.`,
        { hint: `Choose another name; read that map with: showby map show ${project}/${to}` },
      );
    }
    const rev = sql.all<{ rev: number }>(
      "INSERT INTO map_changes (map_id, item, at, by, what, before, after) VALUES (?, 0, ?, ?, 'rename', ?, ?) RETURNING rev",
      map.id,
      now,
      by,
      JSON.stringify(map.name),
      JSON.stringify(to),
    )[0]!.rev;
    sql.run(
      "UPDATE maps SET name = ?, rev = ?, changed_at = ?, changed_by = ? WHERE id = ?",
      to,
      rev,
      now,
      by,
      map.id,
    );
    emit("map.changed", now, {
      project,
      lane: input.lane,
      data: { map: to, from: map.name, rev, by },
    });
    return summary({ ...map, name: to, rev, changed_at: now, changed_by: by });
  }

  const handlers = {
    listMaps(actor: Actor, input: { project?: string; deleted?: boolean } | undefined) {
      const rows = sql.all<MapRow>(
        `SELECT * FROM maps WHERE deleted_at IS ${input?.deleted ? "NOT " : ""}NULL AND (? IS NULL OR project = ?)
         ORDER BY ${input?.deleted ? "deleted_at" : "changed_at"} DESC`,
        input?.project ?? null,
        input?.project ?? null,
      );
      return { maps: rows.filter((row) => mayRead(actor, row.project)).map(summary) };
    },
    getMap(actor: Actor, input: { project: string; map: string }) {
      return view(readable(actor, input.project, input.map));
    },
    editMap,
    deleteMap: (actor: Actor, input: Place, now: string) => setDeleted(actor, input, now, true),
    undeleteMap: (actor: Actor, input: Place, now: string) => setDeleted(actor, input, now, false),
    renameMap,
    seeMap(actor: Actor, input: { project: string; map: string; through?: number }, now: string) {
      const map = readable(actor, input.project, input.map);
      const seen = Math.max(map.seen, Math.min(input.through ?? map.rev, map.rev));
      if (seen !== map.seen) {
        sql.run("UPDATE maps SET seen = ?, seen_at = ? WHERE id = ?", seen, now, map.id);
        emit("map.seen", now, { project: map.project, data: { map: map.name, seen } });
      }
      return { seen };
    },
  };

  return {
    handlers,
    /** A map note's picture or clip, or its poster, for a caller who may read the map. */
    mapFile(actor: Actor, mapId: number, itemId: number, poster: boolean) {
      const map = sql.all<MapRow>("SELECT * FROM maps WHERE id = ?", mapId)[0];
      if (!map || map.deleted_at || !mayRead(actor, map.project)) return null;
      const row = sql.all<ItemRow>(
        "SELECT * FROM map_items WHERE map_id = ? AND id = ? AND kind = 'note'",
        mapId,
        itemId,
      )[0];
      const f = row && (JSON.parse(row.data) as NoteData).file;
      const sha = poster ? f?.poster : f?.blob;
      const blob = sha === undefined ? null : deps.getBlob(sha);
      if (!f || !blob) return null;
      return {
        blob: blob.sha256,
        mime: poster ? (blob.mime ?? "image/png") : f.mime,
        name: f.name,
        size: blob.size,
      };
    },
  };
}
