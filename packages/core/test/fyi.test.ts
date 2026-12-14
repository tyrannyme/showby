import { describe, expect, test } from "bun:test";
import { badgeCount } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("fyis", () => {
  test("an fyi is unseen, out of the window, free against the limit, never answered, and withdrawable while unseen", () => {
    {
      const r = rig();
      const { ask, warnings } = r.ask({
        kind: "fyi",
        question: "Merged the title screen.",
        files: [],
      });
      expect(ask).toMatchObject({ kind: "fyi", state: "unseen", price: 0, files: [] });
      expect(ask.place).toBeUndefined();
      expect(warnings).toEqual([]);
      const queue = r.core.queue(PERSON, undefined);
      expect(queue.window).toEqual([]);
      expect(queue.fyi).toBe(1);
    }
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ thing: `ask-${i}` });
      for (let i = 0; i < 6; i++) r.ask({ kind: "fyi", question: `Step ${i} done.`, files: [] });
      expect(refusal(() => r.ask({ thing: "fifth" })).code).toBe("lane_full");
      r.core.seeFyis(PERSON, undefined);
      expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toEqual([]);
    }
    {
      const r = rig();
      const { ask } = r.ask({ kind: "fyi", question: "Deployed.", files: [] });
      const error = refusal(() =>
        r.core.answer(PERSON, { id: ask.id, verdict: { kind: "text", text: "ok" } }),
      );
      expect(error.code).toBe("conflict");
      expect(error.message).toContain("fyi");
      expect(r.core.withdraw(PERSON, { id: ask.id }).state).toBe("withdrawn");
    }
  });

  test("an fyi never counts on a badge: not in front, not waiting, not quick, never held", () => {
    const r = rig();
    // A held lane holds asks; an fyi there stays unseen all the same.
    r.core.putSettings(PERSON, { heldLanes: ["*"] });
    for (let i = 0; i < 3; i++) r.ask({ kind: "fyi", question: `Step ${i} done.`, files: [] });
    const queue = r.core.queue(PERSON, undefined);
    const counts = {
      window: queue.window.length,
      waiting: queue.waiting.count,
      held: queue.held,
      quick: queue.quick,
    };
    expect(queue.fyi).toBe(3);
    expect(counts).toEqual({ window: 0, waiting: 0, held: 0, quick: 0 });
    expect(badgeCount(["answer", "review", "watch"], counts)).toBe(0);
    expect(badgeCount(["review", "watch"], counts)).toBe(0);
  });

  test("an fyi takes files but no note, no choices and no more than 280 characters", () => {
    {
      const r = rig();
      const { ask } = r.ask({ kind: "fyi", question: "Level 3 is blocked out." });
      expect(ask.files).toHaveLength(1);
      expect(refusal(() => r.ask({ kind: "fyi", question: "x", note: "more" })).code).toBe(
        "invalid",
      );
      expect(
        refusal(() => r.ask({ kind: "fyi", question: "x", choices: [{ label: "Yes" }] })).code,
      ).toBe("invalid");
    }
    {
      const r = rig();
      const error = refusal(() => r.ask({ kind: "fyi", question: "x".repeat(281), files: [] }));
      expect(error.code).toBe("invalid");
      expect(error.message).toContain("281");
      expect(r.ask({ kind: "fyi", question: "x".repeat(280), files: [] }).ask.state).toBe("unseen");
    }
  });

  test("an fyi with the same thing replaces the lane's unseen one, never an ask", () => {
    const r = rig();
    const asked = r.ask({ thing: "deploy" }).ask;
    const first = r.ask({ kind: "fyi", question: "Deploying.", thing: "deploy", files: [] }).ask;
    const second = r.ask({ kind: "fyi", question: "Deployed.", thing: "deploy", files: [] });
    expect(second.replaced).toEqual([first.id]);
    expect(second.ask.replaces).toBe(first.id);
    expect(r.core.getAsk(PERSON, { id: first.id }).ask.state).toBe("superseded");
    expect(r.core.getAsk(PERSON, { id: asked.id }).ask.state).toBe("open");
    // A seen fyi is the record; a new one about the same thing stands beside it.
    r.core.seeFyis(PERSON, undefined);
    const third = r.ask({ kind: "fyi", question: "Rolled back.", thing: "deploy", files: [] });
    expect(third.replaced).toEqual([]);
  });

  test("seeing the fyis marks them seen, up to an id when given, and the record lists them apart", () => {
    {
      const r = rig();
      const a = r.ask({ kind: "fyi", question: "One.", files: [] }).ask;
      const b = r.ask({ kind: "fyi", question: "Two.", files: [] }).ask;
      expect(r.core.seeFyis(PERSON, { through: a.id }).seen).toBe(1);
      expect(r.core.getAsk(PERSON, { id: a.id }).ask.state).toBe("seen");
      expect(r.core.getAsk(PERSON, { id: b.id }).ask.state).toBe("unseen");
      expect(r.core.queue(PERSON, undefined).fyi).toBe(1);
      expect(r.core.seeFyis(PERSON, undefined).seen).toBe(1);
      expect(r.core.queue(PERSON, undefined).fyi).toBe(0);
      const history = r.core.getAsk(PERSON, { id: b.id }).history.map((entry) => entry.type);
      expect(history).toEqual(["ask.created", "ask.seen"]);
    }
    {
      const r = rig();
      const a = r.ask({ kind: "fyi", question: "One.", files: [] }).ask;
      const b = r.ask({ kind: "fyi", question: "Two.", files: [], lane: "lane-b" }).ask;
      expect(r.core.seeFyis(PERSON, { project: a.project, lane: "lane-b" }).seen).toBe(1);
      expect(r.core.getAsk(PERSON, { id: a.id }).ask.state).toBe("unseen");
      expect(r.core.getAsk(PERSON, { id: b.id }).ask.state).toBe("seen");
    }
    {
      const r = rig();
      r.ask({ thing: "one" });
      r.ask({ kind: "fyi", question: "Done.", files: [] });
      expect(r.core.listAsks(PERSON, { kind: "fyi" }).asks.map((ask) => ask.kind)).toEqual(["fyi"]);
      expect(r.core.listAsks(PERSON, { kind: "ask" }).asks.map((ask) => ask.kind)).toEqual(["ask"]);
    }
  });
});

describe("asking in words", () => {
  test("an ask with choices needs no file and costs a picture; one with neither is refused with the ways out", () => {
    {
      const r = rig();
      const { ask } = r.ask({
        question: "Ship it today?",
        files: [],
        choices: [{ label: "Yes" }, { label: "No" }],
        thing: "ship",
      });
      expect(ask).toMatchObject({ state: "open", place: "window", files: [], price: 5 });
    }
    {
      const r = rig();
      const error = refusal(() => r.ask({ question: "Thoughts?", files: [] }));
      expect(error.code).toBe("invalid");
      expect(error.hint).toContain("--choice");
      expect(error.hint).toContain("showby fyi");
    }
  });

  test("refusals and hints say what to do next", () => {
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
      expect(refusal(() => r.ask({ thing: "t9" })).hint).toContain("settings set laneLimit");
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["default/lane-a"] });
      const { ask } = r.ask({ thing: "x" });
      r.core.return(PERSON, { id: ask.id, reason: "Too dark" });
      const error = refusal(() => r.core.withdraw(PERSON, { id: ask.id }));
      expect(error.message).toContain("nothing to withdraw");
      expect(error.hint).toContain("same --thing");
    }
  });
});
