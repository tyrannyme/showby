import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { clip, rig, type Rig } from "./helpers.ts";

function windowIds(r: Rig) {
  return r.core.queue(PERSON, undefined).window.map((a) => a.id);
}

describe("pricing", () => {
  test("Q1: each file has a price by its kind, and an ask's price is the sum", () => {
    const r = rig();
    const ask = r.ask({
      files: [
        clip(r, 12),
        r.file("still.png", { blobMime: "image/png" }),
        r.file("song.ogg", { blobMime: "audio/ogg", blobDuration: 3.5 }),
        r.file("index.html", { blobMime: "text/html; charset=utf-8" }),
        r.file("mystery.bin", { blobMime: "application/octet-stream" }),
        r.file("silent.mp4", { blobMime: "video/mp4" }),
      ],
    }).ask;
    expect(ask.files.map((f) => [f.kind, f.price])).toEqual([
      ["clip", 17],
      ["picture", 5],
      ["sound", 8.5],
      ["page", 60],
      ["file", 30],
      ["clip", 30],
    ]);
    expect(ask.price).toBe(17 + 5 + 8.5 + 60 + 30 + 30);
  });

  test("Q1: kind, mime and duration from the ask win over the blob record and the name", () => {
    const r = rig();
    const ask = r.ask({
      files: [
        r.file("x.png", { blobMime: "image/png", kind: "page" }),
        r.file("y.dat", { blobMime: "application/octet-stream", mime: "video/webm", duration: 10 }),
        r.file("z.mp3"),
        r.file("w.wav", { blobMime: "audio/wav", blobDuration: 20, duration: 2 }),
      ],
    }).ask;
    expect(ask.files[0]).toMatchObject({ kind: "page", price: 60 });
    expect(ask.files[1]).toMatchObject({ kind: "clip", mime: "video/webm", price: 15 });
    expect(ask.files[2]).toMatchObject({ kind: "sound", mime: "audio/mpeg", price: 30 });
    expect(ask.files[3]).toMatchObject({ duration: 2, price: 7 });
  });

  test("Q1: prices follow the settings", () => {
    const r = rig();
    r.core.putSettings(PERSON, {
      price: { clipExtra: 1, soundExtra: 2, picture: 3, page: 4, unknown: 9 },
    });
    const ask = r.ask({ files: [clip(r, 10), r.file("p.png", { blobMime: "image/png" })] }).ask;
    expect(ask.price).toBe(11 + 3);
  });

  test("Q1: setDuration records a clip's real length and reprices the ask", () => {
    const r = rig();
    const ask = r.ask({ files: [r.file("c.mp4", { blobMime: "video/mp4" })] }).ask;
    expect(ask.price).toBe(30);
    const after = r.core.setDuration(PERSON, { id: ask.id, index: 0, duration: 4 });
    expect(after.files[0]).toMatchObject({ duration: 4, price: 9 });
    expect(after.price).toBe(9);
  });

  test("Q1: a changed price writes ask.repriced with the old and new price; an unchanged one does not", () => {
    const r = rig();
    const ask = r.ask({ files: [r.file("c.mp4", { blobMime: "video/mp4" })] }).ask;
    const repriced = () =>
      r.core.events(PERSON, undefined).events.filter((e) => e.type === "ask.repriced");
    r.core.setDuration(PERSON, { id: ask.id, index: 0, duration: 4 });
    expect(repriced()).toEqual([
      expect.objectContaining({ askId: ask.id, lane: ask.lane, data: { from: 30, to: 9 } }),
    ]);
    r.core.setDuration(PERSON, { id: ask.id, index: 0, duration: 4 });
    expect(repriced()).toHaveLength(1);
  });

  test("X1: an enabled plugin's kind matches by extension or mime and carries its price", () => {
    const r = rig();
    r.core.putPlugin(PERSON, {
      manifest: {
        id: "models",
        name: "Models",
        version: "1.0.0",
        kinds: [
          { kind: "glb", name: "3D model", match: { ext: [".glb"], mime: ["model/*"] }, price: 45 },
        ],
      },
      files: [],
    });
    const before = r.ask({ files: [r.file("ship.glb")] }).ask;
    expect(before.files[0]).toMatchObject({ kind: "file", price: 30 });

    r.core.setPluginEnabled(PERSON, { id: "models", enabled: true });
    const ask = r.ask({
      files: [r.file("SHIP.GLB"), r.file("thing.bin", { blobMime: "model/gltf-binary" })],
    }).ask;
    expect(ask.files.map((f) => [f.kind, f.price])).toEqual([
      ["models/glb", 45],
      ["models/glb", 45],
    ]);
    // A declared kind takes the plugin's price too.
    const declared = r.ask({ files: [r.file("a.png", { kind: "models/glb" })] }).ask;
    expect(declared.files[0]!.price).toBe(45);
  });
});

