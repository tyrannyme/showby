// What the map page draws, worked out apart from React so the tests can hold it.
import {
  MAPS,
  mediaWidth,
  type MapChange,
  type MapFile,
  type MapFileInput,
  type MapFrame,
  type MapNote,
  type MapView,
} from "@showby/protocol";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the map sits in its room: `x`, `y` in screen pixels, `scale` screen pixels per unit. */
export interface Place {
  x: number;
  y: number;
  scale: number;
}

/** A search's find, in the foreground's grey: the accent stays for the selection. */
export const FOUND = "outline-2 outline-offset-4 outline-dashed outline-foreground/50";

export const PAD = MAPS.framePad;
export const TOP = MAPS.frameTop;

export const SCALES = [0.25, 0.33, 0.5, 0.67, 0.85, 1, 1.25, 1.5, 2];
const MIN = SCALES[0]!;
const MAX = SCALES.at(-1)!;

export const clampScale = (scale: number) => Math.min(MAX, Math.max(MIN, scale));

/** The box around every box given, or none. */
export function around(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  const bottom = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * Where each item is drawn: a note where a drag has it and as tall as the page measured it (words
 * wrap as the page draws them, which the core can only estimate); a frame around its notes.
 */
export function mapLayout(
  map: MapView,
  moving: Map<number, { x: number; y: number }>,
  heights: Map<number, number>,
) {
  const notes = map.notes.filter((n) => !n.removed);
  const frames = map.frames.filter((f) => !f.removed);
  const byId = new Map<number, MapNote | MapFrame>([
    ...map.notes.map((n) => [n.id, n] as const),
    ...map.frames.map((f) => [f.id, f] as const),
  ]);
  const noteBox = (n: MapNote): Box => ({
    x: moving.get(n.id)?.x ?? n.x,
    y: moving.get(n.id)?.y ?? n.y,
    w: n.w,
    h: heights.get(n.id) ?? n.h,
  });
  const frameBox = (f: MapFrame): Box => {
    const at = moving.get(f.id);
    const box = around(notes.filter((n) => n.frame === f.id).map(noteBox));
    const base = box
      ? { x: box.x - PAD, y: box.y - TOP, w: box.w + PAD * 2, h: box.h + TOP + PAD }
      : { x: f.x, y: f.y, w: f.w, h: f.h };
    return at && !box ? { ...base, x: at.x, y: at.y } : base;
  };
  const boxOf = (item: MapNote | MapFrame) =>
    item.kind === "note" ? noteBox(item) : frameBox(item);
  const frameBoxes = frames.map((f) => ({ id: f.id, ...frameBox(f) }));
  const changed = new Set(map.changes.map((c) => c.item));
  const bounds = around([
    ...notes.map(noteBox),
    ...frameBoxes,
    ...map.notes.filter((n) => n.removed && changed.has(n.id)).map(noteBox),
  ]);
  return { notes, frames, byId, noteBox, frameBox, boxOf, frameBoxes, bounds };
}

export type MapLayout = ReturnType<typeof mapLayout>;

/** The whole map in the room with `pad` pixels around it, at most at full size. */
export function fit(bounds: Box | null, room: { width: number; height: number }, pad = 28): Place {
  if (!bounds || room.width <= 0 || room.height <= 0) return { x: pad, y: pad, scale: 1 };
  const scale = clampScale(
    Math.min(1, (room.width - pad * 2) / bounds.w, (room.height - pad * 2) / bounds.h),
  );
  return {
    x: Math.round((room.width - bounds.w * scale) / 2 - bounds.x * scale),
    y: Math.round((room.height - bounds.h * scale) / 2 - bounds.y * scale),
    scale,
  };
}

/** Zoom to `scale` keeping the map point under `at` (screen pixels) where it is. */
export function zoomAt(place: Place, scale: number, at: { x: number; y: number }): Place {
  const next = clampScale(scale);
  const k = next / place.scale;
  return { x: at.x - (at.x - place.x) * k, y: at.y - (at.y - place.y) * k, scale: next };
}

/** The next zoom step in or out. */
export function stepScale(scale: number, by: 1 | -1): number {
  const steps =
    by > 0 ? SCALES.filter((s) => s > scale + 0.001) : SCALES.filter((s) => s < scale - 0.001);
  return (by > 0 ? steps[0] : steps.at(-1)) ?? scale;
}

/** The place that brings `box` into the room, moving as little as it can. */
export function bringInto(
  place: Place,
  box: Box,
  room: { width: number; height: number },
  pad = 48,
): Place {
  const left = place.x + box.x * place.scale;
  const top = place.y + box.y * place.scale;
  const right = left + box.w * place.scale;
  const bottom = top + box.h * place.scale;
  const dx =
    left < pad
      ? pad - left
      : right > room.width - pad
        ? Math.max(pad - left, room.width - pad - right)
        : 0;
  const dy =
    top < pad
      ? pad - top
      : bottom > room.height - pad
        ? Math.max(pad - top, room.height - pad - bottom)
        : 0;
  return { ...place, x: place.x + dx, y: place.y + dy };
}

/** Where a line from the centre of `r` toward `o` leaves `r`, `gap` further out. */
export function edge(r: Box, o: { x: number; y: number }, gap = 5): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = o.x - cx;
  const dy = o.y - cy;
  const t = Math.min(
    dx ? (r.w / 2 + gap) / Math.abs(dx) : Infinity,
    dy ? (r.h / 2 + gap) / Math.abs(dy) : Infinity,
  );
  return Number.isFinite(t) ? { x: cx + dx * t, y: cy + dy * t } : { x: cx, y: cy };
}

