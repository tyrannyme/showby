import { describe, expect, test } from "bun:test";
import type { Actor } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig, type Rig } from "./helpers.ts";

const AGENT: Actor = { scopes: ["ask"] };
const at = (r: Rig, minutes: number) =>
  new Date(Date.parse(r.now()) + minutes * 60_000).toISOString();
const windowIds = (r: Rig) => r.core.queue(PERSON, undefined).window.map((a) => a.id);

describe("an agent puts asks back", () => {
  test("by id or by lane, out of the window until its time, then back by itself, as not now does", () => {
    const r = rig();
    const sound1 = r.ask({ lane: "sound", thing: "1" }).ask;
    const sound2 = r.ask({ lane: "sound", thing: "2" }).ask;
    const quick = r.ask({ lane: "sound", kind: "quick", files: [], question: "Loud enough?" }).ask;
    const picture = r.ask({ lane: "art", thing: "p" }).ask;
    const until = at(r, 20);

    const byLane = r.core.snoozeAsks(AGENT, { project: "default", lane: "sound", until });
    expect(byLane.asks.map((a) => a.id)).toEqual([sound1.id, sound2.id, quick.id]);
    expect(byLane.left).toEqual([]);
    for (const ask of byLane.asks) {
      expect(ask).toMatchObject({ place: "snoozed", snoozedUntil: until, snoozedBy: "agent" });
    }
    expect(windowIds(r)).toEqual([picture.id]);
    expect(r.core.quick(PERSON, undefined).asks).toEqual([]);
    expect(r.core.queue(PERSON, undefined).snoozed).toBe(2);

    const history = r.core.getAsk(PERSON, { id: sound1.id }).history;
    expect(history.at(-1)).toMatchObject({ type: "ask.snoozed", data: { until, by: "agent" } });

    // Again by id moves the agent's own snooze, earlier or later.
    const sooner = at(r, 5);
    const byId = r.core.snoozeAsks(AGENT, { ids: [sound1.id, sound1.id], until: sooner });
    expect(byId.asks.map((a) => [a.id, a.snoozedUntil])).toEqual([[sound1.id, sooner]]);
    const forMinutes = r.core.snoozeAsks(AGENT, { ids: [sound2.id], minutes: 20 });
    expect(forMinutes.asks[0]!.snoozedUntil).toBe(until);

    r.advance(5 * 60);
    const back = r.core.getAsk(PERSON, { id: sound1.id });
    expect(back.ask).toMatchObject({ place: "window", queuedAt: sooner });
    expect(back.ask.snoozedBy).toBeUndefined();
    expect(back.history.at(-1)).toMatchObject({ type: "ask.unsnoozed", data: { by: "time" } });
    r.advance(15 * 60);
    expect(windowIds(r)).toEqual([picture.id, sound1.id, sound2.id]);
  });

  test("brings back early only what an agent put back, and never shortens the person's own", () => {
    const r = rig();
    const mine = r.ask({ lane: "sound", thing: "1" }).ask;
    const theirs = r.ask({ lane: "sound", thing: "2" }).ask;
    const longer = r.ask({ lane: "sound", thing: "3" }).ask;
    r.core.answer(PERSON, { id: theirs.id, verdict: { kind: "not_now", minutes: 10 } });
    r.core.answer(PERSON, { id: longer.id, verdict: { kind: "not_now", minutes: 120 } });

    const put = r.core.snoozeAsks(AGENT, { lane: "sound", until: at(r, 60) });
    expect(put.asks.map((a) => [a.id, a.snoozedBy])).toEqual([
      [mine.id, "agent"],
      // Made later, the person's snooze stays theirs.
      [theirs.id, "person"],
    ]);
    expect(put.asks[1]!.snoozedUntil).toBe(at(r, 60));
    expect(put.left.map((l) => l.ask.id)).toEqual([longer.id]);
    expect(put.left[0]!.why).toContain("the person put it back");
    expect(r.core.getAsk(PERSON, { id: longer.id }).ask.snoozedUntil).toBe(at(r, 120));

    const back = r.core.unsnoozeAsks(AGENT, { lane: "sound" });
    expect(back.asks.map((a) => a.id)).toEqual([mine.id]);
    expect(back.asks[0]).toMatchObject({ place: "window", queuedAt: r.now() });
    expect(back.left.map((l) => [l.ask.id, l.why])).toEqual([
      [theirs.id, "the person put it back themselves; only they bring it back early"],
      [longer.id, "the person put it back themselves; only they bring it back early"],
    ]);
    expect(r.core.getAsk(PERSON, { id: mine.id }).history.at(-1)).toMatchObject({
      type: "ask.unsnoozed",
      data: { by: "agent" },
    });
    // The person brings back any, theirs included.
    expect(r.core.unsnooze(PERSON, { id: longer.id }).place).toBe("window");
    r.core.unsnooze(PERSON, { id: theirs.id });

    const none = refusal(() => r.core.unsnoozeAsks(AGENT, { lane: "sound" }));
    expect(none.code).toBe("conflict");
    expect(none.message).toBe(
      "Lane default/sound has no asks put back, so nothing was brought back.",
    );
    expect(r.core.unsnoozeAsks(AGENT, { ids: [mine.id] }).left[0]!.why).toBe("it is not put back");
  });

  test("refuses times past or over a year, an empty lane, fyis and asks no longer waiting", () => {
    const r = rig();
    const ask = r.ask({ lane: "a" }).ask;
    expect(
      refusal(() => r.core.snoozeAsks(AGENT, { ids: [ask.id], until: r.now() })).message,
    ).toContain("has already passed");
    const far = at(r, 366 * 24 * 60);
    expect(
      refusal(() => r.core.snoozeAsks(AGENT, { ids: [ask.id], until: far })).message,
    ).toContain("more than a year away");
    const empty = refusal(() => r.core.snoozeAsks(AGENT, { lane: "quiet", until: at(r, 5) }));
    expect(empty.message).toBe(
      "Lane default/quiet has no unanswered asks, so nothing was put back.",
    );
    const fyi = r.ask({ lane: "a", kind: "fyi", question: "Done" }).ask;
    expect(
      refusal(() => r.core.snoozeAsks(AGENT, { ids: [fyi.id], until: at(r, 5) })).message,
    ).toBe(`Ask ${fyi.id} is an fyi: it never enters the window, so it cannot be put back.`);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
    const other = r.ask({ lane: "a", thing: "x" }).ask;
    // One refusal leaves every ask named as it was.
    const done = refusal(() =>
      r.core.snoozeAsks(AGENT, { ids: [other.id, ask.id], until: at(r, 5) }),
    );
    expect(done.message).toBe(`Ask ${ask.id} cannot be put back: it is answered.`);
    expect(r.core.getAsk(PERSON, { id: other.id }).ask.snoozedUntil).toBeUndefined();
    expect(refusal(() => r.core.snoozeAsks(AGENT, { ids: [999], until: at(r, 5) })).code).toBe(
      "not_found",
    );
    expect(() => r.core.snoozeAsks(AGENT, { ids: [other.id], lane: "a", until: at(r, 5) })).toThrow(
      "not both",
    );
  });

  test("a token kept to one project cannot reach another's asks, by id or by lane", () => {
    const r = rig();
    const game = r.ask({ project: "game", lane: "sound" }).ask;
    const site = r.ask({ project: "site", lane: "sound" }).ask;
    const agent: Actor = { scopes: ["ask"], project: "game" };
    const until = at(r, 30);
    const byId = refusal(() => r.core.snoozeAsks(agent, { ids: [site.id], until }));
    expect(byId).toMatchObject({ code: "not_found", message: `There is no ask ${site.id}.` });
    const byLane = refusal(() =>
      r.core.snoozeAsks(agent, { project: "site", lane: "sound", until }),
    );
    expect(byLane.code).toBe("forbidden");
    r.core.answer(PERSON, { id: site.id, verdict: { kind: "not_now" } });
    expect(refusal(() => r.core.unsnoozeAsks(agent, { ids: [site.id] })).code).toBe("not_found");
    expect(r.core.snoozeAsks(agent, { ids: [game.id], until }).asks[0]!.snoozedBy).toBe("agent");
    // The person's devices hold no "ask": they put back with not now.
    expect(
      refusal(() => r.core.snoozeAsks({ scopes: ["answer", "review"] }, { ids: [game.id], until }))
        .code,
    ).toBe("forbidden");
  });
});

