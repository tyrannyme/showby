import { describe, expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import { newestUnseen, shownFyis } from "./fyi";

function fyi(id: number, state: Ask["state"]): Ask {
  return {
    id,
    kind: "fyi",
    project: "game",
    lane: "main",
    question: `Step ${id} done.`,
    choices: [],
    files: [],
    state,
    price: 0,
    createdAt: "2026-12-05T10:00:00Z",
    queuedAt: "2026-12-05T10:00:00Z",
  };
}

describe("the fyi list", () => {
  test("F3: shows unseen and seen fyis, not replaced or withdrawn ones", () => {
    const list = [fyi(4, "unseen"), fyi(3, "superseded"), fyi(2, "seen"), fyi(1, "withdrawn")];
    expect(shownFyis(list).map((each) => each.id)).toEqual([4, 2]);
  });

  test("F3: marks seen up to the newest unseen fyi on screen", () => {
    expect(newestUnseen([fyi(4, "seen"), fyi(3, "unseen"), fyi(2, "unseen")])).toBe(3);
    expect(newestUnseen([fyi(2, "seen")])).toBeUndefined();
  });
});
