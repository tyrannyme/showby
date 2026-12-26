import { describe, expect, test } from "bun:test";
import type { Actor, VerdictInput } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig, type Rig } from "./helpers.ts";

const choices = [{ label: "Round" }, { label: "Square" }];
const AGENT: Actor = { scopes: ["ask", "watch"] };
const inbox = (r: Rig) => r.core.inbox(PERSON, { lane: "lane-a" }).letters;
const window = (r: Rig) => r.core.queue(PERSON, undefined).window;
const read = (r: Rig) => r.core.ack(PERSON, { ids: inbox(r).map((letter) => letter.id) });
const answer = (r: Rig, id: number, verdict: VerdictInput = { kind: "choice", choice: 0 }) =>
  r.core.answer(PERSON, { id, verdict }).verdict!.id;

describe("taking an answer back", () => {
  test("unread, the lane never sees it, and the ask is first in line with the answer to fill in", () => {
    const r = rig();
    const older = r.ask({ thing: "older" }).ask;
    r.advance(60);
    const { id } = r.ask({ thing: "logo", choices }).ask;
    const given: VerdictInput = { kind: "choice", choice: 0, text: "But thinner" };
    answer(r, id, given);
    const { ask, told } = r.core.takeBack(PERSON, { id });
    expect(told).toBe(false);
    expect(ask).toMatchObject({ state: "open", place: "window", takenBack: { answer: given } });
    expect(ask.verdict).toBeUndefined();
    expect(inbox(r)).toEqual([]);
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).read).toBeUndefined();
    expect(window(r).map((each) => each.id)).toEqual([id, older.id]);
    expect(window(r)[0]!.takenBack?.answer).toEqual(given);
    expect(r.core.lastAnswers(PERSON, undefined).asks).toEqual([]);

    // The new answer comes as any does, and the old one never.
    answer(r, id, { kind: "choice", choice: 1 });
    expect(inbox(r).map((letter) => [letter.kind, letter.choiceLabel])).toEqual([
      ["verdict", "Square"],
    ]);
    expect(window(r).map((each) => each.id)).toEqual([older.id]);
  });

  test("read, the lane gets a letter that carries no answer, then the new answer", () => {
    const r = rig();
    const { id } = r.ask({ choices }).ask;
    answer(r, id);
    read(r);
    expect(r.core.takeBack(PERSON, { id }).told).toBe(true);
    const [letter, ...rest] = inbox(r);
    expect(rest).toEqual([]);
    expect(letter).toMatchObject({ kind: "taken_back", askId: id });
    expect(letter!.verdict ?? letter!.choiceLabel).toBeUndefined();
    answer(r, id, { kind: "choice", choice: 1 });
    expect(inbox(r).map((each) => each.kind)).toEqual(["taken_back", "verdict"]);
    // Taken back again before either was read: the lane still knows only that the first is gone.
    expect(r.core.takeBack(PERSON, { id }).told).toBe(false);
    expect(inbox(r).map((each) => each.kind)).toEqual(["taken_back"]);
    read(r);
    expect(r.core.inbox(PERSON, { lane: "lane-a" })).toEqual({ letters: [] });
  });

  test("an answer given to a command, or acked just after, counts as read", () => {
    const r = rig();
    const handed = r.ask({ thing: "a", choices }).ask;
    answer(r, handed.id);
    const ids = inbox(r).map((letter) => letter.id);
    expect(r.core.handOver(AGENT, { ids })).toEqual({ standing: ids });
    expect(inbox(r)).toHaveLength(1);
    expect(r.core.takeBack(PERSON, { id: handed.id }).told).toBe(true);
    expect(r.core.handOver(AGENT, { ids })).toEqual({ standing: [] });
    expect(inbox(r).map((letter) => letter.kind)).toEqual(["taken_back"]);
    read(r);

    // Printed, taken back, and only then acked: the lane saw it, so it is told.
    const raced = r.ask({ thing: "b", choices }).ask;
    answer(r, raced.id);
    const printed = inbox(r).map((letter) => letter.id);
    expect(r.core.takeBack(PERSON, { id: raced.id }).told).toBe(false);
    r.core.ack(AGENT, { ids: printed });
    r.core.ack(AGENT, { ids: printed });
    expect(inbox(r).map((letter) => [letter.kind, letter.askId])).toEqual([
      ["taken_back", raced.id],
    ]);
  });

  test("a second press changes nothing, and never takes back a newer answer", () => {
    const r = rig();
    const { id } = r.ask({ choices }).ask;
    const first = answer(r, id);
    read(r);
    r.core.takeBack(PERSON, { id, verdict: first });
    expect(r.core.takeBack(PERSON, { id, verdict: first }).told).toBe(true);
    expect(inbox(r)).toHaveLength(1);
    answer(r, id, { kind: "choice", choice: 1 });
    // The other device still shows the first answer.
    const error = refusal(() => r.core.takeBack(PERSON, { id, verdict: first }));
    expect(error.code).toBe("conflict");
    expect(error.message).toContain("answered again");
    expect(r.core.getAsk(PERSON, { id }).ask.state).toBe("answered");
  });

  test("a question with a newer version stays answered; a withdrawn newer one does not count", () => {
    const r = rig();
    const old = r.ask({ thing: "logo", choices }).ask;
    answer(r, old.id);
    const newer = r.ask({ thing: "logo", choices }).ask;
    expect(r.core.getAsk(PERSON, { id: old.id }).newer).toBe(newer.id);
    const error = refusal(() => r.core.takeBack(PERSON, { id: old.id }));
    expect(error).toMatchObject({ code: "superseded", replacedBy: newer.id });
    r.core.withdraw(PERSON, { id: newer.id });
    expect(r.core.takeBack(PERSON, { id: old.id }).ask.state).toBe("open");
  });

  test("open, withdrawn, replaced asks and fyis have no answer to take back", () => {
    const r = rig();
    const open = r.ask({ thing: "a" }).ask;
    const fyi = r.ask({ kind: "fyi", question: "Merged" }).ask;
    const withdrawn = r.ask({ thing: "b" }).ask;
    r.core.withdraw(PERSON, { id: withdrawn.id });
    for (const { id } of [open, fyi, withdrawn])
      expect(refusal(() => r.core.takeBack(PERSON, { id })).code).toBe("conflict");
    expect(refusal(() => r.core.takeBack(AGENT, { id: open.id })).code).toBe("forbidden");
  });

  test("quick, several picks, words and none all come back filled in", () => {
    const r = rig();
    const each: [Parameters<Rig["ask"]>[0], VerdictInput][] = [
      [
        { kind: "quick", question: "Keep?" },
        { kind: "choice", choice: 1, text: "no" },
      ],
      [
        { choices, multi: true },
        { kind: "picks", picks: [0, 1], text: "both" },
      ],
      [{}, { kind: "text", text: "Brighter" }],
      [{ choices }, { kind: "none", text: "Neither", remarks: [{ choice: 1, text: "too thin" }] }],
    ];
    for (const [i, [input, verdict]] of each.entries()) {
      const { id } = r.ask({ thing: `t${i}`, ...input }).ask;
      answer(r, id, verdict);
      expect(r.core.takeBack(PERSON, { id }).ask.takenBack?.answer).toEqual(verdict);
    }
    expect(r.core.quick(PERSON, undefined).asks[0]!.takenBack?.answer).toEqual(each[0]![1]);
  });

  test("not now gives up its place in front", () => {
    const r = rig();
    const first = r.ask({ thing: "a" }).ask;
    r.advance(1);
    const { id } = r.ask({ thing: "b", choices }).ask;
    answer(r, id);
    r.core.takeBack(PERSON, { id });
    r.core.answer(PERSON, { id, verdict: { kind: "not_now", minutes: 5 } });
    r.advance(600);
    expect(window(r).map((ask) => ask.id)).toEqual([first.id, id]);
  });

  test("the record keeps both answers, and who only reads it learns no more than that there was one", () => {
    const r = rig();
    const { id } = r.ask({ choices }).ask;
    answer(r, id, { kind: "choice", choice: 0, text: "secret slip" });
    r.core.takeBack(PERSON, { id });
    const own = r.core.getAsk(PERSON, { id });
    expect(own.verdicts[0]).toMatchObject({ takenBackAt: r.now() });
    expect(own.history.map((entry) => entry.type)).toEqual([
      "ask.created",
      "ask.answered",
      "ask.taken_back",
    ]);
    for (const seen of [
      r.core.getAsk(AGENT, { id }),
      r.core.listAsks(AGENT, undefined),
      r.core.inbox(AGENT, { lane: "lane-a" }),
    ])
      expect(JSON.stringify(seen)).not.toContain("secret slip");
    answer(r, id, { kind: "choice", choice: 1 });
    expect(r.core.getAsk(PERSON, { id }).verdicts).toHaveLength(2);
  });

  test("a waker finds the asks that wait again, within its token's lanes", () => {
    const r = rig();
    const { id } = r.ask({ choices }).ask;
    const reopened = (actor = AGENT) => r.core.reopened(actor, undefined).asks;
    answer(r, id);
    expect(reopened()).toEqual([]);
    read(r);
    r.core.takeBack(PERSON, { id });
    const [letter] = inbox(r);
    const at = { id, project: "default", lane: "lane-a" };
    expect(reopened()).toEqual([{ ...at, open: true, unread: [letter!.id] }]);
    expect(reopened({ ...AGENT, lane: "other" })).toEqual([]);
    read(r);
    answer(r, id);
    expect(reopened()).toMatchObject([{ open: false, unread: [expect.any(Number)] }]);
    read(r);
    expect(reopened()).toEqual([]);
  });
});
