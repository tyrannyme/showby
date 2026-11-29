// Projects: list them, pause and resume one, and focus on one (J4, J5).
import type { ProjectSummary, ShowbyClient } from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { count } from "../print.ts";
import { connect, isShowbyError } from "../session.ts";
import { iconCommand } from "./icon.ts";

/** Pausing and focusing need the answer scope; say so plainly. */
async function asPerson<T>(command: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isShowbyError(error) || error.code !== "forbidden") throw error;
    throw new Exit(
      EXIT.refused,
      `showby ${command} changes what the person sees, so it needs a token with the "answer" scope, such as the person's token.`,
    );
  }
}

function projectName(command: string, positionals: string[]): string {
  const name = positionals[0]?.trim();
  if (!name) {
    throw new Exit(
      EXIT.error,
      `showby ${command} needs a project name, such as: showby ${command} game. See them with: showby projects`,
    );
  }
  return name;
}

function describe(p: ProjectSummary): string {
  const marks = [p.focused ? "focused" : "", p.paused ? "paused" : ""].filter(Boolean);
  const state = marks.length > 0 ? ` (${marks.join(", ")})` : "";
  const held = p.held > 0 ? `, ${p.held} held` : "";
  return `${p.name}${state}: ${count(p.open, "open ask")}, ${p.inWindow} in the window${held}, ${iconMark(p)}`;
}

/** Whether a project has an icon (J9), and whose choice it is. */
function iconMark(p: ProjectSummary): string {
  if (p.icon)
    return p.icon.setBy === "person" ? "icon chosen by the person" : "icon set by an agent";
  return p.iconRemovedAt ? "icon removed by the person" : "no icon";
}

export async function projects(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("projects", argv, { json: { type: "boolean" } });
  const { client } = await connect(ctx);
  const listed = (await client.listProjects()).projects;
  if (values.json) {
    json(ctx.stdout, { projects: listed });
    return EXIT.done;
  }
  if (listed.length === 0) {
    line(ctx.stdout, "no projects yet; a project starts with its first ask");
    return EXIT.done;
  }
  for (const p of listed) line(ctx.stdout, describe(p));
  const bare = listed.find((p) => !p.icon && !p.iconRemovedAt);
  if (bare) line(ctx.stdout, `an agent can add a missing icon with: ${iconCommand(bare.name)}`);
  return EXIT.done;
}

async function setPaused(
  command: "pause" | "resume",
  argv: string[],
  ctx: Context,
): Promise<number> {
  const { positionals } = parse(command, argv, {});
  const name = projectName(command, positionals);
  const { client } = await connect(ctx);
  const focused = command === "pause" ? await currentFocus(client) : null;
  const p = await asPerson(command, () => client.setProject({ name, paused: command === "pause" }));
  if (command === "pause") {
    line(
      ctx.stdout,
      `paused ${p.name}: its ${count(p.open, "open ask")} wait out of the window, and new ones are still taken. Undo with: showby resume ${p.name}`,
    );
    if (focused === p.name) line(ctx.stdout, `the focus on ${p.name} is lifted`);
  } else {
    line(
      ctx.stdout,
      `resumed ${p.name}: its ${count(p.open, "open ask")} rejoin the line where their age puts them`,
    );
  }
  return EXIT.done;
}

/** The focus, if this token may read the queue; null otherwise. */
async function currentFocus(client: ShowbyClient): Promise<string | null> {
  return client.queue().then(
    (queue) => queue.focus,
    () => null,
  );
}

export function pause(argv: string[], ctx: Context): Promise<number> {
  return setPaused("pause", argv, ctx);
}

export function resume(argv: string[], ctx: Context): Promise<number> {
  return setPaused("resume", argv, ctx);
}

export async function focus(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("focus", argv, { off: { type: "boolean" } });
  if (values.off) {
    if (positionals.length > 0) {
      throw new Exit(
        EXIT.error,
        "showby focus --off takes no project name; it lifts the focus whatever it is on.",
      );
    }
    const { client } = await connect(ctx);
    await asPerson("focus", () => client.setFocus({ project: null }));
    line(ctx.stdout, "no focus: every project's asks may enter the window");
    return EXIT.done;
  }
  const name = projectName("focus", positionals);
  const { client } = await connect(ctx);
  const result = await asPerson("focus", () => client.setFocus({ project: name }));
  line(
    ctx.stdout,
    `focused on ${result.focus}: only its asks enter the window until you run: showby focus --off`,
  );
  return EXIT.done;
}
