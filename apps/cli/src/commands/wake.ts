// Default wakes: a command an ask from a project, or one lane, carries without --wake when it
// is made outside a session Showby can wake by itself. They live on this machine, like every
// wake command.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../args.ts";
import { resolveProject, stateDir, where, type Where } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import type { Session } from "../waker/asker.ts";

/** "<project>" or "<project>/<lane>" → command. */
type Defaults = Record<string, string>;

const file = (ctx: Context) => join(stateDir(ctx), "default-wakes.json");

function read(ctx: Context): Defaults {
  try {
    return JSON.parse(readFileSync(file(ctx), "utf8")) as Defaults;
  } catch {
    return {};
  }
}

function save(ctx: Context, defaults: Defaults): void {
  mkdirSync(stateDir(ctx), { recursive: true });
  const tmp = `${file(ctx)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(defaults, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file(ctx));
}

/**
 * The wake an ask carries when it names none: SHOWBY_WAKE, then the session it was made in,
 * then its lane's default, then its project's.
 */
export function defaultWake(
  ctx: Context,
  at: Where,
  session?: Session,
): { command: string; from: string; doorbell?: boolean } | undefined {
  if (ctx.env.SHOWBY_WAKE) return { command: ctx.env.SHOWBY_WAKE, from: "SHOWBY_WAKE" };
  if (session?.wake) return { command: session.wake, from: `this ${session.name}`, doorbell: true };
  const defaults = read(ctx);
  for (const key of [where(at), at.project]) {
    const command = defaults[key];
    if (command) return { command, from: `the default for ${key}` };
  }
  return undefined;
}

const OUTSIDE =
  "A default applies only to asks made outside a T3 Code thread (a script, a terminal); an ask made in one wakes that thread.";

export async function wake(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("wake", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    json: { type: "boolean" },
  });
  const [action, command, ...rest] = positionals;
  const defaults = read(ctx);
  if (action === undefined) {
    if (values.json) return json(ctx.stdout, defaults);
    const keys = Object.keys(defaults).toSorted();
    if (keys.length === 0) {
      line(ctx.stdout, 'no default wakes; set one with: showby wake set "<command>"');
    }
    for (const key of keys) line(ctx.stdout, `${key}: ${defaults[key]}`);
    if (keys.length > 0) line(ctx.stdout, OUTSIDE);
    return EXIT.done;
  }
  // Only --lane names a lane: a default for the checkout's branch would rarely be meant.
  const project = resolveProject(ctx, values.project);
  const key = values.lane?.trim() ? `${project}/${values.lane.trim()}` : project;
  const scope = key === project ? `asks from project ${project}` : `asks from lane ${key}`;
  if (action === "set" && command?.trim() && rest.length === 0) {
    save(ctx, { ...defaults, [key]: command });
    line(
      ctx.stdout,
      `${scope} now wake: ${command}`,
      "  --wake on an ask still wins, and --no-wake asks without one.",
      `  ${OUTSIDE}`,
    );
    if (/\bthread send\b/.test(command)) {
      line(
        ctx.stdout,
        "This wakes one T3 Code thread. An ask made in a T3 Code thread wakes that thread instead, so asks from other threads no longer use this default, and nothing needs to pass their answers on.",
      );
    }
    return EXIT.done;
  }
  if (action === "clear" && command === undefined) {
    if (!(key in defaults)) {
      line(ctx.stdout, `${key} has no default wake`);
      return EXIT.done;
    }
    const { [key]: _, ...kept } = defaults;
    save(ctx, kept);
    line(
      ctx.stdout,
      `${scope} have no default wake now. An ask made in a T3 Code thread still wakes that thread, and --wake names a wake for any ask.`,
    );
    return EXIT.done;
  }
  throw new Exit(
    EXIT.error,
    'showby wake takes set "<command>" or clear, such as: showby wake set "./after-review.sh" --project my-game',
  );
}
