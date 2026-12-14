import { describe, expect, test } from "bun:test";
import type { Ask, QueueView } from "@showby/protocol";
import { followingAsk, knownShapes, rememberShape, warmPlan } from "./ahead.ts";
import { shapeQueue } from "./queue-view.ts";

function ask(id: number, kinds: string[] = ["picture"]): Ask {
  return {
    id,
    kind: "ask",
    project: "game",
    lane: "lane",
    question: `Question ${id}?`,
    choices: [],
    files: kinds.map((kind, index) => ({
      index,
      name: `${index}`,
      blob: "0".repeat(64),
      size: 1,
      mime: "image/png",
      kind,
      price: 10,
    })),
    state: "open",
    place: "window",
    price: 10,
    createdAt: "2026-11-28T10:00:00Z",
    queuedAt: "2026-11-28T10:00:00Z",
  };
}

function view(ids: number[]): QueueView {
  return {
    window: ids.map((id) => ask(id)),
    windowPrice: ids.length * 10,
    waiting: { count: 0, price: 0 },
    snoozed: 0,
    paused: 0,
    held: 0,
    fyi: 0,
    quick: 0,
    focus: null,
  };
}

const url = (askId: number, index: number) => `/api/files/${askId}/${index}`;

describe("the ask that follows", () => {
  test("the ask fetched ahead is the one the queue shows once the one on screen is answered", () => {
    const ids = [3, 4, 5, 6];
    for (const onScreen of ids) {
      const before = shapeQueue(view(ids), onScreen);
      const ahead = followingAsk(before.strip, before.index);
      // Answering leaves the ask out of the window, and the page keeps its place.
      const after = shapeQueue(view(ids.filter((id) => id !== onScreen)), null, before.index);
      expect(ahead?.id).toBe(after.current!.id);
    }
  });

  test("the last ask in the window has nothing after it but the one before; one shown from outside the window is followed by the first in it", () => {
    expect(followingAsk(view([3, 4]).window, 1)?.id).toBe(3);
    expect(followingAsk(view([3]).window, 0)).toBeNull();
    expect(followingAsk([], -1)).toBeNull();
    expect(followingAsk(view([3, 4]).window, -1)?.id).toBe(3);
  });
});

describe("fetching ahead", () => {
  test("pictures, clips and sounds are fetched ahead, pages and plain files wait, and a shape learned ahead lays out the first frame", () => {
    const plan = warmPlan(ask(7, ["picture", "page", "clip", "file", "sound"]), url);
    expect(plan.map(({ url, how }) => ({ url, how }))).toEqual([
      { url: "/api/files/7/0", how: "picture" },
      { url: "/api/files/7/2", how: "clip" },
      { url: "/api/files/7/4", how: "sound" },
    ]);
    rememberShape("/api/files/8/1", { width: 1920, height: 1080 });
    rememberShape("/api/files/8/0", { width: 0, height: 0 });
    expect(knownShapes(ask(8, ["picture", "clip"]), url)).toEqual({
      1: { width: 1920, height: 1080 },
    });
  });
});

test("sounds without a waveform never need a speculative whole-file read", () => {
  const next = ask(1, ["sound", "sound"]);
  next.files[0]!.duration = 601;
  next.files[1]!.size = 17 * 1024 * 1024;
  expect(warmPlan(next, url)).toEqual([]);
});
