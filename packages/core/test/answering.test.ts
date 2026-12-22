import { describe, expect, test } from "bun:test";
import type { PluginManifest } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig, type Rig } from "./helpers.ts";

function withChoices(r: Rig) {
  return r.ask({
    thing: "logo",
    files: [r.file("a.png", { blobMime: "image/png" }), r.file("b.png", { blobMime: "image/png" })],
    choices: [
      { label: "Round", file: 0 },
      { label: "Square", file: 1, description: "Fits the favicon" },
    ],
  }).ask;
}

const REVIEW: PluginManifest = {
  id: "review",
  name: "Review",
  version: "1.0.0",
  controls: [
    { id: "stars", name: "Stars", answers: true },
    { id: "zoom", name: "Zoom" },
  ],
};

describe("answering", () => {
  test("a choice, none and text are answers that write letters, a choice with its label and description", () => {
    {
      const r = rig();
      const ask = withChoices(r);
      const answered = r.core.answer(PERSON, {
        id: ask.id,
        verdict: { kind: "choice", choice: 1, text: "But thinner" },
      });
      expect(answered.state).toBe("answered");
      expect(answered.verdict?.answer).toEqual({ kind: "choice", choice: 1, text: "But thinner" });
      const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
      expect(letter).toMatchObject({
        askId: ask.id,
        kind: "verdict",
        choiceLabel: "Square",
        choiceDescription: "Fits the favicon",
        question: ask.question,
        thing: "logo",
      });
      expect(letter!.verdict?.id).toBe(answered.verdict!.id);
    }
    {
      const r = rig();
      const a = r.ask({ thing: "a" }).ask;
      const b = r.ask({ thing: "b" }).ask;
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "none", text: "Neither works" } });
      r.core.answer(PERSON, { id: b.id, verdict: { kind: "text", text: "Make it brighter" } });
      const letters = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
      expect(letters.map((l) => l.verdict?.answer.kind)).toEqual(["none", "text"]);
      expect(letters[0]!.choiceLabel).toBeUndefined();
    }
  });

  test("not now puts the ask back for at most a year, is not an answer and writes no letter", () => {
    {
      const r = rig();
      const a = r.ask({}).ask;
      const snoozed = r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now" } });
      expect(snoozed).toMatchObject({ state: "open", place: "snoozed" });
      expect(Date.parse(snoozed.snoozedUntil!) - Date.parse(r.now())).toBe(30 * 60_000);
      const custom = r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now", minutes: 5 } });
      expect(Date.parse(custom.snoozedUntil!) - Date.parse(r.now())).toBe(5 * 60_000);
      expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toEqual([]);
      // A snoozed ask can still be answered.
      expect(
        r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } }).snoozedUntil,
      ).toBeUndefined();
    }
    {
      const r = rig();
      const a = r.ask({}).ask;
      for (const minutes of [1e12, Number.MAX_VALUE, 365 * 24 * 60 + 1]) {
        const error = refusal(() =>
          r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now", minutes } }),
        );
        expect(error.code).toBe("invalid");
      }
      const year = 365 * 24 * 60 * 60_000;
      const longest = r.core.answer(PERSON, {
        id: a.id,
        verdict: { kind: "not_now", minutes: 365 * 24 * 60 },
      });
      expect(Date.parse(longest.snoozedUntil!) - Date.parse(r.now())).toBe(year);

      // A setting stored before the bound existed is held to a year too.
      r.sql.run(
        "INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value",
        JSON.stringify({ notNowMinutes: 1e300 }),
      );
      const b = r.ask({ thing: "b" }).ask;
      const snoozed = r.core.answer(PERSON, { id: b.id, verdict: { kind: "not_now" } });
      expect(snoozed.place).toBe("snoozed");
      expect(Date.parse(snoozed.snoozedUntil!) - Date.parse(r.now())).toBe(year);
      r.advance(60);
      expect(r.core.queue(PERSON, undefined).window.map((ask) => ask.id)).not.toContain(b.id);
    }
  });

  test("a verdict on anything but an open ask, or a missing choice, is refused", () => {
    {
      const r = rig();
      const ask = withChoices(r);
      expect(
        refusal(() => r.core.answer(PERSON, { id: ask.id, verdict: { kind: "choice", choice: 2 } }))
          .code,
      ).toBe("invalid");
      const plain = r.ask({ thing: "plain" }).ask;
      const error = refusal(() =>
        r.core.answer(PERSON, { id: plain.id, verdict: { kind: "choice", choice: 0 } }),
      );
      expect(error.message).toContain("no choices");
      expect(refusal(() => r.core.answer(PERSON, { id: 99, verdict: { kind: "none" } })).code).toBe(
        "not_found",
      );
    }
    {
      const r = rig();
      const a = r.ask({}).ask;
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } });
      expect(
        refusal(() => r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } })).code,
      ).toBe("conflict");
      expect(r.core.getAsk(PERSON, { id: a.id }).verdicts).toHaveLength(1);
    }
    {
      const r = rig();
      const first = r.ask({ thing: "logo" }).ask;
      const second = r.ask({ thing: "logo" }).ask;
      for (const verdict of [{ kind: "none" as const }, { kind: "not_now" as const }]) {
        const error = refusal(() => r.core.answer(PERSON, { id: first.id, verdict }));
        expect(error.code).toBe("superseded");
        expect(error.replacedBy).toBe(second.id);
      }
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["default/lane-a"] });
      const held = r.ask({ thing: "h" }).ask;
      const returned = r.ask({ thing: "r" }).ask;
      r.core.return(PERSON, { id: returned.id, reason: "Broken frames" });
      r.core.putSettings(PERSON, { heldLanes: [] });
      const withdrawn = r.ask({ thing: "w" }).ask;
      r.core.withdraw(PERSON, { id: withdrawn.id });
      for (const id of [held.id, returned.id, withdrawn.id]) {
        expect(refusal(() => r.core.answer(PERSON, { id, verdict: { kind: "none" } })).code).toBe(
          "conflict",
        );
      }
    }
  });

  test("a custom verdict through an enabled plugin's answering control reaches the lane", () => {
    const r = rig();
    r.core.putPlugin(PERSON, { manifest: REVIEW, files: [] });
    const a = r.ask({}).ask;
    const verdict = { kind: "custom" as const, control: "review/stars", value: 4, text: "Good" };
    // Not enabled yet.
    expect(refusal(() => r.core.answer(PERSON, { id: a.id, verdict })).code).toBe("invalid");
    r.core.setPluginEnabled(PERSON, { id: "review", enabled: true });
    // A control that does not answer, an unknown control, and no plugin id.
    for (const control of ["review/zoom", "review/nope", "stars"]) {
      expect(
        refusal(() => r.core.answer(PERSON, { id: a.id, verdict: { ...verdict, control } })).code,
      ).toBe("invalid");
    }
    expect(r.core.answer(PERSON, { id: a.id, verdict }).state).toBe("answered");
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.verdict?.answer).toEqual(verdict);
  });
});

