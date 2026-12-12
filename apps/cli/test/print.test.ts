import { describe, expect, test } from "bun:test";
import { formatAsk } from "../src/print.ts";
import { makeAsk } from "./helpers.ts";

const at = "2026-01-01T00:00:00.000Z";

describe("show", () => {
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
