// Projects on the page (J3–J5): how an ask names its project, how the list of
// projects is ordered and counted, and what to say when pause or focus keeps
// the window empty. Pure, so it is tested without a browser.
import type { Ask, ProjectSummary, QueueView } from "@showby/protocol";

/**
 * Where an ask comes from, as every command prints it: "<project>/<lane>".
 * The project "default" is shown too: a lane may hold a slash, so "ui/polish"
 * alone would read as project "ui", and held-lane patterns match the full pair.
 */
export function lanePath(ask: Pick<Ask, "project" | "lane">): string {
  return `${ask.project}/${ask.lane}`;
}

/** What the projects control says: the focused project, or "All projects". */
export function focusLabel(focus: string | null | undefined): string {
  return focus ? focus : "All projects";
}

export interface ProjectRow extends ProjectSummary {
  /** Its asks are out of the window because another project has the focus. */
  outOfFocus: boolean;
  /** "2 in front · 5 open · 1 held", leaving out what is zero. */
  counts: string;
}

/**
 * The projects as the list shows them: the focused one first, then by name, so
 * a row does not move when it is paused or resumed. Each says what waits in it.
 */
export function shapeProjects(projects: readonly ProjectSummary[]): ProjectRow[] {
  const focus = projects.find((project) => project.focused)?.name ?? null;
  return projects
    .map((project) => ({
      ...project,
      outOfFocus: focus !== null && project.name !== focus && !project.paused,
      counts: projectCounts(project),
    }))
    .toSorted((a, b) => Number(b.focused) - Number(a.focused) || a.name.localeCompare(b.name));
}

function projectCounts(project: Pick<ProjectSummary, "inWindow" | "open" | "held">): string {
  const parts = [
    project.inWindow > 0 && `${project.inWindow} in front`,
    project.open > 0 && `${project.open} open`,
    project.held > 0 && `${project.held} held`,
  ].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(" · ") : "nothing waiting";
}

/** One way out of an empty window, in one tap. */
export type WayOut =
  | { kind: "unfocus"; label: string }
  | { kind: "resume"; project: string; label: string }
  | { kind: "projects"; label: string };

export interface EmptyWords {
  title: string;
  body: string;
  way?: WayOut;
}

const asks = (n: number) => (n === 1 ? "1 ask" : `${n} asks`);

/**
 * What to say when nothing is in front. When the window is empty only because
 * asks wait in paused projects or outside the focus, say that, with the count
 * and the way out, instead of "nothing waits".
 */
export function emptyWords(
  view: Pick<QueueView, "window" | "paused" | "focus">,
  projects?: readonly Pick<ProjectSummary, "name" | "paused" | "open">[],
): EmptyWords | null {
  if (view.window.length > 0) return null;
  if (view.paused === 0) {
    if (view.focus) {
      return {
        title: `Nothing waits in ${view.focus}.`,
        body: `You are focused on ${view.focus}. Its new asks appear here as agents send them.`,
        way: { kind: "unfocus", label: "Show all projects" },
      };
    }
    return null;
  }
  const n = asks(view.paused);
  if (view.focus) {
    return {
      title: `Nothing waits in ${view.focus}.`,
      body: `You are focused on ${view.focus}. ${n} ${view.paused === 1 ? "waits" : "wait"} in other projects.`,
      way: { kind: "unfocus", label: "Show all projects" },
    };
  }
  const paused = (projects ?? []).filter((project) => project.paused && project.open > 0);
  const only = paused.length === 1 ? paused[0]!.name : null;
  return {
    title: only
      ? `Everything waiting is in ${only}, which is paused.`
      : "Every waiting ask is paused.",
    body: `${n} ${view.paused === 1 ? "waits" : "wait"} in ${only ? "it" : "paused projects"} and ${view.paused === 1 ? "comes" : "come"} in front when resumed.`,
    way: only
      ? { kind: "resume", project: only, label: `Resume ${only}` }
      : { kind: "projects", label: "See projects" },
  };
}

/** The line near "N waiting" while a focus is set. */
export function focusLine(view: Pick<QueueView, "focus" | "paused">): string | null {
  if (!view.focus) return null;
  return view.paused > 0
    ? `Only ${view.focus}. ${asks(view.paused)} ${view.paused === 1 ? "waits" : "wait"} elsewhere.`
    : `Only ${view.focus}.`;
}

/**
 * A record search on a phone: "game/ui-polish" is a project and a lane,
 * "game/" a project, anything else a thing.
 */
export function searchFilter(value: string): { project?: string; lane?: string; thing?: string } {
  const text = value.trim();
  if (!text) return { project: undefined, lane: undefined, thing: undefined };
  const slash = text.indexOf("/");
  if (slash < 0) return { project: undefined, lane: undefined, thing: text };
  return {
    project: text.slice(0, slash) || undefined,
    lane: text.slice(slash + 1) || undefined,
    thing: undefined,
  };
}

/** Where a project's icon is, by name, from the projects list (J9). */
export type IconLookup = ReadonlyMap<string, string>;

/** Each project that has an icon, by name, with its address. */
export function iconLookup(
  projects: readonly Pick<ProjectSummary, "name" | "icon">[] | undefined,
): IconLookup {
  const found = new Map<string, string>();
  for (const project of projects ?? []) if (project.icon) found.set(project.name, project.icon.url);
  return found;
}

/**
 * The letter on the neutral tile of a project with no icon: its first letter
 * or digit, upper case, so "game" is G and "3d-tools" is 3. A name with
 * neither, such as "_", shows its first character.
 */
export function projectInitial(name: string): string {
  const chars = Array.from(name.trim());
  const first = chars.find((char) => /[\p{L}\p{N}]/u.test(char)) ?? chars[0] ?? "?";
  return first.toLocaleUpperCase();
}

/** The command an agent runs to give a project its icon. */
export function iconCommand(project: string): string {
  const quoted = /^[\w.@%+=:,/-]+$/.test(project) ? project : `'${project.replace(/'/g, `'\\''`)}'`;
  return `showby project icon <file> --project ${quoted}`;
}
