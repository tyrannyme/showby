import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ShowbyError } from "@showby/protocol";
import { anyPictureScrim } from "../src/commands/backdrop.ts";
import { fakeClient, harness } from "./helpers.ts";

const PAGE = {
  dark: {
    url: "/api/backdrop/dark?v=1",
    mime: "image/png",
    size: 2048,
    fit: "cover",
    anchor: "center",
    pixels: "auto",
    scrim: null,
    at: "2026-11-29T00:00:00.000Z",
  },
};

function me(scopes: string[]) {
  return () => ({ scopes, host: "local", open: false, version: "test" });
}

describe("showby backdrop", () => {
  test("set uploads the picture and passes the options; show and clear say what happened", async () => {
    const client = fakeClient({
      me: me(["answer", "watch"]),
      hasBlob: () => true,
      setBackdrop: () => PAGE,
      emptyPage: () => PAGE,
      clearBackdrop: () => ({}),
    });
    const h = harness(client);
    writeFileSync(join(h.ctx.cwd, "dusk.png"), "png");
    expect(
      await h.run(["backdrop", "set", "dusk.png", "--anchor", "bottom", "--pixels", "crisp"]),
    ).toBe(0);
    const set = client.calls.find((call) => call.method === "setBackdrop")!;
    expect(set.args[0]).toMatchObject({ scheme: "both", anchor: "bottom", pixels: "crisp" });
    expect((set.args[0] as { blob: string }).blob).toMatch(/^[0-9a-f]{64}$/);
    expect(h.out()).toContain("set dusk.png as the backdrop for the empty queue");
    expect(h.out()).toContain("only when nothing waits");

    expect(await h.run(["backdrop", "show"])).toBe(0);
    expect(h.out()).toContain("light  uses the dark picture");
    expect(await h.run(["backdrop", "clear", "--scheme", "dark"])).toBe(0);
    expect(h.out()).toContain("removed the dark backdrop");
  });

  test("an ask-only token is refused in plain words, before anything is uploaded; wrong options too", async () => {
    const client = fakeClient({ me: me(["ask"]) });
    const asker = harness(client);
    writeFileSync(join(asker.ctx.cwd, "dusk.png"), "png");
    expect(await asker.run(["backdrop", "set", "dusk.png"])).toBe(2);
    expect(asker.err()).toContain("The backdrop is the person's choice");
    expect(asker.err()).toContain("showby backdrop set <file>");
    expect(client.calls.map((call) => call.method)).toEqual(["me"]);

    const clearing = fakeClient({
      clearBackdrop: () => {
        throw new ShowbyError("forbidden", "This needs the answer scope.");
      },
    });
    const c = harness(clearing);
    expect(await c.run(["backdrop", "clear"])).toBe(2);
    expect(c.err()).toContain("The backdrop is the person's choice");

    // Wrong options and a faint scrim are said plainly.
    const answering = fakeClient({
      me: me(["answer"]),
      hasBlob: () => true,
      setBackdrop: () => PAGE,
    });
    const h = harness(answering);
    writeFileSync(join(h.ctx.cwd, "dusk.png"), "png");
    expect(await h.run(["backdrop", "set", "dusk.png", "--fit", "stretch"])).toBe(1);
    expect(h.err()).toContain("--fit is one of cover, contain");
    expect(await h.run(["backdrop", "set", "dusk.png", "--scrim", "2"])).toBe(1);
    expect(await h.run(["backdrop", "set", "dusk.png", "--scrim", "0.1"])).toBe(0);
    expect(h.err()).toContain("hard to read");
    expect(anyPictureScrim()).toBeGreaterThan(0.1);
  });
});
