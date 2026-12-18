import { describe, expect, test } from "bun:test";
import { createCore, migrate, PERSON } from "../src/index.ts";
import { memorySql, refusal, rig } from "./helpers.ts";

describe("asking", () => {
  test("an ask records its lane, question, choices, and files by an uploaded blob", () => {
    {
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
      const long = { label: "A", description: "x".repeat(121) };
      expect(refusal(() => r.ask({ choices: [long] })).message).toContain("at most 120");
    }
    {
      const r = rig();
      const error = refusal(() => r.ask({ files: [{ name: "x.png", blob: "a".repeat(64) }] }));
      expect(error.code).toBe("missing_blob");
    }
    {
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
    }
  });

  test("a clip may carry a poster: an uploaded still, small and of a picture type; nothing else may", () => {
    const r = rig();
    const still = r.file("still.jpg", { blobMime: "image/jpeg" }).blob;
    const clip = (poster: string) => r.file("take.mp4", { blobMime: "video/mp4", poster });
    const { ask } = r.ask({ files: [clip(still), r.file("plain.mp4", { blobMime: "video/mp4" })] });
    expect(ask.files.map((file) => file.poster)).toEqual([still, undefined]);
    expect(r.core.posterBlob(ask.id, 0)).toEqual({ blob: still, mime: "image/jpeg", size: 100 });
    expect(r.core.posterBlob(ask.id, 1)).toBeNull();
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.files[0]!.poster).toBe(still);

    expect(refusal(() => r.ask({ files: [clip("b".repeat(64))] })).code).toBe("missing_blob");
    const picture = r.file("shot.png", { blobMime: "image/png", poster: still });
    expect(refusal(() => r.ask({ files: [picture] })).message).toContain(
      "only a clip has a poster",
    );
    const svg = r.file("still.svg", { blobMime: "image/svg+xml" }).blob;
    expect(refusal(() => r.ask({ files: [clip(svg)] })).code).toBe("invalid");
    const big = r.file("big.jpg", { blobMime: "image/jpeg" }).blob;
    r.core.registerBlob({ sha256: big, size: 256 * 1024 + 1, mime: "image/jpeg" });
    expect(refusal(() => r.ask({ files: [clip(big)] })).message).toContain("at most 256 KB");
  });

  test("a lane may have laneLimit unanswered asks, held and snoozed ones too; one more is lane_full", () => {
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
      const error = refusal(() => r.ask({ thing: "t4" }));
      expect(error.code).toBe("lane_full");
      expect(error.message).toContain("lane-a");
      expect(error.message).toContain("1, 2, 3, 4");
      // Another lane is unaffected.
      expect(r.ask({ lane: "lane-b", thing: "t0" }).ask.state).toBe("open");
    }
    {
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
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { laneLimit: 1 });
      r.ask({ thing: "a" });
      expect(refusal(() => r.ask({ thing: "b" })).code).toBe("lane_full");
    }
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({});
      const error = refusal(() => r.ask({}));
      expect(error.code).toBe("lane_full");
      expect(error.hint).toContain("--thing");
    }
  });

  test("a lane's old front and waiting limits become one limit, their sum", () => {
    const sql = memorySql();
    // The tenth migration made the one limit.
    migrate(sql, 10);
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

  test("an ask replaces the lane's unanswered ask with its thing or named by after, and nothing else", () => {
    {
      const r = rig();
      const first = r.ask({ thing: "logo" }).ask;
      const result = r.ask({ thing: "logo" });
      expect(result.replaced).toEqual([first.id]);
      expect(result.ask.replaces).toBe(first.id);
      const old = r.core.getAsk(PERSON, { id: first.id }).ask;
      expect(old.state).toBe("superseded");
      expect(old.replacedBy).toBe(result.ask.id);
    }
    {
      const r = rig();
      const first = r.ask({ thing: "logo" }).ask;
      const result = r.ask({ after: first.id, thing: "logo-v2" });
      expect(result.replaced).toEqual([first.id]);
      expect(result.warnings).toEqual([]);
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["default/lane-*"] });
      const first = r.ask({ thing: "logo" }).ask;
      expect(first.state).toBe("held");
      const second = r.ask({ thing: "logo" });
      expect(second.replaced).toEqual([first.id]);
      expect(second.ask.state).toBe("held");
    }
    {
      const r = rig();
      r.ask({});
      const second = r.ask({});
      expect(second.replaced).toEqual([]);
      expect(r.core.listAsks(PERSON, { state: "open" }).asks).toHaveLength(2);
    }
    {
      const r = rig();
      const other = r.ask({ lane: "lane-b", thing: "logo" }).ask;
      const answered = r.ask({ thing: "logo" }).ask;
      r.core.answer(PERSON, { id: answered.id, verdict: { kind: "none" } });
      const next = r.ask({ thing: "logo" });
      expect(next.replaced).toEqual([]);
      expect(r.core.getAsk(PERSON, { id: other.id }).ask.state).toBe("open");
    }
  });

  test("conflicting after and thing selectors leave both predecessors alone", () => {
    for (const kind of ["ask", "fyi"] as const) {
      const r = rig();
      const a = r.ask({ kind, thing: "a" }).ask;
      const b = r.ask({ kind, thing: "b" }).ask;
      const seq = r.core.lastSeq();
      const error = refusal(() => r.ask({ kind, after: a.id, thing: "b" }));
      expect(error.code).toBe("conflict");
      expect(r.core.lastSeq()).toBe(seq);
      for (const ask of [a, b])
        expect(r.core.getAsk(PERSON, { id: ask.id }).ask.state).toBe(ask.state);
      expect(r.ask({ kind, after: b.id, thing: "b" }).replaced).toEqual([b.id]);
    }
  });

  test("an after that replaces nothing, or a missing thing, warns", () => {
    {
      const r = rig();
      const answered = r.ask({ thing: "a" }).ask;
      r.core.answer(PERSON, { id: answered.id, verdict: { kind: "none" } });
      const other = r.ask({ lane: "lane-b", thing: "b" }).ask;
      expect(r.ask({ thing: "c", after: answered.id }).warnings[0]).toContain("answered");
      expect(r.ask({ thing: "d", after: 999 }).warnings[0]).toContain("no ask 999");
      const cross = r.ask({ thing: "e", after: other.id });
      expect(cross.replaced).toEqual([]);
      expect(cross.warnings[0]).toContain("another lane");
    }
    {
      const r = rig();
      expect(r.ask({}).warnings.join(" ")).toContain("--thing");
      expect(r.ask({ thing: "x" }).warnings).toEqual([]);
    }
  });

  test("a lane withdraws its unanswered ask, freeing its slot; ids only grow", () => {
    {
      const r = rig();
      const ask = r.ask({ thing: "a" }).ask;
      expect(r.core.withdraw(PERSON, { id: ask.id }).state).toBe("withdrawn");
      expect(refusal(() => r.core.withdraw(PERSON, { id: ask.id })).code).toBe("conflict");
      expect(refusal(() => r.core.withdraw(PERSON, { id: 42 })).code).toBe("not_found");
      // A withdrawn ask frees its slot.
      for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
      expect(refusal(() => r.ask({ thing: "more" })).code).toBe("lane_full");
    }
    {
      const r = rig();
      const a = r.ask({ thing: "a" }).ask;
      r.core.withdraw(PERSON, { id: a.id });
      const b = r.ask({ thing: "a" }).ask;
      expect(b.id).toBe(a.id + 1);
      expect(r.core.getAsk(PERSON, { id: a.id }).ask.state).toBe("withdrawn");
    }
  });

  test("twenty asks at the same moment get unique ids and no lane passes its limit", async () => {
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

  test("a replaced ask stays in the record and both point at each other", () => {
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

  test("a replacement is free against the limit, joins the back of the line and keeps a live not now", () => {
    {
      const r = rig();
      for (let i = 0; i < 4; i++) r.ask({ thing: `t${i}` });
      const replaced = r.ask({ thing: "t2" });
      expect(replaced.replaced).toHaveLength(1);
      expect(r.core.listAsks(PERSON, { state: "open" }).asks).toHaveLength(4);
    }
    {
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
    }
    {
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
    }
    {
      const r = rig();
      const first = r.ask({ thing: "logo" }).ask;
      r.core.answer(PERSON, { id: first.id, verdict: { kind: "not_now", minutes: 1 } });
      r.advance(120);
      const second = r.ask({ thing: "logo" }).ask;
      expect(second.snoozedUntil).toBeUndefined();
      expect(second.place).toBe("window");
    }
  });
});
