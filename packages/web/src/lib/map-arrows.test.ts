import { expect, test } from "bun:test";
import { routeArrows } from "./map-arrows.ts";
import type { Box } from "./map-view.ts";

const card = (x: number, y: number, h = 60): Box => ({ x, y, w: 196, h });
/** The numbers of a path, as points. */
const points = (d: string) => {
  const n = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return n.flatMap((_, i) => (i % 2 ? [] : [{ x: n[i]!, y: n[i + 1]! }]));
};
/** Points along a path of cubic curves, every twentieth of each. */
const along = (d: string) => {
  const p = points(d);
  const out = [p[0]!];
  for (let i = 1; i + 2 < p.length; i += 3) {
    const [a, b, c, e] = [p[i - 1]!, p[i]!, p[i + 1]!, p[i + 2]!];
    for (let t = 0.05; t <= 1; t += 0.05) {
      const u = 1 - t;
      const f = (k: "x" | "y") =>
        u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * e[k];
      out.push({ x: f("x"), y: f("y") });
    }
  }
  return out;
};
const inside = (p: { x: number; y: number }, b: Box) =>
  p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;

test("an arrow leaves the side that faces the other card and points into it", () => {
  const boxes = new Map([
    [1, card(0, 0)],
    [2, card(400, 0)],
  ]);
  const [arrow] = routeArrows([{ id: 9, from: 2, to: 1 }], boxes, () => undefined);
  const path = points(arrow!.d);
  // From the left side of #2 to the right side of #1, straight across.
  expect(path[0]).toEqual({ x: 397, y: 30 });
  const tip = points(arrow!.head)[0]!;
  expect(tip).toEqual({ x: 199, y: 30 });
});

test("ends on one side spread out, in the order of where they go", () => {
  const boxes = new Map([
    [1, card(0, 200)],
    [2, card(400, 0)],
    [3, card(400, 200)],
    [4, card(400, 400)],
  ]);
  const arrows = routeArrows(
    [
      { id: 10, from: 1, to: 4 },
      { id: 11, from: 1, to: 2 },
      { id: 12, from: 1, to: 3 },
    ],
    boxes,
    () => undefined,
  );
  const starts = new Map(arrows.map((a) => [a.id, points(a.d)[0]!]));
  expect(new Set(arrows.map((a) => points(a.d)[0]!.x))).toEqual(new Set([199]));
  // Up to #2 leaves highest, down to #4 lowest, 14 apart.
  expect(starts.get(11)!.y).toBe(216);
  expect(starts.get(12)!.y).toBe(230);
  expect(starts.get(10)!.y).toBe(244);
});

test("an arrow goes around a card in its way, and one within a group bows out to the side", () => {
  const wall = card(300, -100, 300);
  const boxes = new Map([
    [1, card(0, 0)],
    [2, wall],
    [3, card(600, 0)],
    [4, card(0, 100)],
    [5, card(0, 200)],
  ]);
  const group = (id: number) => (id === 1 || id === 4 || id === 5 ? 7 : undefined);
  const [around, bow] = routeArrows(
    [
      { id: 20, from: 1, to: 3 },
      { id: 21, from: 1, to: 5 },
    ],
    boxes,
    group,
  );
  // Sample the curve finely: no point of it is inside the wall.
  expect(along(around!.d).some((p) => inside(p, wall))).toBe(false);
  // Out of one side and back into the same side, clear of the note between.
  const b = points(bow!.d);
  expect(b[0]!.x === b.at(-1)!.x || Math.abs(b[0]!.x - b.at(-1)!.x) < 8).toBe(true);
  expect(along(bow!.d).some((p) => inside(p, boxes.get(4)!))).toBe(false);
});

test("a hundred notes and a hundred and fifty arrows route in a few milliseconds", () => {
  const boxes = new Map<number, Box>();
  for (let i = 0; i < 100; i++) boxes.set(i, card((i % 10) * 260, Math.floor(i / 10) * 120));
  const links = Array.from({ length: 150 }, (_, i) => ({
    id: 1000 + i,
    from: (i * 7) % 100,
    to: (i * 13 + 5) % 100,
  })).filter((l) => l.from !== l.to);
  routeArrows(links, boxes, () => undefined);
  const start = performance.now();
  for (let i = 0; i < 10; i++) routeArrows(links, boxes, () => undefined);
  expect((performance.now() - start) / 10).toBeLessThan(16);
});
