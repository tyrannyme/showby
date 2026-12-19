import { describe, expect, test } from "bun:test";
import type { MapView } from "@showby/protocol";
import {
  between,
  bringInto,
  changeMeta,
  fit,
  freeSpot,
  mapLayout,
  plainWords,
  readingOrder,
  spread,
  stepScale,
  zoomAt,
} from "./map-view.ts";

const stamp = { by: "game/art", at: "2026-12-18T10:00:00Z", rev: 1 };
const note = (id: number, x: number, y: number, frame?: number) => ({
  id,
  kind: "note" as const,
  added: stamp,
  changed: stamp,
  x,
  y,
  w: 196,
  h: 80,
  text: `note ${id}`,
  ...(frame === undefined ? {} : { frame }),
});
const map: MapView = {
  id: 1,
  project: "game",
  name: "boss",
  rev: 9,
  seen: 0,
  notes: [note(3, 300, 40, 1), note(2, 20, 40, 1), note(4, 20, 500), note(6, 20, 160, 1)],
  frames: [
    {
      id: 1,
      kind: "frame",
      added: stamp,
      changed: stamp,
      title: "Arena",
      x: 0,
      y: 0,
      w: 520,
      h: 300,
    },
  ],
  links: [{ id: 5, kind: "link", added: stamp, changed: stamp, from: 2, to: 4 }],
  changes: [
    {
      item: 4,
      what: "moved",
      by: "game/art",
      at: stamp.at,
      rev: 7,
      from: { x: 0, y: 0, frame: 1 },
    },
  ],
};

describe("the map page", () => {
  test("fit shows the whole map, centred, never above full size", () => {
    const place = fit({ x: 0, y: 0, w: 1000, h: 500 }, { width: 556, height: 556 });
    expect(place.scale).toBe(0.5);
    expect(place.y).toBe(153);
    expect(fit({ x: 0, y: 0, w: 10, h: 10 }, { width: 800, height: 800 }).scale).toBe(1);
  });

  test("zoom keeps the point under the pointer; the steps go in and out", () => {
    const place = zoomAt({ x: 0, y: 0, scale: 1 }, 2, { x: 100, y: 100 });
    expect(place).toEqual({ x: -100, y: -100, scale: 2 });
    expect(stepScale(1, 1)).toBe(1.25);
    expect(stepScale(1, -1)).toBe(0.85);
    expect(stepScale(2, 1)).toBe(2);
  });

  test("bringing a note into view moves the map only as far as it must", () => {
    const room = { width: 1000, height: 800 };
    expect(bringInto({ x: 0, y: 0, scale: 1 }, { x: 100, y: 100, w: 196, h: 80 }, room)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
    expect(bringInto({ x: 0, y: 0, scale: 1 }, { x: 1200, y: 100, w: 196, h: 80 }, room).x).toBe(
      -444,
    );
  });

  test("a link runs from edge to edge", () => {
    const line = between({ x: 0, y: 0, w: 100, h: 100 }, { x: 300, y: 0, w: 100, h: 100 });
    expect(line).toEqual({ x1: 105, y1: 50, x2: 295, y2: 50 });
  });

  test("Tab reads frame by frame, row by row, then the notes in no frame", () => {
    expect(readingOrder(map).map((n) => n.id)).toEqual([2, 3, 6, 4]);
  });

  test("a change says who, where it went and what it links to", () => {
    expect(changeMeta(map.changes[0]!, map)).toEqual([
      "game/art",
      "Arena → no frame",
      "linked to #2",
    ]);
  });
});

test("a frame is drawn around its notes as measured and as dragged; an empty one where it is dragged", () => {
  const empty = { ...map.frames[0]!, id: 8 };
  const layout = mapLayout(
    { ...map, frames: [...map.frames, empty] },
    new Map([
      [3, { x: 340, y: 40 }],
      [8, { x: 900, y: 900 }],
    ]),
    new Map([[6, 120]]),
  );
  // Notes 2, 3 (dragged right by 40) and 6 (measured 120 tall), with the frame's pad and title room.
  expect(layout.frameBox(map.frames[0]!)).toEqual({ x: 0, y: -16, w: 556, h: 316 });
  expect(layout.frameBox(empty)).toEqual({ x: 900, y: 900, w: 520, h: 300 });
  expect(layout.notes.map((n) => n.id)).toEqual([3, 2, 4, 6]);
});

test("a note added in the middle of the view goes to the nearest free spot", () => {
  const spot = freeSpot({ w: 196, h: 80 }, { x: 0, y: 0 }, [{ x: -50, y: -50, w: 300, h: 200 }]);
  expect(spot.x >= 274 || spot.y >= 174 || spot.x + 196 <= -74 || spot.y + 80 <= -74).toBe(true);
  expect(freeSpot({ w: 196, h: 80 }, { x: 0, y: 0 }, [])).toEqual({ x: 0, y: 0 });
});

test("a change's line shows a note's words without their Markdown marks", () => {
  expect(plainWords("**Add a note** with `a` and *type* [Markdown](https://x.y).")).toBe(
    "Add a note with a and type Markdown.",
  );
  expect(plainWords("## A heading")).toBe("A heading");
  expect(plainWords("- `Shift` `n` marks snake_case_words")).toBe("Shift n marks snake_case_words");
});

test("marks at the edge keep apart and stay in the room", () => {
  expect(spread([100, 104], 22, 4, 500)).toEqual([100, 122]);
  expect(spread([104, 100], 22, 4, 500)).toEqual([122, 100]);
  expect(spread([0, 300], 22, 4, 500)).toEqual([4, 300]);
  // Pushed against the bottom, they stack upward from it.
  expect(spread([600, 600, 600], 22, 4, 500)).toEqual([456, 478, 500]);
});
