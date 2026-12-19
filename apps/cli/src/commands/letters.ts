import { matchesPattern } from "@showby/core";
import { type Ask, type Letter, ShowbyError, type ShowbyClient } from "@showby/protocol";
import { parse } from "../args.ts";
import { resolveWhere, where, type Where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import {
  askRow,
  attachedFiles,
  count,
  formatLetter,
  letterSummary,
  type SavedAttachment,
} from "../print.ts";
import { connect } from "../session.ts";
import { askingSession } from "../waker/asker.ts";
import { askerOf, listHoldWakes, setLooked } from "../waker/store.ts";
import { saveAttachments } from "./asks.ts";

/** Saves each file attached to the letters' answers, so the agent reads them from disk. */
async function saveAll(ctx: Context, client: ShowbyClient, letters: Letter[]) {
  const saved = new Map<number, SavedAttachment[]>();
  for (const letter of letters) {
    if (attachedFiles(letter.verdict?.answer).length === 0) continue;
    saved.set(letter.id, await saveAttachments(ctx, client, letter.askId, letter.verdict));
  }
  return saved;
}

async function printLetters(
  ctx: Context,
  client: ShowbyClient,
  letters: Letter[],
  asJson: boolean,
  extra?: object,
): Promise<void> {
  const saved = await saveAll(ctx, client, letters);
  if (asJson) {
    const each = letters.map((letter) => ({
      ...letter,
      summary: letterSummary(letter),
      ...(saved.has(letter.id) ? { attachments: saved.get(letter.id) } : {}),
    }));
    json(ctx.stdout, { ...extra, letters: each });
  } else if (letters.length > 0) {
    const text = letters.map((letter) => formatLetter(letter, saved.get(letter.id)));
    line(ctx.stdout, text.join("\n\n"));
  }
}

/** The letters are printed before they are acked, so a crash in between repeats them. */
async function ackPrinted(client: ShowbyClient, letters: Letter[]): Promise<void> {
  if (letters.length > 0) await client.ack({ ids: letters.map((letter) => letter.id) });
}

export async function answers(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("answers", argv, {
    ...WHERE_FLAGS,
    peek: { type: "boolean" },
    json: { type: "boolean" },
  });
  const at = resolveWhere(ctx, values);
  const { client, server, stateDir } = await connect(ctx);
  const { letters: all } = await client.inbox(at);
  // In a session, an answer to an ask another session made on this machine is left for it.
  const session = askingSession(ctx.env, ctx.platform)?.id;
  const others = (letter: Letter) => {
    const asker = session && askerOf(stateDir, server.url, letter.askId);
    return asker !== undefined && asker !== session;
  };
  const letters = all.filter((letter) => !others(letter));
  const left = all.filter(others).map((letter) => letter.askId);
  const held = session ? await heldFor(ctx, client, stateDir, server.url, session) : undefined;
  const extra = {
    ...(left.length > 0 ? { leftForOtherSessions: left } : {}),
    ...(held ? { held } : {}),
  };
  if (!values.json && letters.length === 0) line(ctx.stdout, `no answers yet in ${where(at)}`);
  else await printLetters(ctx, client, letters, values.json ?? false, extra);
  if (!values.json && held && held.length > 0) {
    const gap = letters.length > 0 ? "\n" : "";
    line(ctx.stdout, `${gap}${count(held.length, "ask")} held for your second look:`);
    for (const ask of held) {
      line(
        ctx.stdout,
        askRow(ask),
        `         showby release ${ask.id}, or showby return ${ask.id} --reason "<why>"`,
      );
    }
  }
  if (!values.json && left.length > 0) {
    const [asks, them] = left.length === 1 ? ["ask", "it"] : ["asks", "them"];
    line(
      ctx.stdout,
      `Left ${count(left.length, "answer")} unread (${asks} ${left.join(", ")}): another session asked ${them}, and reads ${them} itself.`,
    );
  }
  if (!values.peek) await ackPrinted(client, letters);
  // Listed, the held asks its doorbell covered are read; later ones ring it again.
  if (session && held && !values.peek) setLooked(stateDir, server.url, session);
  return EXIT.done;
}

/** The asks held now for this session's second look, by the patterns it holds on this machine. */
async function heldFor(
  ctx: Context,
  client: ShowbyClient,
  stateDir: string,
  server: string,
  session: string,
): Promise<Ask[] | undefined> {
  const patterns = listHoldWakes(stateDir)
    .filter((hold) => hold.server === server && hold.session === session)
    .map((hold) => hold.pattern);
  if (patterns.length === 0) return undefined;
  try {
    const { asks } = await client.held();
    return asks.filter((ask) =>
      patterns.some((p) => matchesPattern(p, `${ask.project}/${ask.lane}`)),
    );
  } catch (error) {
    line(
      ctx.stderr,
      `Could not list the asks held for your second look: ${(error as Error).message} showby held lists them with a token that has the "review" scope.`,
    );
    return undefined;
  }
}

/**
 * Long-polls the inbox until a letter arrives or the timeout passes.
 * Returns the letters, or an empty list on timeout.
 */
async function waitForLetters(
  ctx: Context,
  client: ShowbyClient,
  options: Where & { ask?: number; timeout?: number; follow?: Ask },
): Promise<Letter[]> {
  const deadline = options.timeout === undefined ? Infinity : Date.now() + options.timeout * 1000;
  let current = options.follow;
  for (;;) {
    const remaining = (deadline - Date.now()) / 1000;
    const started = Date.now();
    const settled =
      current?.state === "answered" || current?.state === "returned" ? current : undefined;
    const { letters } = await client.inbox({
      project: options.project,
      lane: options.lane,
      ask: options.ask,
      wait: settled ? 0 : Math.max(0, Math.min(55, remaining)),
    });
    if (letters.length > 0) return letters;
    if (settled) {
      throw new Exit(
        EXIT.refused,
        `Ask ${settled.id} was ${settled.state} and its answer was already read, so there is nothing to wait for. showby show ${settled.id} prints it.`,
      );
    }
    if (ctx.signal?.aborted) return [];
    // The poll only hears about the original id. Check for a replacement even
    // on the last poll, without giving the new ask a fresh timeout.
    if (current) {
      current = await findAsk(ctx, client, current.id);
      if (
        current &&
        (current.id !== options.ask || current.state === "answered" || current.state === "returned")
      ) {
        options.ask = current.id;
        continue;
      }
    }
    if (Date.now() >= deadline) return [];
    // A server that answers at once instead of holding must not make this spin.
    if (Date.now() - started < 100) await Bun.sleep(Math.min(500, remaining * 1000));
  }
}

export async function wait(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("wait", argv, {
    ask: { type: "string" },
    ...WHERE_FLAGS,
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
  if (askId === undefined) {
    const at = resolveWhere(ctx, values);
    return finishWait(ctx, client, { ...at, timeout, json: values.json ?? false });
  }
  const ask = await findAsk(ctx, client, askId);
  // Without the scope to look the ask up, wait where the flags and the checkout say.
  const at = ask ? { project: ask.project, lane: ask.lane } : resolveWhere(ctx, values);
  return finishWait(ctx, client, {
    ...at,
    ask: ask?.id ?? askId,
    follow: ask,
    timeout,
    json: values.json ?? false,
  });
}

/**
 * The ask to wait for, in its own project and lane: a superseded ask is
 * followed to the ask that replaced it. Refuses an ask that can never be
 * answered. Undefined when this token may not look asks up.
 */
async function findAsk(
  ctx: Context,
  client: ShowbyClient,
  askId: number,
): Promise<Ask | undefined> {
  let ask: Ask;
  try {
    ({ ask } = await client.getAsk({ id: askId }));
    for (let hops = 0; hops < 100 && ask.state === "superseded" && ask.replacedBy; hops++) {
      ({ ask } = await client.getAsk({ id: ask.replacedBy }));
    }
  } catch (error) {
    if (error instanceof ShowbyError && error.code === "forbidden") return undefined;
    if (error instanceof ShowbyError && error.code === "not_found") {
      throw new Exit(
        EXIT.refused,
        `There is no ask ${askId} on this Showby. Check the id with showby status, or wait for the lane's next answer with showby wait.`,
      );
    }
    throw error;
  }
  if (ask.id !== askId) {
    line(
      ctx.stderr,
      `Ask ${askId} was replaced by ask ${ask.id}, so this waits for ask ${ask.id}.`,
    );
  }
  if (ask.kind === "fyi") {
    throw new Exit(
      EXIT.refused,
      `Fyi ${ask.id} has nothing to answer, so nothing comes back from it. To get an answer, ask with showby ask.`,
    );
  }
  if (ask.state === "withdrawn") {
    throw new Exit(
      EXIT.refused,
      `Ask ${ask.id} was withdrawn, so it will never be answered. Ask again with showby ask if it still matters.`,
    );
  }
  return ask;
}

export async function finishWait(
  ctx: Context,
  client: ShowbyClient,
  options: Where & { ask?: number; follow?: Ask; timeout?: number; json: boolean; extra?: object },
): Promise<number> {
  const letters = await waitForLetters(ctx, client, options);
  await printLetters(ctx, client, letters, options.json, options.extra);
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
