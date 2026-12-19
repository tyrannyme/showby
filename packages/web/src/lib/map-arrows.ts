// How the map's links are drawn: each an arrow from its "from" note to its "to" note, leaving and
// entering at the sides that face each other, spread along a side when several meet it, and
// around the cards in its way. Pure, so the tests can hold it and a drag can redo it every frame.
import type { Box } from "./map-view";

type Side = "l" | "r" | "t" | "b";
type Pt = { x: number; y: number };
/** A cubic Bézier: start, two controls, end. */
type Seg = [Pt, Pt, Pt, Pt];
type Kind = "facing" | "bow" | "lane";

export interface Arrow {
  id: number;
  /** The curve, ending where the head begins. */
  d: string;
  /** The head, a filled point at the "to" end. */
  head: string;
}

/** Room left between a card and an arrow's end, and between ends on one side. */
const GAP = 3;
const PORT = 14;
const HEAD = { len: 10, wid: 9, notch: 0.18 };

const NORMAL: Record<Side, Pt> = {
  l: { x: -1, y: 0 },
  r: { x: 1, y: 0 },
  t: { x: 0, y: -1 },
  b: { x: 0, y: 1 },
};

const along = (side: Side) => (side === "l" || side === "r" ? "y" : "x");

/** The middle of a box's side, `gap` out from it. */
function port(b: Box, side: Side, offset = 0): Pt {
  if (side === "l") return { x: b.x - GAP, y: b.y + b.h / 2 + offset };
  if (side === "r") return { x: b.x + b.w + GAP, y: b.y + b.h / 2 + offset };
  if (side === "t") return { x: b.x + b.w / 2 + offset, y: b.y - GAP };
  return { x: b.x + b.w / 2 + offset, y: b.y + b.h + GAP };
}

const line = (p: Pt, q: Pt): Seg => [
  p,
  { x: p.x + (q.x - p.x) / 3, y: p.y + (q.y - p.y) / 3 },
  { x: p.x + ((q.x - p.x) * 2) / 3, y: p.y + ((q.y - p.y) * 2) / 3 },
  q,
];

/** The curve for a route between two ends: facing sides and bows are one curve, a lane three. */
function curve(kind: Kind, p: Pt, ps: Side, q: Pt, qs: Side, lane = 0): Seg[] {
  const [n, m] = [NORMAL[ps], NORMAL[qs]];
  if (kind === "lane") {
    // Down (or up) out of one card, across in free space, and back into the other.
    const s = Math.sign(q.x - p.x) || 1;
    const r = Math.min(60, Math.abs(q.x - p.x) / 2, Math.abs(lane - p.y), Math.abs(lane - q.y));
    const a = { x: p.x + s * r, y: lane };
    const b = { x: q.x - s * r, y: lane };
    return [
      [p, { x: p.x, y: p.y + (lane - p.y) * 0.6 }, { x: p.x, y: lane }, a],
      ...(Math.abs(b.x - a.x) > 0.5 ? [line(a, b)] : []),
      [b, { x: q.x, y: lane }, { x: q.x, y: q.y + (lane - q.y) * 0.6 }, q],
    ];
  }
  const d = along(ps) === "y" ? Math.abs(q.x - p.x) : Math.abs(q.y - p.y);
  const k =
    kind === "bow"
      ? Math.min(90, Math.max(30, 24 + Math.hypot(q.x - p.x, q.y - p.y) * 0.18))
      : Math.max(20, d / 2);
  return [[p, { x: p.x + n.x * k, y: p.y + n.y * k }, { x: q.x + m.x * k, y: q.y + m.y * k }, q]];
}

function at(s: Seg, t: number): Pt {
  const u = 1 - t;
  const [a, b, c, d] = s;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
}

const span = (s: Seg) => Math.hypot(s[3].x - s[0].x, s[3].y - s[0].y);

