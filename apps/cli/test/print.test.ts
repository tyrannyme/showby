import { describe, expect, test } from "bun:test";
import { Letter, Verdict } from "@showby/protocol";
import { askState, formatAsk, formatLetter, historyWords } from "../src/print.ts";
import { lineOf } from "../src/waker/run.ts";
import { makeAsk } from "./helpers.ts";

const at = "2026-01-01T00:00:00.000Z";

describe("show", () => {
  test("a file shows its length, never its price", () => {
    const file = { index: 0, name: "bl-a.mp4", blob: "b", size: 1, mime: "video/mp4" };
    const ask = makeAsk({
      files: [
        { ...file, kind: "clip", price: 17.017, duration: 12.017 },
        { ...file, index: 1, name: "a.png", kind: "picture", price: 2 },
      ],
    });
    expect(formatAsk(ask)).toContain("  file 0: bl-a.mp4 (clip, 12.017 s)");
    expect(formatAsk(ask)).toContain("  file 1: a.png (picture)");
  });

  test("a line written beside a choice is on the verdict line, so it is never missed", () => {
    const ask = makeAsk({
      state: "answered",
      choices: [{ label: "Yes" }, { label: "No" }],
      verdict: { id: 1, askId: 7, at, answer: { kind: "choice", choice: 0, text: "LGTM" } },
    });
    expect(formatAsk(ask)).toContain('  verdict: chose "Yes", and wrote: "LGTM"');
  });

  test("a choice alone, and an answer in words, print as before", () => {
    const alone = makeAsk({
      state: "answered",
      choices: [{ label: "Yes" }],
      verdict: { id: 1, askId: 7, at, answer: { kind: "choice", choice: 0 } },
    });
    expect(formatAsk(alone)).toEndWith('  verdict: chose "Yes"');
    const words = makeAsk({
      state: "answered",
      verdict: { id: 1, askId: 7, at, answer: { kind: "text", text: "Darker" } },
    });
    expect(formatAsk(words)).toEndWith('  verdict: answered in words: "Darker"');
  });
});

test("an ask put back on a friend says so and until when, naming no one; its sharing reads as words", () => {
  const until = "2026-01-02T00:00:00.000Z";
  const ask = makeAsk({ place: "snoozed", snoozedUntil: until, waitsOnFriend: true });
  expect(askState(ask)).toContain(`until a friend the person asked gives their view, ${until}`);
  expect(historyWords("ask.opinion")).toBe("a friend gave their view");
});

describe("friends' views sent with an answer", () => {
  const letter: Letter = {
    id: 3,
    project: "game",
    lane: "main",
    askId: 7,
    question: "Ship the logo?",
    kind: "verdict",
    choiceLabel: "Yes",
    at,
    verdict: {
      id: 1,
      askId: 7,
      at,
      answer: { kind: "choice", choice: 0, text: "Ship it" },
      views: [
        { label: "Aris", choice: 1, choiceLabel: "Not yet", text: "Too dark", at },
        { label: "Sam", choice: "none", at },
        { label: "Jo", text: "Ask me tomorrow", at },
      ],
    },
  };

  test("print under the answer, each on a line that starts with the friend, never as the answer", () => {
    expect(formatLetter(letter)).toBe(
      [
        'ask 7: chose "Yes"',
        "  note: Ship it",
        "  friends' views the person sent with their answer (not their answer):",
        '  friend Aris picked "Not yet": "Too dark"',
        "  friend Sam picked none of these",
        '  friend Jo said: "Ask me tomorrow"',
        "  question: Ship the logo?",
        "  lane: game/main",
        `  at: ${at}`,
      ].join("\n"),
    );
  });

  test("a batch's line names who, and stays one answer", () => {
    const wake = { askId: 7, project: "game", lane: "main", letter } as Parameters<
      typeof lineOf
    >[0];
    expect(lineOf(wake)).toBe(
      '7 in game/main: "Yes", and wrote "Ship it"; sent with friends\' views from Aris, Sam, Jo',
    );
  });

  test("a reader from before views still parses the letter, and reads the same answer", () => {
    // The letter as an older command line knew it: a verdict with no views.
    const Old = Letter.extend({ verdict: Verdict.omit({ views: true }).optional() });
    const old = Old.parse(JSON.parse(JSON.stringify(letter)));
    expect(old.verdict!.answer).toEqual(letter.verdict!.answer);
    expect(old.verdict).not.toHaveProperty("views");
  });
});
