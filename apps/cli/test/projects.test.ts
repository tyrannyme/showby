import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ShowbyError, type ProjectSummary } from "@showby/protocol";
import { fakeClient, harness, makeAsk, makeLetter, tempDir } from "./helpers.ts";

function summary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    name: "game",
    paused: false,
    focused: false,
    open: 2,
    inWindow: 1,
    held: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

const forbidden = () => {
  throw new ShowbyError("forbidden", 'This token may not call that: it needs the "answer" scope.');
};

describe("projects on the command line", () => {
  test("J3: showby projects lists each project with its counts, pause and focus", async () => {
    const client = fakeClient({
      listProjects: () => ({
        projects: [
          summary({
            name: "game",
            focused: true,
            held: 1,
            icon: { url: "/api/projects/game/icon?v=1", setBy: "agent", at: "2026-11-02" },
          }),
          summary({ name: "tool", paused: true, open: 1, inWindow: 0 }),
        ],
      }),
    });
    const h = harness(client);
    expect(await h.run(["projects"])).toBe(0);
    expect(h.out()).toBe(
      "game (focused): 2 open asks, 1 in the window, 1 held, icon set by an agent\ntool (paused): 1 open ask, 0 in the window, no icon\nan agent can add a missing icon with: showby project icon <file> --project tool\n",
    );
    const empty = harness(fakeClient({ listProjects: () => ({ projects: [] }) }));
    expect(await empty.run(["projects"])).toBe(0);
    expect(empty.out()).toContain("a project starts with its first ask");
  });

  test("J4: showby pause and resume set the project and say what happens next", async () => {
    const client = fakeClient({
      queue: () => ({ focus: "game" }),
      setProject: (input: { name: string; paused: boolean }) =>
        summary({ name: input.name, paused: input.paused }),
    });
    const h = harness(client);
    expect(await h.run(["pause", "game"])).toBe(0);
    expect(client.calls.at(-1)).toEqual({
      method: "setProject",
      args: [{ name: "game", paused: true }],
    });
    expect(h.out()).toContain("paused game");
    expect(h.out()).toContain("showby resume game");
    expect(h.out()).toContain("the focus on game is lifted");

    const again = harness(client);
    expect(await again.run(["resume", "game"])).toBe(0);
    expect(client.calls.at(-1)?.args).toEqual([{ name: "game", paused: false }]);
    expect(again.out()).toContain("resumed game");
  });

  test("J4: pausing needs a project name and the answer scope", async () => {
    const none = harness(fakeClient({}));
    expect(await none.run(["pause"])).toBe(1);
    expect(none.err()).toContain("showby projects");
    const refused = harness(fakeClient({ queue: forbidden, setProject: forbidden }));
    expect(await refused.run(["pause", "game"])).toBe(2);
    expect(refused.err()).toContain('"answer" scope');
  });

  test("J5: showby focus sets the focus and showby focus --off lifts it", async () => {
    const client = fakeClient({
      setFocus: (input: { project: string | null }) => ({ focus: input.project }),
    });
    const h = harness(client);
    expect(await h.run(["focus", "tool"])).toBe(0);
    expect(h.out()).toContain("focused on tool");
    expect(h.out()).toContain("showby focus --off");
    const off = harness(client);
    expect(await off.run(["focus", "--off"])).toBe(0);
    expect(client.calls.map((c) => c.args[0])).toEqual([{ project: "tool" }, { project: null }]);
    expect(off.out()).toContain("every project's asks may enter the window");
    expect(await harness(client).run(["focus"])).toBe(1);
    expect(await harness(client).run(["focus", "tool", "--off"])).toBe(1);
  });

  test("J7: showby token new --project limits the token to a project", async () => {
    const client = fakeClient({
      createToken: (input: object) => ({
        token: { id: 3, name: "agent", scopes: ["ask"], createdAt: "", ...input },
        secret: "sby_secret",
      }),
    });
    const h = harness(client);
    expect(
      await h.run([
        "token",
        "new",
        "agent",
        "--scope",
        "ask",
        "--project",
        "game",
        "--lane",
        "art*",
      ]),
    ).toBe(0);
    expect(client.calls[0]?.args[0]).toEqual({
      name: "agent",
      scopes: ["ask"],
      project: "game",
      lane: "art*",
    });
  });

  test("J7: showby hold refuses a pattern with no project part and says what to type", async () => {
    const h = harness(fakeClient({}));
    expect(await h.run(["hold", "intern"])).toBe(1);
    expect(h.err()).toContain('showby hold "intern/*"');
  });

  test("J1: ask sends the project from --project and prints <project>/<lane>", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "a.png"), "a");
    const client = fakeClient({
      hasBlob: () => true,
      ask: (input: { project: string; lane: string }) => ({
        ask: makeAsk({ project: input.project, lane: input.lane }),
        replaced: [],
        warnings: [],
      }),
    });
    const h = harness(client, { cwd: dir });
    expect(await h.run(["ask", "Q?", "a.png", "--thing", "t", "--project", "game"])).toBe(0);
    expect(client.calls.find((c) => c.method === "ask")?.args[0]).toMatchObject({
      project: "game",
      lane: "lane",
    });
    expect(h.out()).toContain("  lane: game/lane");
  });

  test("J1: a project name the server would refuse is refused before anything is sent", async () => {
    const client = fakeClient({});
    const h = harness(client, { env: { SHOWBY_PROJECT: "a/b" } });
    expect(await h.run(["answers"])).toBe(1);
    expect(h.err()).toContain('no "/" or "*"');
    expect(client.calls).toEqual([]);
  });

  test("J1: wait --ask waits in the ask's own project and lane", async () => {
    const client = fakeClient({
      getAsk: () => ({ ask: makeAsk({ project: "game", lane: "art" }) }),
      inbox: () => ({ letters: [makeLetter({ project: "game", lane: "art" })] }),
      ack: () => ({ acked: 1 }),
    });
    const h = harness(client, { env: { SHOWBY_PROJECT: "", SHOWBY_LANE: "" } });
    delete h.ctx.env.SHOWBY_PROJECT;
    delete h.ctx.env.SHOWBY_LANE;
    expect(await h.run(["wait", "--ask", "7"])).toBe(0);
    expect(client.calls.find((c) => c.method === "inbox")?.args[0]).toMatchObject({
      project: "game",
      lane: "art",
      ask: 7,
    });
    expect(h.out()).toContain("lane: game/art");
  });

  test("J1: status lists the asks of the project and lane", async () => {
    const client = fakeClient({
      listAsks: () => ({ asks: [makeAsk({ project: "test", lane: "lane" })] }),
    });
    const h = harness(client);
    expect(await h.run(["status"])).toBe(0);
    expect(client.calls[0]?.args[0]).toEqual({ project: "test", lane: "lane", limit: 200 });
    expect(h.out()).toStartWith("lane test/lane has 1 unanswered ask:");
  });
});
