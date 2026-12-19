import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCore } from "@showby/core";
import { createClient } from "@showby/protocol";
import { createApp } from "@showby/server";
import { diskBlobs } from "../src/host/blobs.ts";
import { openSql } from "../src/host/sql.ts";
import { harness, tempDir } from "./helpers.ts";

/** The command line against a real Showby on this machine, in memory. */
function local() {
  const dir = tempDir();
  const core = createCore({ sql: openSql(":memory:"), now: () => new Date() });
  core.migrate();
  const app = createApp({
    core,
    blobs: diskBlobs(dir),
    host: "local",
    version: "test",
    open: true,
  });
  const client = createClient({
    baseUrl: "http://127.0.0.1:4747",
    fetch: ((input: string, init?: RequestInit) =>
      app.fetch(new Request(input, init))) as typeof fetch,
  });
  const lane = (name: string) =>
    harness(client, { env: { SHOWBY_PROJECT: "game", SHOWBY_LANE: name } });
  return { core, lane };
}

describe("showby map", () => {
  test("an agent adds, links, frames and reads a map, as its own lane", async () => {
    const { lane } = local();
    const art = lane("art");
    expect(await art.run(["map", "frame", "boss", "Attacks"])).toBe(0);
    expect(await art.run(["map", "add", "boss", "Phase 1: a slam", "--frame", "Attacks"])).toBe(0);
    expect(await art.run(["map", "add", "boss", "Phase 2: a charge", "--link", "#2"])).toBe(0);
    expect(art.out()).toMatch(
      /added note #3 in "Attacks", right of #2, at [\d,]+, 196×\d+, linked → #2/,
    );
    expect(await art.run(["map", "show", "game/boss"])).toBe(0);
    const shown = art.out().slice(art.out().indexOf("game/boss:"));
    expect(shown).toContain('Frame #1 "Attacks", blue, 2 notes');
    expect(shown).toContain("#3   Phase 2: a charge");
    expect(shown).toContain("by game/art · right of #2 · linked → #2");
  });

  test("an edit to a note another lane changed since this one read the map is refused, exit 2", async () => {
    const { lane } = local();
    const [art, audio] = [lane("art"), lane("audio")];
    expect(await art.run(["map", "add", "boss", "Drums"])).toBe(0);
    expect(await art.run(["map", "show", "boss"])).toBe(0);
    expect(await audio.run(["map", "edit", "boss", "1", "Drums per phase"])).toBe(0);
    expect(await art.run(["map", "remove", "boss", "1"])).toBe(2);
    expect(art.err()).toContain("#1 was changed by game/audio after you read the map");
    // Adding never conflicts; read again, and the edit goes through.
    expect(await art.run(["map", "add", "boss", "Choir"])).toBe(0);
    expect(await art.run(["map", "show", "boss"])).toBe(0);
    expect(await art.run(["map", "remove", "boss", "1"])).toBe(0);
  });

  test("a read survives a rename, so a stale edit under the new name is still refused", async () => {
    const { lane } = local();
    const [art, audio] = [lane("art"), lane("audio")];
    expect(await art.run(["map", "add", "boss", "Drums"])).toBe(0);
    expect(await art.run(["map", "show", "boss"])).toBe(0);
    expect(art.out()).toContain("On the page: http://127.0.0.1:4747/maps/game/boss");
    expect(await audio.run(["map", "edit", "boss", "1", "Drums per phase"])).toBe(0);
    expect(await audio.run(["map", "rename", "boss", "boss-fight"])).toBe(0);
    expect(await art.run(["map", "remove", "boss-fight", "1"])).toBe(2);
    expect(art.err()).toContain("#1 was changed by game/audio after you read the map");
  });

  test("an agent saves a map's pictures to open them, and sees their captions", async () => {
    const { lane } = local();
    const art = lane("art");
    const png =
      "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f49444154789c63f8cfc0c0c0f01f00070001ff7e08b1d00000000049454e44ae426082";
    writeFileSync(join(art.ctx.cwd, "dusk.png"), Buffer.from(png, "hex"));
    expect(await art.run(["map", "add", "boss", "--file", "dusk.png", "The pit at dusk"])).toBe(0);
    expect(await art.run(["map", "add", "boss", "Words"])).toBe(0);
    expect(await art.run(["map", "show", "boss"])).toBe(0);
    expect(art.out()).toContain("picture dusk.png: The pit at dusk");
    expect(art.out()).toContain("showby map files game/boss [<id>...]");
    expect(await art.run(["map", "files", "boss", "2"])).toBe(2);
    const out = join(art.ctx.cwd, "saved");
    expect(await art.run(["map", "files", "boss", "--out", "saved"])).toBe(0);
    expect(art.out()).toContain(`#1: ${join(out, "dusk.png")}`);
    expect(readFileSync(join(out, "dusk.png")).toString("hex")).toBe(png);
  });

  test("several edits from a file are one change: all or none", async () => {
    const { lane, core } = local();
    const art = lane("art");
    const file = join(art.ctx.cwd, "edits.json");
    writeFileSync(
      file,
      JSON.stringify([
        { op: "add", ref: "a", text: "One" },
        { op: "add", text: "Two", link: ["a"] },
        { op: "link", from: "a", to: 99 },
      ]),
    );
    expect(await art.run(["map", "apply", "boss", file])).toBe(1);
    expect(art.err()).toContain("There is no #99 on game/boss.");
    expect(core.listMaps({ scopes: ["watch"] }, undefined).maps).toEqual([]);
    writeFileSync(
      file,
      JSON.stringify([
        { op: "add", ref: "a", text: "One" },
        { op: "add", text: "Two", link: ["a"] },
      ]),
    );
    expect(await art.run(["map", "apply", "boss", file])).toBe(0);
    expect(art.out()).toMatch(/added note #2 in no frame.*linked → #1\n/);
    // A place given by hand may land on another note: Showby says so.
    expect(await art.run(["map", "move", "boss", "2", "--at", "0,0"])).toBe(0);
    expect(art.err()).toContain("Notes #1 and #2 overlap.");
  });
});
