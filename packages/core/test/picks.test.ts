// Asks that take several picks: how they are made, answered, read back and shared.
import { describe, expect, test } from "bun:test";
import { pickAll, togglePick } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig, type Rig } from "./helpers.ts";

const choices = [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }];

function several(r: Rig) {
  return r.ask({ question: "Which apply?", files: [], choices, multi: true }).ask;
}

describe("asks that take several picks", () => {
  test("need two choices, and are never quick or an fyi", () => {
    const r = rig();
    expect(several(r).multi).toBe(true);
    expect(r.ask({ thing: "one", choices }).ask.multi).toBeUndefined();
    const one = refusal(() => r.ask({ files: [], choices: [choices[0]!], multi: true }));
    expect(one.message).toContain("at least two choices");
    const quick = refusal(() => r.ask({ kind: "quick", files: [], multi: true }));
    expect(quick.message).toContain("never several picks");
    expect(quick.hint).toContain("without --quick");
    expect(refusal(() => r.ask({ kind: "fyi", files: [], multi: true })).code).toBe("invalid");
  });

  test("the answer keeps every pick once, in the order of the choices, and the letter names them", () => {
    const r = rig();
    const ask = several(r);
    const answered = r.core.answer(PERSON, {
      id: ask.id,
      verdict: { kind: "picks", picks: [2, 0, 2], text: "Rivers most" },
    });
    expect(answered.verdict?.answer).toEqual({ kind: "picks", picks: [0, 2], text: "Rivers most" });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.pickLabels).toEqual(["Islands", "Rivers"]);
    expect(letter!.choiceLabel).toBeUndefined();
  });

  test("the person may pick several of an ask that takes one, and the letter names them", () => {
    const r = rig();
    const { ask } = r.ask({ files: [], choices });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "picks", picks: [2, 0] } });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.pickLabels).toEqual(["Islands", "Rivers"]);
  });

  test("Pick all picks every choice from none or some, and unpicks them all once all are picked", () => {
    expect(pickAll([], 3)).toEqual([0, 1, 2]);
    expect(pickAll([2], 3)).toEqual([0, 1, 2]);
    expect(pickAll([0, 1, 2], 3)).toEqual([]);
    // By hand after it, as before it: unpicking one leaves the rest, and Pick all picks it back.
    expect(togglePick(pickAll([], 3), 1)).toEqual([0, 2]);
    expect(pickAll([0, 2], 3)).toEqual([0, 1, 2]);
  });

  test("one choice is refused on an ask that takes several, and several on a quick one", () => {
    const r = rig();
    const many = several(r);
    const quick = r.ask({ kind: "quick", thing: "one", files: [], choices: choices.slice(1) }).ask;
    expect(
      refusal(() => r.core.answer(PERSON, { id: many.id, verdict: { kind: "choice", choice: 0 } }))
        .hint,
    ).toContain('"picks"');
    expect(
      refusal(() => r.core.answer(PERSON, { id: quick.id, verdict: { kind: "picks", picks: [0] } }))
        .message,
    ).toContain("takes one choice");
    expect(
      refusal(() => r.core.answer(PERSON, { id: many.id, verdict: { kind: "picks", picks: [3] } }))
        .message,
    ).toContain("no choice 3");
    // None of these and words alone still answer it.
    r.core.answer(PERSON, { id: many.id, verdict: { kind: "none" } });
  });

  test("a friend picks several too, and the views sent with the answer name them", () => {
    const r = rig();
    const ask = several(r);
    const made = r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" });
    const opened = r.core.openShare(made.url.slice(made.url.indexOf("#") + 1));
    if ("error" in opened) throw opened.error;
    const friend = opened.actor;
    expect(r.core.sharedAsk(friend, undefined).multi).toBe(true);
    expect(refusal(() => r.core.giveOpinion(friend, { choice: 1 })).code).toBe("invalid");
    expect(refusal(() => r.core.giveOpinion(friend, { picks: [5] })).code).toBe("invalid");
    expect(r.core.giveOpinion(friend, { picks: [2, 1] }).opinion).toMatchObject({ picks: [1, 2] });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "picks", picks: [0] }, withViews: true });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.verdict?.views).toEqual([
      expect.objectContaining({ label: "Sam", picks: [1, 2], pickLabels: ["Ring", "Rivers"] }),
    ]);
  });
});
