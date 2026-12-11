import { describe, expect, test } from "bun:test";
import { backdropType, createCore, migrate, PERSON, SCHEMA_VERSION } from "../src/index.ts";
import { memorySql, refusal, rig } from "./helpers.ts";

const bytes = (value: string) => new TextEncoder().encode(value);
const sha = (c: string) => c.repeat(64);

function withPictures() {
  const r = rig();
  r.core.registerBlob({ sha256: sha("a"), size: 1000, mime: "image/png" });
  r.core.registerBlob({ sha256: sha("b"), size: 2000, mime: "image/jpeg" });
  r.core.registerBlob({ sha256: sha("c"), size: 3000, mime: "image/webp" });
  return r;
}

describe("the empty queue's backdrop in the core", () => {
  test("setting, replacing and clearing each backdrop is a row in the record, and options need a picture", () => {
    {
      const { core } = withPictures();
      expect(core.emptyPage(PERSON, undefined)).toEqual({});

      const both = core.setBackdrop(PERSON, { scheme: "both", blob: sha("a") });
      expect(both.dark).toMatchObject({
        mime: "image/png",
        size: 1000,
        fit: "cover",
        anchor: "center",
        pixels: "auto",
        scrim: null,
      });
      expect(both.dark!.url).toMatch(/^\/api\/backdrop\/dark\?v=\d+$/);
      expect(both.light).toBeUndefined();

      const light = core.setBackdrop(PERSON, {
        scheme: "light",
        blob: sha("b"),
        fit: "contain",
        anchor: "bottom-left",
        pixels: "smooth",
        scrim: 0.4,
      });
      expect(light.light).toMatchObject({ mime: "image/jpeg", fit: "contain", scrim: 0.4 });
      expect(light.dark!.url).toBe(both.dark!.url);

      const replaced = core.setBackdrop(PERSON, { scheme: "dark", blob: sha("c") });
      expect(replaced.dark!.url).not.toBe(both.dark!.url);
      expect(replaced.dark!.mime).toBe("image/webp");

      // Options alone change the current picture and its address.
      const tuned = core.setBackdrop(PERSON, { scheme: "dark", pixels: "crisp" });
      expect(tuned.dark).toMatchObject({ mime: "image/webp", pixels: "crisp", fit: "cover" });
      expect(tuned.dark!.url).not.toBe(replaced.dark!.url);

      expect(core.clearBackdrop(PERSON, { scheme: "light" }).light).toBeUndefined();
      expect(core.clearBackdrop(PERSON, { scheme: "both" })).toEqual({});
      expect(core.backdropBlob("dark")).toBeNull();

      // "both" over a separate light picture makes one picture serve both.
      core.setBackdrop(PERSON, { scheme: "light", blob: sha("b") });
      const one = core.setBackdrop(PERSON, { scheme: "both", blob: sha("a") });
      expect(one.light).toBeUndefined();

      const events = core
        .events(PERSON, undefined)
        .events.filter((event) => event.type === "empty.changed");
      expect(events.length).toBe(9);
      // Nothing is deleted: every picture's bytes are still in the record.
      for (const c of ["a", "b", "c"]) expect(core.getBlob(sha(c))).not.toBeNull();
    }
    {
      const { core } = withPictures();
      const refused = refusal(() => core.setBackdrop(PERSON, { scheme: "dark", scrim: 0.5 }));
      expect(refused.code).toBe("not_found");
      expect(refused.hint).toContain("showby backdrop set");
    }
  });

  test("only the person sets or clears it; an ask-only token is refused", () => {
    const { core } = withPictures();
    const agent = { scopes: ["ask"] as const };
    for (const fn of [
      () => core.setBackdrop({ scopes: [...agent.scopes] }, { scheme: "both", blob: sha("a") }),
      () => core.clearBackdrop({ scopes: [...agent.scopes] }, { scheme: "both" }),
      () => core.setEmptyWords({ scopes: [...agent.scopes] }, { headline: "Hi" }),
    ]) {
      expect(refusal(fn).code).toBe("forbidden");
    }
    expect(refusal(() => core.emptyPage({ scopes: ["ask"] }, undefined)).code).toBe("forbidden");
    expect(core.emptyPage({ scopes: ["watch"] }, undefined)).toEqual({});
  });

  test("the person's words replace the built-in ones until cleared, and the last answers come latest first", () => {
    {
      const { core } = withPictures();
      expect(core.setEmptyWords(PERSON, { headline: "  All quiet.  " })).toEqual({
        headline: "All quiet.",
      });
      expect(core.setEmptyWords(PERSON, { line: "Go for a walk." })).toEqual({
        headline: "All quiet.",
        line: "Go for a walk.",
      });
      expect(core.setEmptyWords(PERSON, { headline: "" })).toEqual({ line: "Go for a walk." });
      expect(core.setEmptyWords(PERSON, { line: null })).toEqual({});
      expect(refusal(() => core.setEmptyWords(PERSON, { headline: "a\nb" })).code).toBe("invalid");
      expect(refusal(() => core.setEmptyWords(PERSON, { headline: "x".repeat(81) })).code).toBe(
        "invalid",
      );
    }
    {
      const r = rig();
      const first = r.ask({ lane: "a", choices: [{ label: "Yes" }, { label: "No" }] }).ask;
      const second = r.ask({ lane: "b" }).ask;
      const third = r.ask({ lane: "c" }).ask;
      r.core.answer(PERSON, { id: second.id, verdict: { kind: "text", text: "Fine" } });
      r.advance(10);
      r.core.answer(PERSON, { id: first.id, verdict: { kind: "choice", choice: 0 } });
      r.advance(10);
      r.core.answer(PERSON, { id: third.id, verdict: { kind: "not_now" } });
      const asks = r.core.lastAnswers(PERSON, undefined).asks;
      expect(asks.map((ask) => ask.id)).toEqual([first.id, second.id]);
      expect(asks[0]!.verdict!.answer).toEqual({ kind: "choice", choice: 0 });
      expect(r.core.lastAnswers(PERSON, { limit: 1 }).asks.length).toBe(1);
    }
  });

  test("an old database gains backdrops with none set, and a type is read from the bytes, never SVG", () => {
    {
      const sql = memorySql();
      migrate(sql, SCHEMA_VERSION - 2);
      sql.run("INSERT INTO projects (name, paused, created_at) VALUES ('game', 0, '2026-11-01')");
      const core = createCore({ sql, now: () => new Date("2026-11-29T00:00:00.000Z") });
      core.migrate();
      expect(core.emptyPage(PERSON, undefined)).toEqual({});
      core.registerBlob({ sha256: sha("d"), size: 10, mime: "image/gif" });
      expect(core.setBackdrop(PERSON, { scheme: "dark", blob: sha("d") }).dark!.url).toBe(
        "/api/backdrop/dark?v=1",
      );
    }
    expect(backdropType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png",
    );
    expect(backdropType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(backdropType(bytes("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(backdropType(bytes("GIF89a\x01\x00"))).toBe("image/gif");
    expect(backdropType(bytes("GIF87a\x01\x00"))).toBe("image/gif");
    expect(backdropType(bytes("\0\0\0\x1cftypavif\0\0\0\0avifmif1"))).toBe("image/avif");
    expect(backdropType(bytes("\0\0\0\x1cftypmif1\0\0\0\0mif1avif"))).toBe("image/avif");
    expect(backdropType(bytes("\0\0\0\x18ftypisom\0\0\0\0isommp41"))).toBeUndefined();
    expect(backdropType(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
    expect(backdropType(bytes("RIFF\0\0\0\0WAVEfmt "))).toBeUndefined();
    expect(backdropType(new Uint8Array())).toBeUndefined();
  });
});