describe("an ask made already put back", () => {
  test("waits out of the window until its time, and a replacement keeps the later snooze and its owner", () => {
    const r = rig();
    const until = at(r, 30);
    const made = r.ask({ lane: "sound", thing: "s", snoozeUntil: until }).ask;
    expect(made).toMatchObject({ place: "snoozed", snoozedUntil: until, snoozedBy: "agent" });
    expect(windowIds(r)).toEqual([]);
    expect(r.core.getAsk(PERSON, { id: made.id }).history.map((h) => h.type)).toEqual([
      "ask.created",
    ]);

    // A replacement inherits the snooze, as after not now, unless it asks for a later one.
    const again = r.ask({ lane: "sound", thing: "s" }).ask;
    expect(again).toMatchObject({ snoozedUntil: until, snoozedBy: "agent" });
    const later = r.ask({ lane: "sound", thing: "s", snoozeUntil: at(r, 45) }).ask;
    expect(later.snoozedUntil).toBe(at(r, 45));
    r.core.answer(PERSON, { id: later.id, verdict: { kind: "not_now", minutes: 90 } });
    const kept = r.ask({ lane: "sound", thing: "s", snoozeUntil: at(r, 45) }).ask;
    expect(kept).toMatchObject({ snoozedUntil: at(r, 90), snoozedBy: "person" });

    const minutes = r.ask({ lane: "y", snoozeMinutes: 20 }).ask;
    expect(minutes.snoozedUntil).toBe(at(r, 20));
    expect(
      refusal(() => r.ask({ lane: "y", kind: "fyi", question: "Hi", snoozeMinutes: 5 })).message,
    ).toBe("An fyi never enters the window, so it cannot be put back.");
    expect(refusal(() => r.ask({ lane: "x", snoozeUntil: r.now() })).message).toContain(
      "has already passed",
    );
    r.advance(90 * 60);
    expect(windowIds(r)).toEqual([minutes.id, kept.id]);
  });
});
