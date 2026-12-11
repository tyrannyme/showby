import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("second look", () => {
  test("asks from held lanes wait out of the queue, and a return reaches the lane as a letter", () => {
    {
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
    }
    {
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
    }
  });

  test("a held lane pattern's * matches a run with line breaks in it", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["game/*", "default/a*z"] });
    expect(r.ask({ project: "game", lane: "art\nsneaky" }).ask.state).toBe("held");
    expect(r.ask({ project: "game", lane: "art\u2028x\ry" }).ask.state).toBe("held");
    expect(r.ask({ lane: "a\nz" }).ask.state).toBe("held");
    expect(r.ask({ lane: "a\nzz!" }).ask.state).toBe("open");
    // Many stars on a long lane that does not match still answer at once.
    r.core.putSettings(PERSON, { heldLanes: [`default/${"*a".repeat(30)}b`] });
    expect(r.ask({ lane: "a".repeat(190) }).ask.state).toBe("open");
  });

  test("the reviewer releases an ask, rewording it or not, and it keeps a snooze it inherited", () => {
    {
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
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["*"] });
      const ask = r.ask({ question: "Smooth?" }).ask;
      expect(r.core.release(PERSON, { id: ask.id }).question).toBe("Smooth?");
    }
    {
      const r = rig();
      const first = r.ask({ thing: "walk" }).ask;
      r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now", minutes: 60 } });
      r.core.putSettings(PERSON, { heldLanes: ["*"] });
      const held = r.ask({ thing: "walk" }).ask;
      expect(held.state).toBe("held");
      const released = r.core.release(PERSON, { id: held.id });
      expect(released.place).toBe("snoozed");
    }
  });
});
