// An agent puts its asks back until a time, as the person's "not now" does, and brings them
// back early. Asks by id, or a whole lane only when the lane is named (--lane, or --mine).
import { type Ask, type SnoozeResult, ShowbyError } from "@showby/protocol";
import { parse } from "../args.ts";
import { resolveProject, resolveWhere, where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect } from "../session.ts";
import { snoozeTime, whenWords } from "../when.ts";

const WHICH = {
  ...WHERE_FLAGS,
  mine: { type: "boolean" },
  json: { type: "boolean" },
} as const;

/** The asks named by id, or one lane, said outright: never a whole lane by accident. */
function which(
  command: string,
  ctx: Context,
  values: { project?: string; lane?: string; mine?: boolean },
  positionals: string[],
): { ids: number[] } | { project: string; lane: string } {
  const lane = values.lane !== undefined || values.mine;
  if (positionals.length > 0 && lane) {
    throw new Exit(
      EXIT.error,
      `Give showby ${command} ask ids, or ${values.mine ? "--mine" : "--lane"} for a whole lane, not both.`,
    );
  }
  if (positionals.length === 0 && !lane) {
    throw new Exit(
      EXIT.error,
      `showby ${command} needs the asks: their ids (showby ${command} 12 14), every unanswered ask of a lane with --lane L (and --project P), or this checkout's own lane with --mine.`,
    );
  }
  if (values.mine && values.lane !== undefined) {
    throw new Exit(EXIT.error, "Give --lane L or --mine, not both.");
  }
  if (lane) {
    if (values.mine) return resolveWhere(ctx, values);
    if (!values.lane?.trim()) throw new Exit(EXIT.error, "--lane needs a lane name.");
    return { project: resolveProject(ctx, values.project), lane: values.lane.trim() };
  }
  const ids = positionals.map((value) => {
    const n = Number(value.replace(/^#/, ""));
    if (!Number.isInteger(n) || n < 0) {
      throw new Exit(
        EXIT.error,
        `"${value}" is not an ask id; give numbers, such as: showby ${command} 12 14`,
      );
    }
    return n;
  });
  return { ids };
}

/** A Showby from before snooze has no such operation; say so in words. */
function tooOld(url: string) {
  return (error: unknown): never => {
    if (
      error instanceof ShowbyError &&
      error.code === "not_found" &&
      /operation/.test(error.message)
    ) {
      throw new Exit(EXIT.refused, `The Showby at ${url} is too old to snooze asks. Update it.`);
    }
    throw error;
  };
}

function report(ctx: Context, result: SnoozeResult, done: (ask: Ask) => string): number {
  for (const ask of result.asks) line(ctx.stdout, `${done(ask)}: ${ask.question}`);
  for (const { ask, why } of result.left) {
    line(ctx.stdout, `ask ${ask.id} in ${where(ask)} is left as it was: ${why}`);
  }
  return result.asks.length > 0 ? EXIT.done : EXIT.refused;
}

export async function snooze(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("snooze", argv, {
    ...WHICH,
    until: { type: "string" },
    for: { type: "string" },
  });
  const asks = which("snooze", ctx, values, positionals);
  if (values.until === undefined && values.for === undefined) {
    throw new Exit(
      EXIT.error,
      "showby snooze needs when the asks come back: --until 18:30 (this machine's local time) or --for 2h.",
    );
  }
  const now = new Date();
  const time = snoozeTime("snooze", values, now);
  const { client, server } = await connect(ctx);
  const result = await client.snoozeAsks({ ...asks, ...time }).catch(tooOld(server.url));
  if (values.json) {
    json(ctx.stdout, result);
    return result.asks.length > 0 ? EXIT.done : EXIT.refused;
  }
  const code = report(ctx, result, (ask) => {
    const by = ask.snoozedBy === "person" ? ", as the person had put it back" : "";
    return `ask ${ask.id} in ${where(ask)} is put back until ${whenWords(ask.snoozedUntil!, now)}${by}, and comes back by itself then`;
  });
  if (result.asks.some((ask) => ask.snoozedBy === "agent")) {
    const ids = result.asks.filter((ask) => ask.snoozedBy === "agent").map((ask) => ask.id);
    line(ctx.stdout, `To bring them back sooner: showby unsnooze ${ids.join(" ")}`);
  }
  return code;
}

export async function unsnooze(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("unsnooze", argv, WHICH);
  const asks = which("unsnooze", ctx, values, positionals);
  const { client, server } = await connect(ctx);
  const result = await client.unsnoozeAsks(asks).catch(tooOld(server.url));
  if (values.json) {
    json(ctx.stdout, result);
    return result.asks.length > 0 ? EXIT.done : EXIT.refused;
  }
  return report(ctx, result, (ask) => `ask ${ask.id} in ${where(ask)} is back in the queue now`);
}