describe("the window", () => {
  test("Q1: the window holds candidates while the total stays within windowSeconds", () => {
    const r = rig();
    const a = r.ask({ lane: "a", files: [clip(r, 295)] }).ask; // 300
    r.advance(1);
    const b = r.ask({ lane: "b", files: [clip(r, 295)] }).ask; // 300
    r.advance(1);
    const c = r.ask({ lane: "c", files: [clip(r, 0)] }).ask; // 5
    const q = r.core.queue(PERSON, undefined);
    expect(q.window.map((x) => x.id)).toEqual([a.id, b.id]);
    expect(q.windowPrice).toBe(600);
    expect(q.waiting).toEqual({ count: 1, price: 5 });
    expect(r.core.getAsk(PERSON, { id: c.id }).ask.place).toBe("queued");
  });

  test("Q1: the window never skips ahead to fit a cheaper ask", () => {
    const r = rig();
    const a = r.ask({ lane: "a", files: [clip(r, 395)] }).ask; // 400
    r.advance(1);
    r.ask({ lane: "b", files: [clip(r, 295)] }); // 300, does not fit
    r.advance(1);
    r.ask({ lane: "c", files: [clip(r, 5)] }); // 10, would fit, but waits
    expect(windowIds(r)).toEqual([a.id]);
  });

  test("Q1: one candidate per lane; a lane's later asks wait behind", () => {
    const r = rig();
    const a1 = r.ask({ lane: "a", thing: "1" }).ask;
    r.advance(1);
    const a2 = r.ask({ lane: "a", thing: "2" }).ask;
    r.advance(1);
    const b1 = r.ask({ lane: "b", thing: "1" }).ask;
    expect(windowIds(r)).toEqual([a1.id, b1.id]);
    expect(r.core.getAsk(PERSON, { id: a2.id }).ask.place).toBe("behind");
    r.core.answer(PERSON, { id: a1.id, verdict: { kind: "none" } });
    expect(windowIds(r)).toEqual([a2.id, b1.id].toSorted((x, y) => x - y));
  });

  test("Q2: an ask longer than the window enters an empty window alone", () => {
    const r = rig();
    const big = r.ask({ lane: "a", files: [clip(r, 900)] }).ask;
    r.advance(1);
    const small = r.ask({ lane: "b" }).ask;
    const q = r.core.queue(PERSON, undefined);
    expect(q.window.map((x) => x.id)).toEqual([big.id]);
    expect(q.windowPrice).toBe(905);
    expect(r.core.getAsk(PERSON, { id: small.id }).ask.place).toBe("queued");
  });

  test("Q2: an oversize ask waits for the window to empty", () => {
    const r = rig();
    const small = r.ask({ lane: "a" }).ask;
    r.advance(1);
    const big = r.ask({ lane: "b", files: [clip(r, 900)] }).ask;
    expect(windowIds(r)).toEqual([small.id]);
    r.core.answer(PERSON, { id: small.id, verdict: { kind: "none" } });
    expect(windowIds(r)).toEqual([big.id]);
  });

  test("Q3: oldest first by the time each joined the line", () => {
    const r = rig();
    r.core.putSettings(PERSON, { windowSeconds: 5 });
    const ids = ["c", "a", "b"].map((lane) => {
      r.advance(1);
      return r.ask({ lane }).ask.id;
    });
    for (const id of ids) {
      expect(windowIds(r)).toEqual([id]);
      r.core.answer(PERSON, { id, verdict: { kind: "none" } });
    }
  });

  test("Q3: a released ask counts from its release", () => {
    const r = rig();
    r.core.putSettings(PERSON, { windowSeconds: 5, heldLanes: ["held/*"] });
    const held = r.ask({ project: "held", lane: "x" }).ask;
    r.advance(10);
    const open = r.ask({ lane: "free" }).ask;
    r.advance(10);
    const released = r.core.release(PERSON, { id: held.id });
    expect(released.queuedAt).toBe(r.now());
    expect(released.place).toBe("queued");
    expect(windowIds(r)).toEqual([open.id]);
  });

  test("Q4: the queue reports what waits, what is snoozed and what is held", () => {
    const r = rig();
    r.core.putSettings(PERSON, { heldLanes: ["default/h"] });
    r.ask({ lane: "h" });
    const a = r.ask({ lane: "a", thing: "1", files: [clip(r, 10)] }).ask;
    r.ask({ lane: "a", thing: "2", files: [clip(r, 20)] });
    const b = r.ask({ lane: "b" }).ask;
    r.core.answer(PERSON, { id: b.id, verdict: { kind: "not_now" } });
    const q = r.core.queue(PERSON, undefined);
    expect(q.window.map((x) => x.id)).toEqual([a.id]);
    expect(q.waiting).toEqual({ count: 1, price: 25 });
    expect(q.snoozed).toBe(1);
    expect(q.held).toBe(1);
  });

  test("every open ask has a place and others have none", () => {
    const r = rig();
    const a = r.ask({ thing: "a" }).ask;
    expect(a.place).toBe("window");
    r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } });
    expect(r.core.getAsk(PERSON, { id: a.id }).ask.place).toBeUndefined();
  });

  test("a snoozed lane's next ask becomes its candidate", () => {
    const r = rig();
    const a1 = r.ask({ thing: "1" }).ask;
    r.advance(1);
    const a2 = r.ask({ thing: "2" }).ask;
    r.core.answer(PERSON, { id: a1.id, verdict: { kind: "not_now" } });
    expect(windowIds(r)).toEqual([a2.id]);
  });

  test("when a snooze ends the ask is a candidate again, queued from that time", () => {
    const r = rig();
    r.core.putSettings(PERSON, { windowSeconds: 5 });
    const a = r.ask({ lane: "a" }).ask;
    const snoozed = r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now", minutes: 10 } });
    r.advance(60);
    const b = r.ask({ lane: "b" }).ask;
    r.advance(600);
    expect(windowIds(r)).toEqual([b.id]);
    const woke = r.core.getAsk(PERSON, { id: a.id });
    expect(woke.ask.snoozedUntil).toBeUndefined();
    expect(woke.ask.queuedAt).toBe(snoozed.snoozedUntil!);
    expect(woke.ask.place).toBe("queued");
    expect(woke.history.map((h) => h.type)).toContain("ask.unsnoozed");
  });

  test("unsnooze brings a snoozed ask back now", () => {
    const r = rig();
    const a = r.ask({}).ask;
    r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now" } });
    r.advance(5);
    const back = r.core.unsnooze(PERSON, { id: a.id });
    expect(back).toMatchObject({ place: "window", queuedAt: r.now() });
    expect(back.snoozedUntil).toBeUndefined();
  });
});