describe("answers back", () => {
  test("the inbox and the record trim a lane and project as asking does", () => {
    const r = rig();
    const ask = r.ask({ project: " game ", lane: " main " }).ask;
    expect([ask.project, ask.lane]).toEqual(["game", "main"]);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
    const inbox = r.core.inbox(PERSON, { project: " game ", lane: " main " });
    expect(inbox.letters.map((l) => l.askId)).toEqual([ask.id]);
    const listed = r.core.listAsks(PERSON, { project: " game ", lane: " main " });
    expect(listed.asks.map((a) => a.id)).toEqual([ask.id]);
    expect(refusal(() => r.core.inbox(PERSON, { lane: "  " })).code).toBe("invalid");
  });

  test("a lane reads its inbox, for one ask too, until it acks, and acking twice counts once", () => {
    {
      const r = rig();
      const a = r.ask({ thing: "a" }).ask;
      const b = r.ask({ thing: "b" }).ask;
      r.ask({ lane: "other" });
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } });
      r.core.answer(PERSON, { id: b.id, verdict: { kind: "none" } });
      expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters.map((l) => l.askId)).toEqual([
        a.id,
        b.id,
      ]);
      expect(
        r.core.inbox(PERSON, { lane: "lane-a", ask: b.id }).letters.map((l) => l.askId),
      ).toEqual([b.id]);
      expect(r.core.inbox(PERSON, { lane: "other", wait: 30 }).letters).toEqual([]);
    }
    {
      const r = rig();
      const a = r.ask({}).ask;
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } });
      const first = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
      const again = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
      expect(again).toEqual(first);
      const ids = first.map((l) => l.id);
      expect(r.core.ack(PERSON, { ids })).toEqual({ acked: 1 });
      expect(r.core.ack(PERSON, { ids: [...ids, 404] })).toEqual({ acked: 0 });
      expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toEqual([]);
    }
  });

  test("the inbox names what its lane read in the last day, latest first", () => {
    const r = rig();
    const read = (lane: string) => {
      const { ask } = r.ask({ lane, thing: `t${r.now()}` });
      r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
      const { letters } = r.core.inbox(PERSON, { lane });
      r.core.ack(PERSON, { ids: letters.map((l) => l.id) });
      return { askId: ask.id, readAt: r.now() };
    };
    const old = read("lane-a");
    expect(r.core.inbox(PERSON, { lane: "lane-a" })).toEqual({ letters: [], read: [old] });
    r.advance(23 * 3600);
    const late = read("lane-a");
    read("lane-b");
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).read).toEqual([late, old]);
    expect(r.core.inbox(PERSON, { lane: "lane-a", ask: old.askId })).toEqual({ letters: [] });
    r.advance(2 * 3600);
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).read).toEqual([late]);
    r.advance(24 * 3600);
    expect(r.core.inbox(PERSON, { lane: "lane-a" })).toEqual({ letters: [] });
  });
});