/** Boxes by the cells of a coarse grid they cover, so a point is tested only against its cell's. */
const CELL = 160;
function grid(boxes: Box[]) {
  const cells = new Map<number, Box[]>();
  const key = (i: number, j: number) => i * 65536 + j;
  for (const b of boxes) {
    for (let i = Math.floor(b.x / CELL); i <= Math.floor((b.x + b.w) / CELL); i++)
      for (let j = Math.floor(b.y / CELL); j <= Math.floor((b.y + b.h) / CELL); j++)
        cells.set(key(i, j), [...(cells.get(key(i, j)) ?? []), b]);
  }
  return (p: Pt) => cells.get(key(Math.floor(p.x / CELL), Math.floor(p.y / CELL))) ?? [];
}

const holds = (b: Box, p: Pt) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;

/**
 * How many boxes the route runs through, other than its own two cards (`ends`, which count only
 * as `own`, their insides), and how long it is. It stops early once it runs through `enough`.
 */
function cost(segs: Seg[], near: (p: Pt) => Box[], ends: Box[], own: Box[], enough: number) {
  const hit = new Set<Box>();
  let length = 0;
  for (const s of segs) {
    const n = Math.min(32, Math.max(5, Math.ceil(span(s) / 16)));
    let last = s[0];
    for (let i = 1; i <= n; i++) {
      const p = at(s, i / n);
      length += Math.hypot(p.x - last.x, p.y - last.y);
      last = p;
      for (const b of near(p)) if (b !== ends[0] && b !== ends[1] && holds(b, p)) hit.add(b);
      for (const b of own) if (holds(b, p)) hit.add(b);
      if (hit.size >= enough) return { hits: hit.size, length: Infinity };
    }
  }
  return { hits: hit.size, length };
}

/** A route as a line of points, coarsely. */
const sampled = (segs: Seg[]) =>
  segs.flatMap((s, k) => [...(k ? [] : [s[0]]), ...[0.25, 0.5, 0.75, 1].map((t) => at(s, t))]);

const bounds = (p: Pt[]) => {
  const xs = p.map((v) => v.x);
  const ys = p.map((v) => v.y);
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] as const;
};

type Line = { p: Pt[]; box: ReturnType<typeof bounds> };
const lineOf = (p: Pt[]): Line => ({ p, box: bounds(p) });

/** How many times two lines of points cross. */
function crosses(one: Line, two: Line): number {
  const [a0, a1, b0, b1] = one.box;
  const [c0, c1, d0, d1] = two.box;
  if (a1 < c0 || c1 < a0 || b1 < d0 || d1 < b0) return 0;
  const [p, q] = [one.p, two.p];
  const side = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  let n = 0;
  for (let i = 1; i < p.length; i++) {
    const [a, b] = [p[i - 1]!, p[i]!];
    const [x0, x1, y0, y1] = [
      Math.min(a.x, b.x),
      Math.max(a.x, b.x),
      Math.min(a.y, b.y),
      Math.max(a.y, b.y),
    ];
    if (x1 < c0 || x0 > c1 || y1 < d0 || y0 > d1) continue;
    for (let j = 1; j < q.length; j++) {
      const [c, d] = [q[j - 1]!, q[j]!];
      if (Math.max(c.x, d.x) < x0 || Math.min(c.x, d.x) > x1) continue;
      if (Math.max(c.y, d.y) < y0 || Math.min(c.y, d.y) > y1) continue;
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) n++;
    }
  }
  return n;
}

const inset = (b: Box, by: number): Box => ({
  x: b.x + by,
  y: b.y + by,
  w: Math.max(0, b.w - by * 2),
  h: Math.max(0, b.h - by * 2),
});

interface Route {
  kind: Kind;
  sides: [Side, Side];
  lane: number;
}

