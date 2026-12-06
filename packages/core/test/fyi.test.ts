import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("fyis", () => {
  test("F1: an fyi is unseen, out of the window, and needs no file", () => {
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
  });

  test("F1: fyis do not count against the lane's limit and write no letter", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `ask-${i}` });
    for (let i = 0; i < 6; i++) r.ask({ kind: "fyi", question: `Step ${i} done.`, files: [] });
    expect(refusal(() => r.ask({ thing: "fifth" })).code).toBe("lane_full");
    r.core.seeFyis(PERSON, undefined);
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toEqual([]);
  });

  test("F1: an fyi cannot be answered, and its lane can withdraw it while unseen", () => {
    const r = rig();
    const { ask } = r.ask({ kind: "fyi", question: "Deployed.", files: [] });
    const error = refusal(() =>
      r.core.answer(PERSON, { id: ask.id, verdict: { kind: "text", text: "ok" } }),
    );
    expect(error.code).toBe("conflict");
    expect(error.message).toContain("fyi");
    expect(r.core.withdraw(PERSON, { id: ask.id }).state).toBe("withdrawn");
  });

  test("F1: an fyi takes files, but no note and no choices", () => {
    const r = rig();
    const { ask } = r.ask({ kind: "fyi", question: "Level 3 is blocked out." });
    expect(ask.files).toHaveLength(1);
    expect(refusal(() => r.ask({ kind: "fyi", question: "x", note: "more" })).code).toBe("invalid");
    expect(
      refusal(() => r.ask({ kind: "fyi", question: "x", choices: [{ label: "Yes" }] })).code,
    ).toBe("invalid");
  });

  test("F2: an fyi longer than 280 characters is refused", () => {
    const r = rig();
    const error = refusal(() => r.ask({ kind: "fyi", question: "x".repeat(281), files: [] }));
    expect(error.code).toBe("invalid");
    expect(error.message).toContain("281");
    expect(r.ask({ kind: "fyi", question: "x".repeat(280), files: [] }).ask.state).toBe("unseen");
  });

  test("F2: an fyi with the same thing replaces the lane's unseen one, never an ask", () => {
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

  test("F3: seeing the fyis marks them seen, up to an id when given", () => {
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
  });

  test("F3: the record lists only fyis, or only asks, when asked", () => {
    const r = rig();
    r.ask({ thing: "one" });
    r.ask({ kind: "fyi", question: "Done.", files: [] });
    expect(r.core.listAsks(PERSON, { kind: "fyi" }).asks.map((ask) => ask.kind)).toEqual(["fyi"]);
    expect(r.core.listAsks(PERSON, { kind: "ask" }).asks.map((ask) => ask.kind)).toEqual(["ask"]);
  });
});

describe("asking in words", () => {
  test("A10: an ask with choices needs no file, and costs what a picture does", () => {
    const r = rig();
    const { ask } = r.ask({
      question: "Ship it today?",
      files: [],
      choices: [{ label: "Yes" }, { label: "No" }],
      thing: "ship",
    });
    expect(ask).toMatchObject({ state: "open", place: "window", files: [], price: 5 });
  });

  test("A10: an ask with neither files nor choices is refused with the ways out", () => {
    const r = rig();
    const error = refusal(() => r.ask({ question: "Thoughts?", files: [] }));
    expect(error.code).toBe("invalid");
    expect(error.hint).toContain("--choice");
    expect(error.hint).toContain("showby fyi");
  });

  test("A3: the lane limit's refusal says the person can raise it", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
    expect(refusal(() => r.ask({ thing: "t9" })).hint).toContain("settings set laneLimit");
  });

  test("A5: withdrawing a returned ask says it needs nothing more", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["default/lane-a"] });
    const { ask } = r.ask({ thing: "x" });
    r.core.return(PERSON, { id: ask.id, reason: "Too dark" });
    const error = refusal(() => r.core.withdraw(PERSON, { id: ask.id }));
    expect(error.message).toContain("nothing to withdraw");
    expect(error.hint).toContain("same --thing");
  });
});
