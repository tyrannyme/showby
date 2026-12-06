import { describe, expect, test } from "bun:test";
import { createCore, migrate, PERSON, SCHEMA_VERSION } from "../src/index.ts";
import { memorySql, refusal, rig } from "./helpers.ts";

describe("asking", () => {
  test("A1: an ask carries a lane, a question and files, with optional choices, thing and note", () => {
    const r = rig();
    const { ask } = r.ask({
      lane: "game/main",
      question: "Which walk cycle?",
      note: "For the title screen",
      thing: "walk",
      files: [
        r.file("a.mp4", { blobMime: "video/mp4" }),
        r.file("b.mp4", { blobMime: "video/mp4" }),
      ],
      choices: [
        { label: "A", file: 0 },
        { label: "B", file: 1 },
      ],
    });
    expect(ask).toMatchObject({
      lane: "game/main",
      question: "Which walk cycle?",
      note: "For the title screen",
      thing: "walk",
      state: "open",
      place: "window",
    });
    expect(ask.files.map((f) => f.index)).toEqual([0, 1]);
    expect(ask.choices.map((c) => c.label)).toEqual(["A", "B"]);
    expect(refusal(() => r.core.ask(PERSON, { lane: "x", question: "q", files: [] })).code).toBe(
      "invalid",
    );
    expect(refusal(() => r.ask({ choices: [{ label: "A", file: 3 }] })).code).toBe("invalid");
  });

  test("A1: a file must name a registered blob", () => {
    const r = rig();
    const error = refusal(() => r.ask({ files: [{ name: "x.png", blob: "a".repeat(64) }] }));
    expect(error.code).toBe("missing_blob");
  });

  test("A3: a fifth unanswered ask from one lane is refused with lane_full", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
    const error = refusal(() => r.ask({ thing: "t4" }));
    expect(error.code).toBe("lane_full");
    expect(error.message).toContain("lane-a");
    expect(error.message).toContain("1, 2, 3, 4");
    // Another lane is unaffected.
    expect(r.ask({ lane: "lane-b", thing: "t0" }).ask.state).toBe("open");
  });

  test("A3: held and snoozed asks count against the limit; answered ones do not", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["default/lane-a"] });
    r.ask({ thing: "held" });
    r.core.putSettings(PERSON, { heldLanes: [] });
    const open = r.ask({ thing: "open" }).ask;
    r.core.answer(PERSON, { id: open.id, verdict: { kind: "not_now" } });
    r.ask({ thing: "x" });
    const last = r.ask({ thing: "y" }).ask;
    expect(refusal(() => r.ask({ thing: "z" })).code).toBe("lane_full");
    r.core.answer(PERSON, { id: last.id, verdict: { kind: "none" } });
    expect(r.ask({ thing: "z" }).ask.state).toBe("open");
  });

  test("A3: a lane's old front and waiting limits become one limit, their sum", () => {
    const sql = memorySql();
    migrate(sql, SCHEMA_VERSION - 2);
    sql.run(
      "INSERT INTO settings (id, value) VALUES (1, ?)",
      JSON.stringify({ laneFront: 1, laneWaiting: 12, windowSeconds: 900 }),
    );
    migrate(sql);
    const core = createCore({ sql, now: () => new Date() });
    const settings = core.getSettings(PERSON, undefined);
    expect(settings.laneLimit).toBe(13);
    expect(settings.windowSeconds).toBe(900);
    expect(settings).not.toHaveProperty("laneFront");
  });

  test("A3: the limit follows the settings", () => {
    const r = rig();
    r.core.putSettings(PERSON, { laneLimit: 1 });
    r.ask({ thing: "a" });
    expect(refusal(() => r.ask({ thing: "b" })).code).toBe("lane_full");
  });

  test("A4: an ask with the same thing replaces the unanswered one", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    const result = r.ask({ thing: "logo" });
    expect(result.replaced).toEqual([first.id]);
    expect(result.ask.replaces).toBe(first.id);
    const old = r.core.getAsk(PERSON, { id: first.id }).ask;
    expect(old.state).toBe("superseded");
    expect(old.replacedBy).toBe(result.ask.id);
  });

  test("A4: an ask naming another with after replaces it", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    const result = r.ask({ after: first.id, thing: "logo-v2" });
    expect(result.replaced).toEqual([first.id]);
    expect(result.warnings).toEqual([]);
  });

  test("A4: a held ask is replaced too", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["default/lane-*"] });
    const first = r.ask({ thing: "logo" }).ask;
    expect(first.state).toBe("held");
    const second = r.ask({ thing: "logo" });
    expect(second.replaced).toEqual([first.id]);
    expect(second.ask.state).toBe("held");
  });

  test("A4: with neither thing nor after, nothing is replaced", () => {
    const r = rig();
    r.ask({});
    const second = r.ask({});
    expect(second.replaced).toEqual([]);
    expect(r.core.listAsks(PERSON, { state: "open" }).asks).toHaveLength(2);
  });

  test("A4: a thing never replaces across lanes or an answered ask", () => {
    const r = rig();
    const other = r.ask({ lane: "lane-b", thing: "logo" }).ask;
    const answered = r.ask({ thing: "logo" }).ask;
    r.core.answer(PERSON, { id: answered.id, verdict: { kind: "none" } });
    const next = r.ask({ thing: "logo" });
    expect(next.replaced).toEqual([]);
    expect(r.core.getAsk(PERSON, { id: other.id }).ask.state).toBe("open");
  });

  test("A4: after naming an answered, missing or other-lane ask replaces nothing and warns", () => {
    const r = rig();
    const answered = r.ask({ thing: "a" }).ask;
    r.core.answer(PERSON, { id: answered.id, verdict: { kind: "none" } });
    const other = r.ask({ lane: "lane-b", thing: "b" }).ask;
    expect(r.ask({ thing: "c", after: answered.id }).warnings[0]).toContain("answered");
    expect(r.ask({ thing: "d", after: 999 }).warnings[0]).toContain("no ask 999");
    const cross = r.ask({ thing: "e", after: other.id });
    expect(cross.replaced).toEqual([]);
    expect(cross.warnings[0]).toContain("another lane");
  });

  test("A5: a lane withdraws its unanswered ask; an answered one cannot be withdrawn", () => {
    const r = rig();
    const ask = r.ask({ thing: "a" }).ask;
    expect(r.core.withdraw(PERSON, { id: ask.id }).state).toBe("withdrawn");
    expect(refusal(() => r.core.withdraw(PERSON, { id: ask.id })).code).toBe("conflict");
    expect(refusal(() => r.core.withdraw(PERSON, { id: 42 })).code).toBe("not_found");
    // A withdrawn ask frees its slot.
    for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
    expect(refusal(() => r.ask({ thing: "more" })).code).toBe("lane_full");
  });

  test("A6: twenty asks at the same moment get unique ids and no lane passes its limit", async () => {
    const r = rig();
    const lanes = ["one", "two", "three"];
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        Promise.resolve().then(() => r.ask({ lane: lanes[i % 3]!, thing: `t${i}` })),
      ),
    );
    const made = results.filter((x) => x.status === "fulfilled").map((x) => x.value.ask);
    const refused = results.filter((x) => x.status === "rejected");
    expect(new Set(made.map((a) => a.id)).size).toBe(made.length);
    expect(made).toHaveLength(12);
    expect(refused).toHaveLength(8);
    for (const lane of lanes) {
      expect(r.core.listAsks(PERSON, { lane }).asks.length).toBeLessThanOrEqual(4);
    }
  });

  test("A7: a replaced ask stays in the record and both point at each other", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    const second = r.ask({ thing: "logo" }).ask;
    const third = r.ask({ thing: "logo" }).ask;
    expect(second.id).toBeGreaterThan(first.id);
    expect(r.core.listAsks(PERSON, undefined).asks).toHaveLength(3);
    const detail = r.core.getAsk(PERSON, { id: second.id });
    expect(detail.ask).toMatchObject({
      state: "superseded",
      replaces: first.id,
      replacedBy: third.id,
    });
    expect(detail.takes).toEqual([first.id, second.id, third.id]);
    expect(r.core.getAsk(PERSON, { id: first.id }).takes).toEqual([first.id, second.id, third.id]);
  });

  test("A8: a replacement is free against the limit", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
    const replaced = r.ask({ thing: "t2" });
    expect(replaced.replaced).toHaveLength(1);
    expect(r.core.listAsks(PERSON, { state: "open" }).asks).toHaveLength(4);
  });

  test("A8: a replacement joins the back of the line", () => {
    const r = rig();
    r.core.putSettings(PERSON, { windowSeconds: 5 });
    const a = r.ask({ lane: "a", thing: "x" }).ask;
    r.advance(1);
    const b = r.ask({ lane: "b", thing: "x" }).ask;
    expect(r.core.queue(PERSON, undefined).window.map((x) => x.id)).toEqual([a.id]);
    r.advance(1);
    const a2 = r.ask({ lane: "a", thing: "x" }).ask;
    expect(a2.queuedAt > b.queuedAt).toBe(true);
    expect(r.core.queue(PERSON, undefined).window.map((x) => x.id)).toEqual([b.id]);
  });

  test("A8: a replacement keeps the not now given to the ask it replaced", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    const snoozed = r.core.answer(PERSON, {
      id: first.id,
      verdict: { kind: "not_now", minutes: 60 },
    });
    r.advance(60);
    const second = r.ask({ thing: "logo" }).ask;
    expect(second.snoozedUntil).toBe(snoozed.snoozedUntil);
    expect(second.place).toBe("snoozed");
  });

  test("A8: an expired snooze is not inherited", () => {
    const r = rig();
    const first = r.ask({ thing: "logo" }).ask;
    r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now", minutes: 1 } });
    r.advance(120);
    const second = r.ask({ thing: "logo" }).ask;
    expect(second.snoozedUntil).toBeUndefined();
    expect(second.place).toBe("window");
  });

  test("A9: an ask with no thing gets a warning", () => {
    const r = rig();
    expect(r.ask({}).warnings.join(" ")).toContain("--thing");
    expect(r.ask({ thing: "x" }).warnings).toEqual([]);
  });

  test("A9: a refusal for the lane's limit suggests naming a thing", () => {
    const r = rig();
    for (let i = 0; i < 4; i++) r.ask({});
    const error = refusal(() => r.ask({}));
    expect(error.code).toBe("lane_full");
    expect(error.hint).toContain("--thing");
  });

  test("H1: ids only grow and are never reused", () => {
    const r = rig();
    const a = r.ask({ thing: "a" }).ask;
    r.core.withdraw(PERSON, { id: a.id });
    const b = r.ask({ thing: "a" }).ask;
    expect(b.id).toBe(a.id + 1);
    expect(r.core.getAsk(PERSON, { id: a.id }).ask.state).toBe("withdrawn");
  });

  test("H4: a take's file is recorded by its blob, size and type at ask time", () => {
    const r = rig();
    const file = r.file("shot.png", { blobMime: "image/png" });
    const ask = r.ask({ files: [file] }).ask;
    expect(ask.files[0]).toMatchObject({ blob: file.blob, size: 100, mime: "image/png" });
    expect(r.core.fileBlob(ask.id, 0)).toEqual({
      blob: file.blob,
      mime: "image/png",
      name: "shot.png",
      size: 100,
    });
    expect(r.core.fileBlob(ask.id, 1)).toBeNull();
  });
});
