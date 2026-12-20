// Remarks: a few words the person writes on any choice of an ask, carried with the answer.
import { describe, expect, test } from "bun:test";
import { VerdictInput } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

const choices = [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }];
const remark = (choice: number) => ({ choice, text: "hm" });

describe("remarks on choices", () => {
  test("ride with picks on any choice, picked or not, kept in the order of the choices", () => {
    const r = rig();
    const { ask } = r.ask({ question: "Which apply?", files: [], choices, multi: true });
    r.core.answer(PERSON, {
      id: ask.id,
      verdict: {
        kind: "picks",
        picks: [0, 2],
        remarks: [
          { choice: 2, text: "this one, but shorter" },
          { choice: 1, text: "too thin" },
        ],
      },
    });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.pickLabels).toEqual(["Islands", "Rivers"]);
    expect(letter!.remarks).toEqual([
      { choice: 1, label: "Ring", text: "too thin" },
      { choice: 2, label: "Rivers", text: "this one, but shorter" },
    ]);
  });

  test("ride with one choice, none of these and a line, and never with none", () => {
    const r = rig();
    for (const [thing, verdict] of [
      ["a", { kind: "choice", choice: 0, remarks: [{ choice: 1, text: "no" }] }],
      ["b", { kind: "none", remarks: [{ choice: 0, text: "close" }] }],
      ["c", { kind: "text", text: "redo", remarks: [{ choice: 2, text: "keep" }] }],
    ] as const) {
      const { ask } = r.ask({ thing, files: [], choices });
      r.core.answer(PERSON, { id: ask.id, verdict: VerdictInput.parse(verdict) });
    }
    const letters = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letters.map((l) => l.remarks?.[0]?.label)).toEqual(["Ring", "Islands", "Rivers"]);
    const plain = r.ask({ thing: "d", files: [], choices }).ask;
    r.core.answer(PERSON, { id: plain.id, verdict: { kind: "choice", choice: 0 } });
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters.at(-1)!.remarks).toBeUndefined();
  });

  test("are not an answer by themselves, and each is a line", () => {
    expect(
      VerdictInput.safeParse({ kind: "text", remarks: [{ choice: 0, text: "x" }] }).success,
    ).toBe(false);
    expect(
      VerdictInput.safeParse({ kind: "none", remarks: [{ choice: 0, text: "  " }] }).success,
    ).toBe(false);
    expect(
      VerdictInput.safeParse({ kind: "none", remarks: [{ choice: 0, text: "x".repeat(2001) }] })
        .success,
    ).toBe(false);
  });

  test("are refused on a choice the ask lacks, twice on one choice, and on a quick ask", () => {
    const r = rig();
    const { ask } = r.ask({ thing: "a", files: [], choices });
    const answer = (id: number, remarks: { choice: number; text: string }[]) =>
      refusal(() => r.core.answer(PERSON, { id, verdict: { kind: "none", remarks } })).message;
    expect(answer(ask.id, [remark(3)])).toContain("choices 0 to 2");
    expect(answer(ask.id, [remark(1), remark(1)])).toContain("more than one remark");
    const quick = r.ask({ kind: "quick", question: "Keep?", files: [] }).ask;
    expect(
      refusal(() =>
        r.core.answer(PERSON, {
          id: quick.id,
          verdict: { kind: "choice", choice: 0, remarks: [remark(1)] },
        }),
      ).message,
    ).toContain("quick");
  });
});
