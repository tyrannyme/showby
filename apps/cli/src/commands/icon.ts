// Project icons (J9): set one from a file, remove one, and a gentle nudge after
// asking in a project that has none.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AskResult, ICON_MAX_BYTES } from "@showby/protocol";
import { parse } from "../args.ts";
import { resolveProject, stateDir } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect, isShowbyError } from "../session.ts";
import { checkFiles, uploadFiles } from "./ask.ts";

/** What makes a good icon, said in the help and nowhere else. */
export const ICON_ADVICE = [
  "A good icon is square, simple and readable at 20 pixels: a PNG, JPEG, WebP or SVG of at most 256 KB.",
  "Prefer the project's own icon, logo or favicon from the repository over drawing a new one.",
];

const HINTS_FILE = "icon-hints.json";
const DAY_MS = 24 * 60 * 60 * 1000;

/** A word the shell passes through unchanged, quoted only when it must be. */
function shellWord(word: string): string {
  return /^[\w.,:+@%=-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** The command that gives a project an icon. */
export function iconCommand(project: string): string {
  return `showby project icon <file> --project ${shellWord(project)}`;
}

/** The one line printed after asking in a project with no icon. */
export function iconHint(project: string): string {
  return `${project} has no icon in the person's queue yet. Add one with: ${iconCommand(project)}`;
}

/**
 * After a successful ask: one line on stderr when the project has no icon and
 * the person has not removed one, at most once a day per project and server on
 * this machine. Never on stdout, so --json output stays clean.
 */
export function maybeHintIcon(
  ctx: Context,
  server: string,
  result: Pick<AskResult, "ask" | "projectIcon">,
): void {
  if (result.projectIcon !== "none") return;
  const project = result.ask.project;
  const dir = stateDir(ctx);
  const file = join(dir, HINTS_FILE);
  let seen: Record<string, string> = {};
  try {
    if (existsSync(file)) seen = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  } catch {
    seen = {};
  }
  const key = `${server} ${project}`;
  const last = seen[key] ? Date.parse(seen[key]) : Number.NaN;
  const now = Date.now();
  if (now - last < DAY_MS) return;
  seen[key] = new Date(now).toISOString();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(seen, null, 2)}\n`);
  } catch {
    return; // Without somewhere to remember it, staying quiet beats repeating it.
  }
  line(ctx.stderr, iconHint(project));
}

/** showby project icon <file> [--project P] | showby project icon --clear [--project P] */
export async function projectCommand(argv: string[], ctx: Context): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== "icon") {
    throw new Exit(
      EXIT.error,
      'showby project has one command, icon, such as: showby project icon logo.svg. Run "showby project --help".',
    );
  }
  const { values, positionals } = parse("project", rest, {
    project: { type: "string" },
    clear: { type: "boolean" },
    person: { type: "boolean" },
    json: { type: "boolean" },
  });
  const project = resolveProject(ctx, values.project);

  if (values.clear) {
    if (positionals.length > 0) {
      throw new Exit(EXIT.error, "showby project icon --clear takes no file; it removes the icon.");
    }
    const { client } = await connect(ctx);
    const result = await client.clearProjectIcon({ project }).catch((error: unknown) => {
      if (!isShowbyError(error) || error.code !== "forbidden") throw error;
      throw new Exit(
        EXIT.refused,
        'Only the person removes an icon, so this needs a token with the "answer" scope, such as the person\'s token.',
      );
    });
    if (values.json) json(ctx.stdout, result);
    else line(ctx.stdout, `removed the icon of ${project}; agents will not be nudged to add one`);
    return EXIT.done;
  }

  const [name, ...extra] = positionals;
  if (!name || extra.length > 0) {
    throw new Exit(
      EXIT.error,
      "showby project icon needs one picture file, such as: showby project icon public/favicon.svg",
    );
  }
  const [path] = checkFiles(ctx.cwd, [name]);
  const size = statSync(path!).size;
  if (size > ICON_MAX_BYTES) {
    throw new Exit(
      EXIT.refused,
      `${name} is ${Math.ceil(size / 1024)} KB. An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB.`,
    );
  }
  const { client } = await connect(ctx);
  const [uploaded] = await uploadFiles(client, [path!]);
  // An agent runs this, often on the person's own machine where every request
  // is the person, so it sets the icon as an agent's choice unless told --person.
  const by = values.person ? "person" : "agent";
  const result = await client
    .setProjectIcon({ project, blob: uploaded!.input.blob, by })
    .catch((error: unknown) => {
      if (!values.person || !isShowbyError(error) || error.code !== "forbidden") throw error;
      throw new Exit(
        EXIT.refused,
        'Only the person sets an icon with --person, so this needs a token with the "answer" scope.',
      );
    });
  if (values.json) json(ctx.stdout, result);
  else {
    const whose = result.icon?.setBy === "person" ? "the person's choice" : "an agent's choice";
    line(ctx.stdout, `set the icon of ${result.project} from ${name}, as ${whose}`);
  }
  return EXIT.done;
}
