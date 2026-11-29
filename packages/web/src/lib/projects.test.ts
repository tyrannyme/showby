import { describe, expect, test } from "bun:test";
import type { ProjectSummary } from "@showby/protocol";
import { staleFor } from "./stale.ts";
import {
  emptyWords,
  focusLabel,
  focusLine,
  iconCommand,
  iconLookup,
  lanePath,
  projectInitial,
  searchFilter,
  shapeProjects,
} from "./projects.ts";

function project(name: string, more: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    name,
    paused: false,
    focused: false,
    open: 0,
    inWindow: 0,
    held: 0,
    createdAt: "2026-11-28T10:00:00Z",
    ...more,
  };
}

const empty = { window: [], paused: 0, focus: null };

describe("projects on the page", () => {
  test("J3: an ask shows its project and lane as one path, default included", () => {
    expect(lanePath({ project: "game", lane: "art" })).toBe("game/art");
    expect(lanePath({ project: "default", lane: "ui/polish" })).toBe("default/ui/polish");
  });

  test("J5: the control names the focus, or all projects", () => {
    expect(focusLabel(null)).toBe("All projects");
    expect(focusLabel("game")).toBe("game");
  });

  test("J4: the list keeps its order by name, the focused project first, with counts", () => {
    const rows = shapeProjects([
      project("tools", { paused: true, open: 1 }),
      project("site", { open: 1 }),
      project("game", { focused: true, inWindow: 2, open: 5, held: 1 }),
      project("default"),
    ]);
    expect(rows.map((row) => row.name)).toEqual(["game", "default", "site", "tools"]);
    expect(rows[0]!.counts).toBe("2 in front · 5 open · 1 held");
    expect(rows[1]!.counts).toBe("nothing waiting");
    expect(rows.find((row) => row.name === "site")!.outOfFocus).toBe(true);
    expect(rows.find((row) => row.name === "tools")!.outOfFocus).toBe(false);
  });

  test("J4: nothing in front is not 'nothing waits' when one paused project holds it", () => {
    const words = emptyWords({ ...empty, paused: 2 }, [
      project("tools", { paused: true, open: 2 }),
      project("game"),
    ]);
    expect(words?.title).toBe("Everything waiting is in tools, which is paused.");
    expect(words?.body).toBe("2 asks wait in it and come in front when resumed.");
    expect(words?.way).toEqual({ kind: "resume", project: "tools", label: "Resume tools" });
  });

  test("J4: with several paused projects the way out is the list", () => {
    const words = emptyWords({ ...empty, paused: 1 }, [
      project("tools", { paused: true, open: 1 }),
      project("site", { paused: true, open: 0 }),
      project("art", { paused: true, open: 3 }),
    ]);
    expect(words?.title).toBe("Every waiting ask is paused.");
    expect(words?.body).toBe("1 ask waits in paused projects and comes in front when resumed.");
    expect(words?.way?.kind).toBe("projects");
  });

  test("J5: nothing in front during a focus says so, with the count and Show all projects", () => {
    const words = emptyWords({ ...empty, paused: 3, focus: "game" });
    expect(words?.title).toBe("Nothing waits in game.");
    expect(words?.body).toBe("You are focused on game. 3 asks wait in other projects.");
    expect(words?.way).toEqual({ kind: "unfocus", label: "Show all projects" });
    expect(emptyWords({ ...empty, focus: "game" })?.way?.kind).toBe("unfocus");
  });

  test("an empty window with nothing held back keeps the plain words", () => {
    expect(emptyWords(empty)).toBeNull();
    expect(emptyWords({ ...empty, window: [{} as never], paused: 4 })).toBeNull();
  });

  test("J5: the line near the waiting count says what the focus keeps out", () => {
    expect(focusLine({ focus: null, paused: 2 })).toBeNull();
    expect(focusLine({ focus: "game", paused: 0 })).toBe("Only game.");
    expect(focusLine({ focus: "game", paused: 1 })).toBe("Only game. 1 ask waits elsewhere.");
    expect(focusLine({ focus: "game", paused: 4 })).toBe("Only game. 4 asks wait elsewhere.");
  });

  test("J7: a record search splits a project from its lane", () => {
    expect(searchFilter("game/ui-polish")).toEqual({
      project: "game",
      lane: "ui-polish",
      thing: undefined,
    });
    expect(searchFilter("game/")).toEqual({ project: "game", lane: undefined, thing: undefined });
    expect(searchFilter("title-intro")).toEqual({
      project: undefined,
      lane: undefined,
      thing: "title-intro",
    });
    expect(searchFilter(" ")).toEqual({ project: undefined, lane: undefined, thing: undefined });
  });

  test("J4: pause, resume and focus make the queue and the projects stale", () => {
    for (const type of ["project.paused", "project.resumed", "focus.changed"] as const) {
      expect(staleFor({ type })).toContainEqual(["queue"]);
      expect(staleFor({ type })).toContainEqual(["projects"]);
    }
    expect(staleFor({ type: "ask.created", askId: 3 })).toContainEqual(["projects"]);
  });
});

describe("project icons", () => {
  test("J9: the lookup finds each project's icon by name, and none for the rest", () => {
    const icons = iconLookup([
      { name: "game", icon: { url: "/api/projects/game/icon?v=2", setBy: "agent", at: "x" } },
      { name: "site" },
    ]);
    expect(icons.get("game")).toBe("/api/projects/game/icon?v=2");
    expect(icons.has("site")).toBe(false);
    expect(iconLookup(undefined).size).toBe(0);
  });

  test("J9: a project with no icon gets its first letter or digit", () => {
    expect(projectInitial("game")).toBe("G");
    expect(projectInitial("3d-tools")).toBe("3");
    expect(projectInitial("_ui")).toBe("U");
    expect(projectInitial("élan")).toBe("É");
    expect(projectInitial("__")).toBe("_");
    expect(projectInitial("")).toBe("?");
  });

  test("J9: the command an agent runs names the project, quoted when it must be", () => {
    expect(iconCommand("game")).toBe("showby project icon <file> --project game");
    expect(iconCommand("my game")).toBe("showby project icon <file> --project 'my game'");
  });
});
