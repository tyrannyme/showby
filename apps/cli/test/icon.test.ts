import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AskInput, ShowbyError } from "@showby/protocol";
import { iconHint } from "../src/commands/icon.ts";
import { fakeClient, harness, makeAsk } from "./helpers.ts";

type Status = "agent" | "person" | "none" | "removed";

function askingClient(
  status: () => Status,
  extra: Record<string, (...args: never[]) => unknown> = {},
) {
  return fakeClient({
    hasBlob: () => true,
    ask: (input: AskInput) => ({
      ask: makeAsk({ project: input.project, lane: input.lane }),
      replaced: [],
      warnings: [],
      projectIcon: status(),
    }),
    ...extra,
  });
}

function picture(dir: string, name = "a.png") {
  const path = join(dir, name);
  writeFileSync(path, "png");
  return path;
}

describe("project icons on the command line", () => {
  test("J9: asking in a project with no icon suggests one on stderr, once a day, never on stdout", async () => {
    let status: Status = "none";
    const h = harness(askingClient(() => status));
    picture(h.ctx.cwd);
    const hint = iconHint("test");
    expect(hint).toBe(
      "test has no icon in the person's queue yet. Add one with: showby project icon <file> --project test",
    );

    expect(await h.run(["ask", "Which?", "a.png", "--json"])).toBe(0);
    expect(h.err()).toContain(hint);
    expect(h.out()).not.toContain("icon");
    JSON.parse(h.out());

    // Not again the same day, also not from showby try.
    expect(await h.run(["ask", "Which?", "a.png"])).toBe(0);
    expect(await h.run(["try"])).toBe(0);
    expect(h.err().split(hint)).toHaveLength(2);

    // Another project is told on its own.
    expect(await h.run(["ask", "Which?", "a.png", "--project", "my tool"])).toBe(0);
    expect(h.err()).toContain("showby project icon <file> --project 'my tool'");
    status = "agent";
    expect(await h.run(["ask", "Which?", "a.png", "--project", "other"])).toBe(0);
    expect(h.err()).not.toContain("other has no icon");
  });

  test("J9: the hint comes back after a day, and stays silent once the person removed the icon", async () => {
    let status: Status = "none";
    const h = harness(askingClient(() => status));
    picture(h.ctx.cwd);
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    writeFileSync(
      join(h.ctx.env.SHOWBY_HOME!, "icon-hints.json"),
      JSON.stringify({ "http://127.0.0.1:4747 test": yesterday }),
    );
    expect(await h.run(["ask", "Which?", "a.png"])).toBe(0);
    expect(h.err()).toContain(iconHint("test"));

    const quiet = harness(askingClient(() => status));
    picture(quiet.ctx.cwd);
    for (const each of ["removed", "person"] as const) {
      status = each;
      expect(await quiet.run(["ask", "Which?", "a.png"])).toBe(0);
      expect(await quiet.run(["try"])).toBe(0);
    }
    expect(quiet.err()).not.toContain("no icon");
  });

  test("J9: showby try suggests an icon after its own output", async () => {
    const h = harness(askingClient(() => "none"));
    expect(await h.run(["try"])).toBe(0);
    expect(h.err().trimEnd().split("\n").at(-1)).toBe(iconHint("test"));
  });

  test("J9: showby project icon uploads the file and sets it as an agent's choice for the resolved project", async () => {
    const puts: string[] = [];
    const client = fakeClient({
      hasBlob: () => false,
      putBlob: (sha: string) => {
        puts.push(sha);
        return { sha256: sha, size: 3 };
      },
      setProjectIcon: (input: { project: string; blob: string; by?: string }) => ({
        project: input.project,
        icon: { url: "/api/projects/test/icon?v=1", setBy: input.by ?? "person", at: "now" },
      }),
      clearProjectIcon: (input: { project: string }) => ({ project: input.project }),
    });
    const h = harness(client);
    picture(h.ctx.cwd, "logo.svg");
    expect(await h.run(["project", "icon", "logo.svg"])).toBe(0);
    const call = client.calls.find((c) => c.method === "setProjectIcon")!;
    expect(call.args[0]).toEqual({ project: "test", blob: puts[0], by: "agent" });
    expect(h.out()).toBe("set the icon of test from logo.svg, as an agent's choice\n");

    expect(await h.run(["project", "icon", "logo.svg", "--project", "game", "--person"])).toBe(0);
    expect(client.calls.at(-1)!.args[0]).toMatchObject({ project: "game", by: "person" });

    expect(await h.run(["project", "icon", "--clear"])).toBe(0);
    expect(client.calls.at(-1)).toEqual({
      method: "clearProjectIcon",
      args: [{ project: "test" }],
    });
    expect(h.out()).toContain("removed the icon of test");
  });

  test("J9: a file too large, a missing file and a refusal each say what to do", async () => {
    const client = fakeClient({
      hasBlob: () => true,
      setProjectIcon: () => {
        throw new ShowbyError(
          "conflict",
          'The person chose the icon of "test", so an agent may not replace it.',
          {
            hint: "Leave it as it is. The person can change it on the page.",
          },
        );
      },
      clearProjectIcon: () => {
        throw new ShowbyError("forbidden", "no");
      },
    });
    const h = harness(client);
    writeFileSync(join(h.ctx.cwd, "big.png"), new Uint8Array(256 * 1024 + 1));
    expect(await h.run(["project", "icon", "big.png"])).toBe(2);
    expect(h.err()).toContain(
      "big.png is 257 KB. An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB.",
    );
    expect(await h.run(["project", "icon", "nothing.png"])).toBe(1);
    expect(h.err()).toContain("There is no file at nothing.png");
    picture(h.ctx.cwd);
    expect(await h.run(["project", "icon", "a.png"])).toBe(2);
    expect(h.err()).toContain("The person chose the icon");
    expect(await h.run(["project", "icon", "--clear"])).toBe(2);
    expect(h.err()).toContain("Only the person removes an icon");
    expect(await h.run(["project", "logo"])).toBe(1);
  });

  test("J9: the help says what makes a good icon", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["project", "--help"])).toBe(0);
    expect(h.out()).toContain("square, simple and readable at 20 pixels");
    expect(h.out()).toContain("Prefer the project's own icon, logo or favicon");
  });
});