/** The ways an arrow could go between two cards, the natural first. */
function routes(a: Box, b: Box, sameGroup: boolean, all: Box[]): Route[] {
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const out: Route[] = [];
  const across: [Side, Side] = a.x < b.x ? ["r", "l"] : ["l", "r"];
  const down: [Side, Side] = a.y < b.y ? ["b", "t"] : ["t", "b"];
  // Two notes over each other in one group bow out to the side; otherwise they face.
  const stacked = gapX < 16;
  if (!(stacked && sameGroup)) {
    if (gapX >= 16) out.push({ kind: "facing", sides: across, lane: 0 });
    if (gapY >= 16) out.push({ kind: "facing", sides: down, lane: 0 });
  }
  out.push(
    { kind: "bow", sides: ["l", "l"], lane: 0 },
    { kind: "bow", sides: ["r", "r"], lane: 0 },
  );
  // Lanes under and over everything between the two, through free space.
  const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x + a.w, b.x + b.w)];
  const between = all.filter((o) => o.x < x1 && o.x + o.w > x0);
  const bottom = Math.max(...between.map((o) => o.y + o.h), a.y + a.h, b.y + b.h) + 36;
  const top = Math.min(...between.map((o) => o.y), a.y, b.y) - 36;
  out.push({ kind: "lane", sides: ["b", "b"], lane: bottom });
  out.push({ kind: "lane", sides: ["t", "t"], lane: top });
  return out;
}

const PENALTY: Record<Kind, number> = { facing: 0, bow: 60, lane: 240 };

/** A bow goes to the side with more free room beside the two cards. */
function crowding(route: Route, a: Box, b: Box, all: Box[]): number {
  if (route.kind !== "bow") return 0;
  const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y + a.h, b.y + b.h)];
  const x = route.sides[0] === "l" ? Math.min(a.x, b.x) - 100 : Math.max(a.x + a.w, b.x + b.w);
  return (
    40 * all.filter((o) => o.x < x + 100 && o.x + o.w > x && o.y < y1 && o.y + o.h > y0).length
  );
}

/**
 * Every link as an arrow. `boxes` holds each note's box, `groupOf` its frame, and `obstacles`
 * whatever else an arrow should go around, such as frames' captions.
 */
