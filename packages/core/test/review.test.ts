import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("second look", () => {
  test("S1: asks from lanes matching heldLanes are held and out of the queue", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["game/*", "default/exact"] });
    const held = r.ask({ project: "game", lane: "walk" }).ask;
    const exact = r.ask({ lane: "exact" }).ask;
    const free = r.ask({ lane: "gamey" }).ask;
    expect([held.state, exact.state, free.state]).toEqual(["held", "held", "open"]);
    expect(held.place).toBeUndefined();
    expect(r.core.queue(PERSON, undefined).window.map((a) => a.id)).toEqual([free.id]);
    expect(r.core.held(PERSON, undefined).asks.map((a) => a.id)).toEqual([held.id, exact.id]);
    expect(r.core.getAsk(PERSON, { id: held.id }).history.map((h) => h.type)).toEqual([
      "ask.created",
      "ask.held",
    ]);
  });

  test("S2: the reviewer releases an ask, rewording its question", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["*"] });
    const ask = r.ask({ question: "ok?" }).ask;
    const released = r.core.release(PERSON, { id: ask.id, question: "Is the walk smooth?" });
    expect(released).toMatchObject({
      state: "open",
      question: "Is the walk smooth?",
      place: "window",
    });
    const event = r.core.getAsk(PERSON, { id: ask.id }).history.at(-1)!;
    expect(event).toMatchObject({
      type: "ask.released",
      data: { question: "Is the walk smooth?", was: "ok?" },
    });
    expect(refusal(() => r.core.release(PERSON, { id: ask.id })).code).toBe("conflict");
  });

  test("S2: the reviewer releases an ask keeping its question", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["*"] });
    const ask = r.ask({ question: "Smooth?" }).ask;
    expect(r.core.release(PERSON, { id: ask.id }).question).toBe("Smooth?");
  });

  test("S3: a return reaches its lane as a letter with the reason", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["*"] });
    const ask = r.ask({ thing: "walk" }).ask;
    const returned = r.core.return(PERSON, { id: ask.id, reason: "Frames 10 to 12 are black" });
    expect(returned).toMatchObject({
      state: "returned",
      returnReason: "Frames 10 to 12 are black",
    });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter).toMatchObject({
      kind: "return",
      askId: ask.id,
      reason: "Frames 10 to 12 are black",
      thing: "walk",
    });
    expect(letter!.verdict).toBeUndefined();
    expect(refusal(() => r.core.return(PERSON, { id: ask.id, reason: "again" })).code).toBe(
      "conflict",
    );
    // An open ask cannot be returned.
    r.core.putSettings(PERSON, { heldLanes: [] });
    const open = r.ask({ thing: "x" }).ask;
    expect(refusal(() => r.core.return(PERSON, { id: open.id, reason: "no" })).code).toBe(
      "conflict",
    );
  });

  test("S2: a released ask keeps a snooze it inherited while held", () => {
    const r = rig();
    const first = r.ask({ thing: "walk" }).ask;
    r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now", minutes: 60 } });
    r.core.putSettings(PERSON, { heldLanes: ["*"] });
    const held = r.ask({ thing: "walk" }).ask;
    expect(held.state).toBe("held");
    const released = r.core.release(PERSON, { id: held.id });
    expect(released.place).toBe("snoozed");
  });
});
