import { describe, expect, test } from "bun:test";
import { createCore, iconType, migrate, PERSON, SCHEMA_VERSION } from "../src/index.ts";
import { memorySql } from "./helpers.ts";

const bytes = (value: string) => new TextEncoder().encode(value);

describe("project icons in the core", () => {
  test("J9: a database from before icons gains them, and its projects have none", () => {
    const sql = memorySql();
    // Icons came two migrations before the latest; backdrops (T3) came after them.
    migrate(sql, SCHEMA_VERSION - 2);
    sql.run("INSERT INTO projects (name, paused, created_at) VALUES ('game', 0, '2026-11-01')");
    const core = createCore({ sql, now: () => new Date("2026-11-29T00:00:00.000Z") });
    core.migrate();
    const [game] = core.listProjects(PERSON, undefined).projects;
    expect(game!.name).toBe("game");
    expect(game!.icon).toBeUndefined();
    expect(game!.iconRemovedAt).toBeUndefined();

    core.registerBlob({ sha256: "a".repeat(64), size: 10, mime: "image/png" });
    const set = core.setProjectIcon(PERSON, { project: "game", blob: "a".repeat(64) });
    expect(set.icon).toEqual({
      url: "/api/projects/game/icon?v=1",
      setBy: "person",
      at: "2026-11-29T00:00:00.000Z",
    });
  });

  test("J9: an icon's address names the project safely and changes with the icon", () => {
    const sql = memorySql();
    const core = createCore({ sql, now: () => new Date() });
    core.migrate();
    core.registerBlob({ sha256: "b".repeat(64), size: 10, mime: "image/png" });
    core.registerBlob({ sha256: "c".repeat(64), size: 10, mime: "image/webp" });
    core.ask(PERSON, {
      project: "my game?#",
      lane: "main",
      question: "?",
      files: [{ name: "a.png", blob: "b".repeat(64) }],
    });
    const one = core.setProjectIcon(PERSON, { project: "my game?#", blob: "b".repeat(64) });
    expect(one.icon!.url).toStartWith("/api/projects/my%20game%3F%23/icon?v=");
    const two = core.setProjectIcon(PERSON, { project: "my game?#", blob: "c".repeat(64) });
    expect(two.icon!.url).not.toBe(one.icon!.url);
    // Setting the same icon again changes nothing.
    const again = core.setProjectIcon(PERSON, { project: "my game?#", blob: "c".repeat(64) });
    expect(again.icon!.url).toBe(two.icon!.url);
    expect(core.projectIconBlob(PERSON, "my game?#")).toMatchObject({ mime: "image/webp" });
  });

  test("J9: the type is read from the bytes alone", () => {
    expect(iconType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png",
    );
    expect(iconType(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]))).toBe("image/jpeg");
    expect(iconType(bytes("RIFF\0\0\0\0WEBPVP8L"))).toBe("image/webp");
    expect(iconType(bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(
      iconType(
        bytes('  <?xml version=\'1.0\'?>\n<!-- a -->\n<!DOCTYPE svg PUBLIC "x" "y">\n<svg>'),
      ),
    ).toBe("image/svg+xml");
    expect(iconType(bytes("RIFF\0\0\0\0WAVEfmt "))).toBeUndefined();
    expect(iconType(bytes("GIF89a"))).toBeUndefined();
    expect(iconType(bytes("<html><svg></svg></html>"))).toBeUndefined();
    expect(iconType(bytes("<p>hello</p><svg></svg>"))).toBeUndefined();
    expect(iconType(bytes('<!DOCTYPE svg [<!ENTITY x "y">]><svg/>'))).toBeUndefined();
    expect(iconType(new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0x20, 0xff, 0xfe]))).toBeUndefined();
    expect(iconType(new Uint8Array())).toBeUndefined();
  });
});
