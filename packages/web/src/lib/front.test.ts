import { describe, expect, test } from "bun:test";
import { shareSnoozeEnd } from "@showby/protocol";
import { afterChange, answers, goneWords, notSentWords, requestedMove } from "./front.ts";

describe("when the ask in front changes", () => {
  test("nothing to do when nothing left, or the person made it leave", () => {
    expect(afterChange({ from: null, to: 3, cause: null, typing: false })).toBeNull();
    expect(afterChange({ from: 3, to: 3, cause: null, typing: true })).toBeNull();
    const person = { from: 3, by: "answer" } as const;
    expect(afterChange({ from: 3, to: 4, cause: person, typing: true })).toBeNull();
  });

  test("bringing back a queued ask that never came to the front does not waive the next guard", () => {
    const behind = requestedMove([{ id: 1 }], 1, 2);
    expect(behind).toBeNull();
    // Withdrawing #1 lets #2 in later. Even that exact destination needs the guard.
    expect(
      afterChange({ from: 1, to: 2, cause: behind?.cause ?? null, typing: false })?.quiet,
    ).toBe(true);
    const request = requestedMove([{ id: 1 }, { id: 2 }], 1, 2)!.cause;
    expect(afterChange({ from: 1, to: 1, cause: request, typing: false })).toBeNull();
    expect(afterChange({ from: 1, to: 3, cause: request, typing: false })).toEqual({
      keepLine: false,
      quiet: true,
      explain: true,
    });
    expect(afterChange({ from: 1, to: 2, cause: request, typing: false })).toBeNull();
  });

  test("a change the person did not make quiets the answer keys, keeps the line and is explained", () => {
    expect(afterChange({ from: 3, to: 4, cause: null, typing: true })).toEqual({
      keepLine: true,
      quiet: true,
      explain: true,
    });
    // An answer given to another ask long ago is no cause.
    const old = { from: 1, by: "answer" } as const;
    expect(afterChange({ from: 3, to: 4, cause: old, typing: false })).toEqual({
      keepLine: false,
      quiet: true,
      explain: true,
    });
    // Into an empty room there is no line to keep.
    expect(afterChange({ from: 3, to: null, cause: null, typing: true })?.keepLine).toBe(false);
  });

  test("a new version brought up by the page keeps the line and the quiet, and says its own words", () => {
    const page = { from: 3, by: "page" } as const;
    expect(afterChange({ from: 3, to: 9, cause: page, typing: true })).toEqual({
      keepLine: true,
      quiet: true,
      explain: false,
    });
  });

  test("the keys that answer", () => {
    expect(answers({ type: "choice", index: 0 })).toBe(true);
    expect(answers({ type: "none" })).toBe(true);
    expect(answers({ type: "notNow" })).toBe(true);
    expect(answers({ type: "submitText" })).toBe(true);
    expect(answers({ type: "playPause" })).toBe(false);
    expect(answers({ type: "text" })).toBe(false);
    expect(answers({ type: "move", by: 1 })).toBe(false);
  });
});

describe("the words", () => {
  test("what happened to an ask that left", () => {
    expect(goneWords({ id: 17, state: "withdrawn" })).toBe("#17 was withdrawn.");
    expect(goneWords({ id: 17, state: "answered" })).toBe("#17 was answered elsewhere.");
    expect(goneWords({ id: 17, state: "open", place: "snoozed" })).toBe(
      "#17 was put back elsewhere.",
    );
    const made = "2026-05-01T10:00:00.000Z";
    const shares = [{ id: 1, label: "Sam", createdAt: made, expiresAt: made }];
    expect(
      goneWords({
        id: 17,
        state: "open",
        place: "snoozed",
        shares,
        snoozedUntil: shareSnoozeEnd(made),
      }),
    ).toBe("#17 waits on Sam, and comes back with the first view.");
    expect(goneWords({ id: 17, state: "open", place: "paused" })).toBe(
      "#17 is held back by a pause or a focus.",
    );
    expect(goneWords({ id: 17, state: "held" })).toBe("#17 left the queue.");
    expect(goneWords({ id: 17, state: "superseded" })).toBeNull();
    expect(goneWords({ id: 17, state: "open", place: "window" })).toBeNull();
  });

  test("an answer not sent says to press it again, unless the first try landed", () => {
    expect(notSentWords(17, "Failed to fetch.")).toBe(
      "Your answer to #17 was not sent. Press it again. Failed to fetch.",
    );
    expect(notSentWords(17, "x", { id: 17, state: "answered" })).toBe("#17 was already answered.");
    expect(notSentWords(17, "x", { id: 17, state: "withdrawn" })).toBe("#17 was withdrawn.");
    expect(notSentWords(17, "Busy.", { id: 17, state: "open", place: "window" })).toBe(
      "Your answer to #17 was not sent. Press it again. Busy.",
    );
  });
});
