import { describe, expect, test } from "bun:test";
import { ShowbyError, type ProjectSummary } from "@showby/protocol";
import { fakeClient, harness } from "./helpers.ts";

function summary(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    name: "game",
    paused: false,
    focused: false,
    open: 2,
    inWindow: 1,
    waiting: 1,
    putBack: 0,
    held: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

const forbidden = () => {
  throw new ShowbyError("forbidden", 'This token may not call that: it needs the "answer" scope.');
};

describe("projects on the command line", () => {
  test("showby projects lists each project with its counts, pause and focus", async () => {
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

  test("showby pause and resume set the project and say what happens next, with the answer scope", async () => {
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

    // Pausing needs a project name and the answer scope.
    const none = harness(fakeClient({}));
    expect(await none.run(["pause"])).toBe(1);
    expect(none.err()).toContain("showby projects");
    const refused = harness(fakeClient({ queue: forbidden, setProject: forbidden }));
    expect(await refused.run(["pause", "game"])).toBe(2);
    expect(refused.err()).toContain('"answer" scope');
  });

  test("showby focus sets the focus and showby focus --off lifts it", async () => {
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
});
