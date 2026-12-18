import { describe, expect, test } from "bun:test";
import type { Ask, QueueView, VerdictInput } from "@showby/protocol";
import { answerRow, answerRows, emptyRoom, firstWords, withGiven } from "./empty.ts";
import { shapeQueue } from "./queue-view.ts";

function ask(id: number, verdict?: VerdictInput, at = "2026-11-28T10:00:00Z"): Ask {
  return {
    id,
    kind: "ask",
    project: "game",
    lane: "ui",
    question: `Question ${id}?`,
    choices: [{ label: "Yes" }, { label: "Not yet" }, { label: "C", file: 1 }],
    files: [0, 1].map((index) => ({
      index,
      name: `take-${index}.png`,
      blob: "0".repeat(64),
      size: 1,
      mime: "image/png",
      kind: "picture",
      price: 5,
    })),
    state: verdict ? "answered" : "open",
    price: 10,
    createdAt: at,
    queuedAt: at,
    verdict: verdict ? { id, askId: id, at, answer: verdict } : undefined,
  };
}

function view(window: Ask[]): QueueView {
  return {
    window,
    windowPrice: 0,
    waiting: { count: 0, price: 0 },
    snoozed: 0,
    paused: 0,
    held: 0,
    fyi: 0,
    quick: 0,
    focus: null,
  };
}

describe("the empty queue", () => {
  test("the backdrop shows only when no ask is in front, and never with one on screen", () => {
    expect(emptyRoom(shapeQueue(view([]), null))).toBe(true);
    expect(emptyRoom(shapeQueue(view([ask(1)]), null))).toBe(false);
    // An ask shown from outside the window (a replacement) is in front too.
    const outside = { ...ask(9), place: "queued" as const };
    expect(emptyRoom(shapeQueue(view([]), 9, 0, outside))).toBe(false);
    // Before the queue is known, nothing is decided: no backdrop.
    expect(emptyRoom(null)).toBe(false);
  });

  test("each kind of verdict becomes a word with its colour, and the last answers are the newest eight, newest first", () => {
    expect(answerRow(ask(1, { kind: "choice", choice: 0 }))).toMatchObject({
      word: "Yes",
      tone: "chosen",
      file: 0,
      where: "game/ui",
    });
    expect(answerRow(ask(2, { kind: "choice", choice: 1, text: "the edges" }))!.word).toBe(
      "Not yet",
    );
    // A choice shown by a file: its file's name, and its thumbnail.
    expect(answerRow(ask(3, { kind: "choice", choice: 2 }))).toMatchObject({
      word: "take-1.png",
      file: 1,
    });
    expect(answerRow(ask(4, { kind: "none", text: "neither" }))).toMatchObject({
      word: "None of these",
      tone: "none",
    });
    expect(
      answerRow(
        ask(5, { kind: "text", text: "Make the sky a little warmer and the hills darker" }),
      ),
    ).toMatchObject({ word: "Make the sky a little…", tone: "line" });
    expect(answerRow(ask(6, { kind: "text", text: "Fine" }))!.word).toBe("Fine");
    expect(answerRow(ask(7, { kind: "custom", control: "rating/stars", value: 4 }))).toMatchObject({
      word: "4",
      tone: "chosen",
    });
    expect(
      answerRow(ask(8, { kind: "custom", control: "p/c", value: { x: 1, y: [2, 3, 4, 5, 6, 7] } }))!
        .word,
    ).toEndWith("…");
    expect(answerRow(ask(9, { kind: "custom", control: "p/c", value: "great" }))!.word).toBe(
      "great",
    );
    expect(answerRow(ask(10))).toBeNull();
    const asks = Array.from({ length: 11 }, (_, i) =>
      ask(i + 1, { kind: "choice", choice: 0 }, `2026-11-28T10:${String(i).padStart(2, "0")}:00Z`),
    );
    const rows = answerRows(asks.toReversed().toSorted(() => 0));
    expect(rows.map((row) => row.id)).toEqual([11, 10, 9, 8, 7, 6, 5, 4]);
    expect(firstWords("one two")).toBe("one two");
  });
});

describe("an answer given here", () => {
  test("is the newest last answer at once, until the server's list has it", () => {
    const server = [
      ask(2, { kind: "choice", choice: 0 }, "2026-11-28T10:05:00Z"),
      ask(1, { kind: "none" }),
    ];
    const given = { ask: ask(3), verdict: { kind: "choice", choice: 1 } as const, at: Date.now() };
    const rows = answerRows(withGiven(server, [given]));
    expect(rows.map((row) => [row.id, row.word])).toEqual([
      [3, "Not yet"],
      [2, "Yes"],
      [1, "None of these"],
    ]);
    // Once the server has it, its own row stands.
    const arrived = [ask(3, { kind: "choice", choice: 1 }, "2026-11-28T11:00:00Z"), ...server];
    expect(withGiven(arrived, [given])).toEqual(arrived);
    // Put back is not an answer.
    const back = { ...given, verdict: { kind: "not_now" } as const };
    expect(answerRows(withGiven(server, [back])).map((row) => row.id)).toEqual([2, 1]);
  });
});