export function routeArrows(
  links: { id: number; from: number; to: number }[],
  boxes: Map<number, Box>,
  groupOf: (id: number) => number | undefined,
  obstacles: Box[] = [],
): Arrow[] {
  const cards = [...boxes.entries()];
  const every = [...cards.map(([, b]) => b), ...obstacles];
  const near = grid(every);
  type End = { note: number; side: Side; other: number; p: Pt };
  const chosen: { id: number; route: Route; a: End; b: End }[] = [];
  for (const l of links) {
    const a = boxes.get(l.from);
    const b = boxes.get(l.to);
    if (!a || !b || l.from === l.to) continue;
    // The two cards themselves only when an arrow would cut through them.
    const own = [inset(a, 4), inset(b, 4)];
    const same = groupOf(l.from) !== undefined && groupOf(l.from) === groupOf(l.to);
    let best: { route: Route; score: number } | undefined;
    for (const route of routes(a, b, same, every)) {
      const [ps, qs] = route.sides;
      const { hits, length } = cost(
        curve(route.kind, port(a, ps), ps, port(b, qs), qs, route.lane),
        near,
        [a, b],
        own,
        best ? Math.floor(best.score / 1e5) + 1 : Infinity,
      );
      const score = hits * 1e5 + length + PENALTY[route.kind] + crowding(route, a, b, every);
      if (!best || score < best.score) best = { route, score };
      if (hits === 0 && route.kind === "facing") break;
    }
    const [ps, qs] = best!.route.sides;
    chosen.push({
      id: l.id,
      route: best!.route,
      a: { note: l.from, side: ps, other: l.to, p: port(a, ps) },
      b: { note: l.to, side: qs, other: l.from, p: port(b, qs) },
    });
  }

  // A bow goes to the side where it crosses fewer of the other arrows.
  const drawn = chosen.map((c) => {
    const [ps, qs] = c.route.sides;
    return lineOf(sampled(curve(c.route.kind, c.a.p, ps, c.b.p, qs, c.route.lane)));
  });
  chosen.forEach((c, i) => {
    if (c.route.kind !== "bow") return;
    const [a, b] = [boxes.get(c.a.note)!, boxes.get(c.b.note)!];
    const crossings = (side: Side) => {
      const mine = lineOf(sampled(curve("bow", port(a, side), side, port(b, side), side)));
      return drawn.reduce((n, other, j) => (j === i ? n : n + crosses(mine, other)), 0);
    };
    const flip: Side = c.route.sides[0] === "l" ? "r" : "l";
    if (crossings(flip) < crossings(c.route.sides[0])) {
      c.route = { ...c.route, sides: [flip, flip] };
      c.a.side = c.b.side = flip;
      c.a.p = port(a, flip);
      c.b.p = port(b, flip);
    }
  });

  // Ends on one side of a card spread along it, in the order of where they go.
  const bySide = new Map<string, End[]>();
  for (const c of chosen) {
    for (const e of [c.a, c.b]) {
      const key = `${e.note}${e.side}`;
      bySide.set(key, [...(bySide.get(key) ?? []), e]);
    }
  }
  const centre = (id: number) => {
    const b = boxes.get(id)!;
    return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  };
  for (const ends of bySide.values()) {
    const { note, side } = ends[0]!;
    const box = boxes.get(note)!;
    const axis = along(side);
    const room = (axis === "y" ? box.h : box.w) - 20;
    const step = ends.length > 1 ? Math.min(PORT, Math.max(0, room) / (ends.length - 1)) : 0;
    ends.sort((p, q) => centre(p.other)[axis] - centre(q.other)[axis]);
    ends.forEach((e, i) => (e.p = port(box, side, (i - (ends.length - 1) / 2) * step)));
  }
  // A lone end lines up with the other when it can, so the arrow runs straight.
  for (const { route, a, b } of chosen) {
    if (route.kind !== "facing") continue;
    const axis = along(a.side);
    const fits = (e: End, v: number) => {
      const box = boxes.get(e.note)!;
      const [lo, hi] = axis === "y" ? [box.y, box.y + box.h] : [box.x, box.x + box.w];
      return bySide.get(`${e.note}${e.side}`)!.length === 1 && v > lo + 14 && v < hi - 14;
    };
    if (fits(a, b.p[axis])) a.p = { ...a.p, [axis]: b.p[axis] };
    else if (fits(b, a.p[axis])) b.p = { ...b.p, [axis]: a.p[axis] };
  }

  return chosen.map(({ id, route, a, b }) => {
    const segs = curve(route.kind, a.p, a.side, b.p, b.side, route.lane);
    const last = segs.at(-1)!;
    const tip = last[3];
    const from = Math.hypot(tip.x - last[2].x, tip.y - last[2].y) > 0.5 ? last[2] : last[1];
    const len = Math.hypot(tip.x - from.x, tip.y - from.y) || 1;
    const u = { x: (tip.x - from.x) / len, y: (tip.y - from.y) / len };
    // The curve stops inside the head, so its round end never shows past the point.
    const cut = HEAD.len * 0.7;
    last[2] = { x: last[2].x - u.x * cut, y: last[2].y - u.y * cut };
    last[3] = { x: tip.x - u.x * cut, y: tip.y - u.y * cut };
    const f = (p: Pt) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    const d = `M${f(segs[0]![0])}${segs.map((s) => ` C${f(s[1])} ${f(s[2])} ${f(s[3])}`).join("")}`;
    const base = { x: tip.x - u.x * HEAD.len, y: tip.y - u.y * HEAD.len };
    const n = { x: -u.y * (HEAD.wid / 2), y: u.x * (HEAD.wid / 2) };
    const notch = {
      x: base.x + u.x * HEAD.len * HEAD.notch,
      y: base.y + u.y * HEAD.len * HEAD.notch,
    };
    const head = `M${f(tip)} L${f({ x: base.x + n.x, y: base.y + n.y })} L${f(notch)} L${f({ x: base.x - n.x, y: base.y - n.y })}Z`;
    return { id, d, head };
  });
}