/** A line between two boxes, from edge to edge, never through either. */
export function between(a: Box, b: Box) {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const from = edge(a, cb);
  const to = edge(b, ca);
  return { x1: from.x, y1: from.y, x2: to.x, y2: to.y };
}

const reading = (a: Box, b: Box) => (Math.abs(a.y - b.y) < 40 ? a.x - b.x : a.y - b.y);

/** Notes as one reads the map: frame by frame, then the notes in none; Tab follows this. */
export function readingOrder(map: Pick<MapView, "notes" | "frames">): MapNote[] {
  const live = map.notes.filter((n) => !n.removed);
  const frames = map.frames.filter((f) => !f.removed).toSorted(reading);
  return [
    ...frames.flatMap((f) => live.filter((n) => n.frame === f.id).toSorted(reading)),
    ...live.filter((n) => !frames.some((f) => f.id === n.frame)).toSorted(reading),
  ];
}

/** The person is "you"; an agent is its project and lane. */
export const byWord = (by: string) => (by === "person" ? "you" : by);

/** What a change's line says under its words: who, what kind, where, what it links to. */
export function changeMeta(change: MapChange, map: MapView): string[] {
  const note = map.notes.find((n) => n.id === change.item);
  const frame = map.frames.find((f) => f.id === change.item);
  const title = (id: number | undefined) =>
    id === undefined ? "no frame" : (map.frames.find((f) => f.id === id)?.title ?? "no frame");
  const parts = [byWord(change.by)];
  if (frame) return [...parts, "frame"];
  if (!note) return parts;
  if (note.file) parts.push(note.file.kind);
  if (change.what === "moved" && change.from)
    parts.push(`${title(change.from.frame)} → ${title(note.frame)}`);
  else if (change.what === "removed") parts.push(`was in ${title(note.frame)}`);
  else if (note.frame !== undefined) parts.push(`in ${title(note.frame)}`);
  const linked = linkedTo(note.id, map);
  if (change.what !== "removed" && linked.length > 0)
    parts.push(`linked to ${linked.map((id) => `#${id}`).join(", ")}`);
  return parts;
}

/** The notes a note links to, live ones only. */
export function linkedTo(id: number, map: Pick<MapView, "notes" | "links">): number[] {
  const live = new Set(map.notes.filter((n) => !n.removed).map((n) => n.id));
  return map.links
    .filter((l) => !l.removed && (l.from === id || l.to === id))
    .map((l) => (l.from === id ? l.to : l.from))
    .filter((other) => live.has(other));
}

/** A line of Markdown as plain words: no heading, list or quote marks, emphasis, code or links. */
export const plainWords = (line: string) =>
  line
    .replace(/^\s*(#+|>|[-*+]|\d+\.)\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(^|\W)(\*\*|__|~~|\*|_)(\S(?:.*?\S)?)\2(?!\w)/g, "$1$3");

/** What an item is called in a line: its words' first line, its caption or file, or a frame's title. */
export function itemName(item: MapNote | MapFrame | undefined): string {
  if (!item) return "";
  if (item.kind === "frame") return item.title;
  return item.caption ?? item.file?.name ?? plainWords((item.text ?? "").split("\n")[0]!);
}

/** The notes and frames whose words, caption, file name or title hold `query`, as one reads the map. */
export function findOnMap(map: MapView, query: string): number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const has = (...texts: (string | undefined)[]) => texts.some((t) => t?.toLowerCase().includes(q));
  const found = new Set(
    [...map.notes, ...map.frames]
      .filter(
        (i) =>
          !i.removed && (i.kind === "frame" ? has(i.title) : has(i.text, i.caption, i.file?.name)),
      )
      .map((i) => i.id),
  );
  // Each frame's title before its notes, then the notes in no frame.
  const order = readingOrder(map);
  const frames = map.frames.filter((f) => !f.removed).toSorted(reading);
  return [
    ...frames.flatMap((f) => [f.id, ...order.filter((n) => n.frame === f.id).map((n) => n.id)]),
    ...order.filter((n) => !frames.some((f) => f.id === n.frame)).map((n) => n.id),
  ].filter((id) => found.has(id));
}

/** Widths a picture steps through with the keys, so a press always shows. */
const STEPS = [MAPS.mediaMin, 160, 196, 240, 320, 416, 504, 636, 768, MAPS.mediaMax];

/** The next width up or down from `w`. */
export const stepWidth = (w: number, by: 1 | -1) =>
  mediaWidth((by > 0 ? STEPS.find((s) => s > w + 1) : STEPS.findLast((s) => s < w - 1)) ?? w);

/** What the map stores of a picture or clip, to send it again. */
export const fileInput = (f: MapFile): MapFileInput => ({
  name: f.name,
  blob: f.blob,
  ...(f.poster ? { poster: f.poster } : {}),
  ...(f.width && f.height ? { width: f.width, height: f.height } : {}),
});

/** The frame whose box holds a point, other than `except`, the innermost (smallest) first. */
export function frameAt(
  frames: (Box & { id: number })[],
  at: { x: number; y: number },
  except?: number,
) {
  return frames
    .filter(
      (f) =>
        f.id !== except && at.x >= f.x && at.x <= f.x + f.w && at.y >= f.y && at.y <= f.y + f.h,
    )
    .toSorted((a, b) => a.w * a.h - b.w * b.h)[0];
}

const meets = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** The free spot nearest `target`, 24 units clear of every box, on a 24-unit grid. */
export function freeSpot(
  size: { w: number; h: number },
  target: { x: number; y: number },
  boxes: Box[],
) {
  for (let ring = 0; ring <= 80; ring++) {
    let best: { x: number; y: number; d: number } | undefined;
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const spot = { x: target.x + i * 24, y: target.y + j * 24, ...size };
        const d = Math.hypot(i, j);
        if ((!best || d < best.d) && !boxes.some((b) => meets(spot, b, 24)))
          best = { x: spot.x, y: spot.y, d };
      }
    }
    if (best) return { x: best.x, y: best.y };
  }
  return target;
}

/** Tops for marks `gap` apart, each as near its wish as it can be, all within `low` to `high`. */
export function spread(wishes: number[], gap: number, low: number, high: number): number[] {
  const order = wishes.map((_, i) => i).toSorted((a, b) => wishes[a]! - wishes[b]!);
  const tops = order.map((i) => Math.min(high, Math.max(low, wishes[i]!)));
  for (let k = 1; k < tops.length; k++) tops[k] = Math.max(tops[k]!, tops[k - 1]! + gap);
  for (let k = tops.length - 1; k >= 0; k--) {
    const below = k === tops.length - 1 ? high : tops[k + 1]! - gap;
    tops[k] = Math.max(low, Math.min(tops[k]!, below));
  }
  const out: number[] = [];
  order.forEach((i, k) => (out[i] = tops[k]!));
  return out;
}
