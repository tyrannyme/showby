import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { clip, rig, type Rig } from "./helpers.ts";

function windowIds(r: Rig) {
  return r.core.queue(PERSON, undefined).window.map((a) => a.id);
}

describe("file kinds", () => {
  test("each file gets its kind, with what the ask says winning over the blob and the name", () => {
    {
      const r = rig();
      const ask = r.ask({
        files: [
          clip(r, 12),
          r.file("still.png", { blobMime: "image/png" }),
          r.file("song.ogg", { blobMime: "audio/ogg", blobDuration: 3.5 }),
          r.file("index.html", { blobMime: "text/html; charset=utf-8" }),
          r.file("mystery.bin", { blobMime: "application/octet-stream" }),
        ],
      }).ask;
      expect(ask.files.map((f) => [f.kind, f.duration])).toEqual([
        ["clip", 12],
        ["picture", undefined],
        ["sound", 3.5],
        ["page", undefined],
        ["file", undefined],
      ]);
    }
    {
      const r = rig();
      const ask = r.ask({
        files: [
          r.file("x.png", { blobMime: "image/png", kind: "page" }),
          r.file("y.dat", {
            blobMime: "application/octet-stream",
            mime: "video/webm",
            duration: 10,
          }),
          r.file("z.mp3"),
          r.file("w.wav", { blobMime: "audio/wav", blobDuration: 20, duration: 2 }),
        ],
      }).ask;
      expect(ask.files[0]).toMatchObject({ kind: "page" });
      expect(ask.files[1]).toMatchObject({ kind: "clip", mime: "video/webm", duration: 10 });
      expect(ask.files[2]).toMatchObject({ kind: "sound", mime: "audio/mpeg" });
      expect(ask.files[3]).toMatchObject({ duration: 2 });
    }
  });

  test("setDuration records a real length", () => {
    const r = rig();
    const ask = r.ask({ files: [r.file("c.mp4", { blobMime: "video/mp4" })] }).ask;
    expect(ask.files[0]!.duration).toBeUndefined();
    const after = r.core.setDuration(PERSON, { id: ask.id, index: 0, duration: 4 });
    expect(after.files[0]).toMatchObject({ duration: 4 });
  });

  test("an enabled plugin's kind matches by extension or mime", () => {
    const r = rig();
    r.core.putPlugin(PERSON, {
      manifest: {
        id: "models",
        name: "Models",
        version: "1.0.0",
        kinds: [{ kind: "glb", name: "3D model", match: { ext: [".glb"], mime: ["model/*"] } }],
      },
      files: [],
    });
    const before = r.ask({ files: [r.file("ship.glb")] }).ask;
    expect(before.files[0]).toMatchObject({ kind: "file" });

    r.core.setPluginEnabled(PERSON, { id: "models", enabled: true });
    const ask = r.ask({
      files: [r.file("SHIP.GLB"), r.file("thing.bin", { blobMime: "model/gltf-binary" })],
    }).ask;
    expect(ask.files.map((f) => f.kind)).toEqual(["models/glb", "models/glb"]);
  });
});

describe("the window", () => {
  test("every open ask is in the window, however many and however long, oldest first", () => {
    const r = rig();
    const ids = ["a", "b", "c"].map((lane) => {
      r.advance(1);
      return r.ask({ lane, files: [clip(r, 900)] }).ask.id;
    });
    for (let i = 0; i < 40; i++) {
      r.advance(1);
      ids.push(r.ask({ lane: `many${i}` }).ask.id);
    }
    expect(windowIds(r)).toEqual(ids);
    for (const id of ids) expect(r.core.getAsk(PERSON, { id }).ask.place).toBe("window");
  });

  test("the line is ordered by when each ask joined it, a released one from its release", () => {
    {
      const r = rig();
      const ids = ["c", "a", "b"].map((lane) => {
        r.advance(1);
        return r.ask({ lane }).ask.id;
      });
      expect(windowIds(r)).toEqual(ids);
    }
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["held/*"] });
      const held = r.ask({ project: "held", lane: "x" }).ask;
      r.advance(10);
      const open = r.ask({ lane: "free" }).ask;
      r.advance(10);
      const released = r.core.release(PERSON, { id: held.id });
      expect(released.queuedAt).toBe(r.now());
      expect(released.place).toBe("window");
      expect(windowIds(r)).toEqual([open.id, held.id]);
    }
  });

  test("the queue reports what is snoozed and held, and every open ask has a place", () => {
    {
      const r = rig();
      r.core.putSettings(PERSON, { heldLanes: ["default/h"] });
      r.ask({ lane: "h" });
      const a = r.ask({ lane: "a", thing: "1", files: [clip(r, 10)] }).ask;
      const a2 = r.ask({ lane: "a", thing: "2", files: [clip(r, 20)] }).ask;
      const b = r.ask({ lane: "b" }).ask;
      r.core.answer(PERSON, { id: b.id, verdict: { kind: "not_now" } });
      const q = r.core.queue(PERSON, undefined);
      expect(q.window.map((x) => x.id)).toEqual([a.id, a2.id]);
      expect(q.snoozed).toBe(1);
      expect(q.held).toBe(1);
      // Kept for pages and clients older than 0.4.81, which throw without it.
      expect(q).toMatchObject({ waiting: { count: 0, price: 0 } });
    }
    {
      const r = rig();
      const a = r.ask({ thing: "a" }).ask;
      expect(a.place).toBe("window");
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "none" } });
      expect(r.core.getAsk(PERSON, { id: a.id }).ask.place).toBeUndefined();
    }
  });

  test("a snoozed ask leaves the window, and rejoins when its snooze ends or it is brought back", () => {
    {
      const r = rig();
      const a1 = r.ask({ thing: "1" }).ask;
      r.advance(1);
      const a2 = r.ask({ thing: "2" }).ask;
      r.core.answer(PERSON, { id: a1.id, verdict: { kind: "not_now" } });
      expect(windowIds(r)).toEqual([a2.id]);
    }
    {
      const r = rig();
      const a = r.ask({ lane: "a" }).ask;
      const snoozed = r.core.answer(PERSON, {
        id: a.id,
        verdict: { kind: "not_now", minutes: 10 },
      });
      r.advance(60);
      const b = r.ask({ lane: "b" }).ask;
      expect(windowIds(r)).toEqual([b.id]);
      r.advance(600);
      expect(windowIds(r)).toEqual([b.id, a.id]);
      const woke = r.core.getAsk(PERSON, { id: a.id });
      expect(woke.ask.snoozedUntil).toBeUndefined();
      expect(woke.ask.queuedAt).toBe(snoozed.snoozedUntil!);
      expect(woke.ask.place).toBe("window");
      expect(woke.history.map((h) => h.type)).toContain("ask.unsnoozed");
    }
    {
      const r = rig();
      const a = r.ask({}).ask;
      r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now" } });
      r.advance(5);
      const back = r.core.unsnooze(PERSON, { id: a.id });
      expect(back).toMatchObject({ place: "window", queuedAt: r.now() });
      expect(back.snoozedUntil).toBeUndefined();
    }
  });
});
