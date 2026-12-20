import { describe, expect, test } from "bun:test";
import { Letter, Verdict } from "@showby/protocol";
import { formatAsk, formatLetter, historyWords } from "../src/print.ts";
import { lineOf, wakeEnv } from "../src/waker/run.ts";
import { makeAsk } from "./helpers.ts";

const at = "2026-01-01T00:00:00.000Z";

describe("show", () => {
  test("a file shows its length", () => {
    const file = { index: 0, name: "bl-a.mp4", blob: "b", size: 1, mime: "video/mp4" };
    const ask = makeAsk({
      files: [
        { ...file, kind: "clip", duration: 12.017 },
        { ...file, index: 1, name: "a.png", kind: "picture" },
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

test("a friend's view in the history reads as words, naming no one", () => {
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

describe("several picks", () => {
  const choices = [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }];
  const answer = { kind: "picks" as const, picks: [0, 2], text: "Rivers most" };
  const letter: Letter = {
    id: 4,
    project: "game",
    lane: "main",
    askId: 8,
    question: "Which apply?",
    kind: "verdict",
    pickLabels: ["Islands", "Rivers"],
    at,
    verdict: {
      id: 2,
      askId: 8,
      at,
      answer,
      views: [{ label: "Aris", picks: [1], pickLabels: ["Ring"], at }],
    },
  };
  const wake = {
    askId: 8,
    project: "game",
    lane: "main",
    server: "http://x",
    letter,
  } as Parameters<typeof lineOf>[0];

  test("show, answers and the hall name every pick, in the order of the choices", () => {
    const ask = makeAsk({ state: "answered", choices, multi: true, verdict: letter.verdict });
    expect(formatAsk(ask)).toContain(
      '  choices: "Islands", "Ring", "Rivers"; the person may pick several',
    );
    expect(formatAsk(ask)).toContain(
      '  verdict: chose "Islands", "Rivers", and wrote: "Rivers most"',
    );
    expect(formatLetter(letter)).toStartWith(
      'ask 8: chose "Islands", "Rivers"\n  note: Rivers most',
    );
    expect(formatLetter(letter)).toContain('  friend Aris picked "Ring"');
  });

  test("a wake reads them on the ask's line, and SHOWBY_CHOICE has one per line", () => {
    expect(lineOf(wake)).toBe(
      '8 in game/main: "Islands", "Rivers", and wrote "Rivers most"; sent with friends\' views from Aris',
    );
    expect(wakeEnv([wake], {}).SHOWBY_CHOICE).toBe("Islands\nRivers");
  });
});

describe("remarks on choices", () => {
  const choices = [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }];
  const remarks = [
    { choice: 1, text: "too thin" },
    { choice: 2, text: "this one, but shorter" },
  ];
  const answer = { kind: "picks" as const, picks: [0, 2], remarks };
  const letter: Letter = {
    id: 5,
    project: "game",
    lane: "main",
    askId: 9,
    question: "Which apply?",
    kind: "verdict",
    pickLabels: ["Islands", "Rivers"],
    remarks: [
      { choice: 1, label: "Ring", text: "too thin" },
      { choice: 2, label: "Rivers", text: "this one, but shorter" },
    ],
    at,
    verdict: { id: 3, askId: 9, at, answer },
  };

  test("answers, wait and show print one line per remark, naming its choice", () => {
    const lines = [
      '  remark on "Ring": "too thin"',
      '  remark on "Rivers": "this one, but shorter"',
    ];
    expect(formatLetter(letter)).toStartWith(
      ['ask 9: chose "Islands", "Rivers"', ...lines].join("\n"),
    );
    const ask = makeAsk({ state: "answered", choices, multi: true, verdict: letter.verdict });
    expect(formatAsk(ask)).toContain(['  verdict: chose "Islands", "Rivers"', ...lines].join("\n"));
  });

  test("a wake's line names the choices remarked on, and SHOWBY_CHOICE and SHOWBY_NOTE stay as they were", () => {
    const wake = {
      askId: 9,
      project: "game",
      lane: "main",
      server: "http://x",
      letter,
    } as Parameters<typeof lineOf>[0];
    expect(lineOf(wake)).toBe(
      '9 in game/main: "Islands", "Rivers"; with remarks on "Ring", "Rivers"',
    );
    expect(wakeEnv([wake], {}).SHOWBY_CHOICE).toBe("Islands\nRivers");
    expect(wakeEnv([wake], {}).SHOWBY_NOTE).toBe("");
  });
});
