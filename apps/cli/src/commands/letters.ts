// answers and wait: print each undelivered letter, then ack it.
import type { Letter, ShowbyClient } from "@showby/protocol";
import { parse } from "../args.ts";
import { resolveWhere, where, type Where } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { count, formatLetter, letterSummary } from "../print.ts";
import { connect } from "../session.ts";

/** Prints letters as JSON, each with its summary in words, beside `extra`. */
function printJson(ctx: Context, letters: Letter[], extra?: object): void {
  const each = letters.map((letter) => ({ ...letter, summary: letterSummary(letter) }));
  json(ctx.stdout, { ...extra, letters: each });
}

/** The letters are printed before they are acked, so a crash in between repeats them. */
async function ackPrinted(client: ShowbyClient, letters: Letter[]): Promise<void> {
  if (letters.length > 0) await client.ack({ ids: letters.map((letter) => letter.id) });
}

export async function answers(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("answers", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    peek: { type: "boolean" },
    json: { type: "boolean" },
  });
  const at = resolveWhere(ctx, values);
  const { client } = await connect(ctx);
  const { letters } = await client.inbox(at);
  if (values.json) printJson(ctx, letters);
  else if (letters.length === 0) line(ctx.stdout, "no answers yet");
  else line(ctx.stdout, letters.map(formatLetter).join("\n\n"));
  if (!values.peek) await ackPrinted(client, letters);
  return EXIT.done;
}

/**
 * Long-polls the inbox until a letter arrives or the timeout passes.
 * Returns the letters, or an empty list on timeout. Prints nothing.
 */
async function waitForLetters(
  ctx: Context,
  client: ShowbyClient,
  options: Where & { ask?: number; timeout?: number },
): Promise<Letter[]> {
  const deadline = options.timeout === undefined ? Infinity : Date.now() + options.timeout * 1000;
  for (;;) {
    const remaining = (deadline - Date.now()) / 1000;
    const started = Date.now();
    const { letters } = await client.inbox({
      project: options.project,
      lane: options.lane,
      ask: options.ask,
      wait: Math.max(0, Math.min(55, remaining)),
    });
    if (letters.length > 0) return letters;
    if (Date.now() >= deadline || ctx.signal?.aborted) return [];
    // A server that answers at once instead of holding must not make this spin.
    if (Date.now() - started < 100) await Bun.sleep(Math.min(500, remaining * 1000));
  }
}

export async function wait(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("wait", argv, {
    ask: { type: "string" },
    project: { type: "string" },
    lane: { type: "string" },
    timeout: { type: "string" },
    json: { type: "boolean" },
  });
  const askId = values.ask === undefined ? undefined : Number(values.ask);
  if (askId !== undefined && !Number.isInteger(askId)) {
    throw new Exit(EXIT.error, `--ask takes an ask id, such as 12; got "${values.ask}".`);
  }
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
  if (timeout !== undefined && !(Number.isFinite(timeout) && timeout >= 0)) {
    throw new Exit(
      EXIT.error,
      `--timeout takes a number of seconds, such as 600; got "${values.timeout}".`,
    );
  }
  const { client } = await connect(ctx);
  const named = Boolean(
    values.project?.trim() ||
    values.lane?.trim() ||
    ctx.env.SHOWBY_PROJECT?.trim() ||
    ctx.env.SHOWBY_LANE?.trim(),
  );
  let at: Where | undefined;
  if (!named && askId !== undefined) {
    // The ask knows its own project and lane; fall back to the usual ones if we may not look.
    at = await client.getAsk({ id: askId }).then(
      (detail) => ({ project: detail.ask.project, lane: detail.ask.lane }),
      () => undefined,
    );
  }
  at ??= resolveWhere(ctx, values);
  return finishWait(ctx, client, { ...at, ask: askId, timeout, json: values.json ?? false });
}

/** Waits, then prints and acks like `answers`, or reports the timeout with exit 3. */
export async function finishWait(
  ctx: Context,
  client: ShowbyClient,
  options: Where & { ask?: number; timeout?: number; json: boolean; extra?: object },
): Promise<number> {
  const letters = await waitForLetters(ctx, client, options);
  if (options.json) printJson(ctx, letters, options.extra);
  else if (letters.length > 0) line(ctx.stdout, letters.map(formatLetter).join("\n\n"));
  if (letters.length === 0) {
    const what = options.ask === undefined ? `lane ${where(options)}` : `ask ${options.ask}`;
    line(
      ctx.stderr,
      `No answer for ${what} ${options.timeout === undefined ? "yet" : `within ${count(options.timeout, "second")}`}. Run the same command to keep waiting.`,
    );
    return EXIT.timedOut;
  }
  await ackPrinted(client, letters);
  return EXIT.done;
}
