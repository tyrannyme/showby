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
import { connect, reading } from "../session.ts";
import { sessionName } from "../waker/asker.ts";
import { listHoldWakes, setLooked } from "../waker/store.ts";
import { saveAttachments } from "./asks.ts";
import { hallNotice, noticeWords, wanted } from "./fame.ts";

/** Saves each file attached to the letters' answers, so the agent reads them from disk. */
async function saveAll(ctx: Context, clientOf: (l: Letter) => ShowbyClient, letters: Letter[]) {
  const saved = new Map<number, SavedAttachment[]>();
  for (const letter of letters) {
    if (attachedFiles(letter.verdict?.answer).length === 0) continue;
    const client = clientOf(letter);
    saved.set(letter.id, await saveAttachments(ctx, client, letter.askId, letter.verdict));
  }
  return saved;
}

/** "ask 7, ask 8", each ask once. */
const askNames = (letters: { askId: number }[]) =>
  [...new Set(letters.map((letter) => `ask ${letter.askId}`))].join(", ");

/**
 * The last line under printed answers. It names every ask, as the first line does for several, so
 * output cut short by `head` or `tail` still says what else there was to read.
 */
function closing(ctx: Context, letters: Letter[], peek = false): void {
  if (letters.length === 0) return;
  const names = askNames(letters);
  line(
    ctx.stdout,
    peek
      ? `\nStill unread: ${names}.`
      : `\nMarked read: ${names}. showby show <id> prints one again.`,
  );
}

/** Another session's answer waits this long for it; then the next to look in its lane reads it. */
const LEFT_MS = 24 * 60 * 60_000;

/** `clientOf` gives the client that read each letter: a lane may be read with its ask's token. */
async function printLetters(
  ctx: Context,
  clientOf: (letter: Letter) => ShowbyClient,
  letters: Letter[],
  asJson: boolean,
  extra?: object,
): Promise<void> {
  const saved = await saveAll(ctx, clientOf, letters);
  const answeredAgain = (letter: Letter) =>
    letters.some(
      (each) => each.kind === "verdict" && each.askId === letter.askId && each.id > letter.id,
    );
  if (asJson) {
    const each = letters.map((letter) => ({
      ...letter,
      summary: letterSummary(letter, answeredAgain(letter)),
      ...(saved.has(letter.id) ? { attachments: saved.get(letter.id) } : {}),
    }));
    json(ctx.stdout, { ...extra, letters: each });
  } else if (letters.length > 0) {
    const text = letters.map((letter) =>
      formatLetter(letter, saved.get(letter.id), answeredAgain(letter)),
    );
    const what = letters.some(tookBack) ? "message" : "answer";
    if (letters.length > 1) text.unshift(`${count(letters.length, what)}: ${askNames(letters)}`);
    line(ctx.stdout, text.join("\n\n"));
  }
}

const tookBack = (letter: Letter) => letter.kind === "taken_back";

/** Shown without being marked read, so an answer taken back later is told; one taken back just now
 * is left out. A Showby too old to know changes nothing. */
async function handOver(client: ShowbyClient, letters: Letter[]): Promise<number[]> {
  const ids = letters.map((letter) => letter.id);
  return client.handOver({ ids }).then(
    ({ standing }) => standing,
    () => ids,
  );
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
  const conn = await connect(ctx);
  const { client, server, stateDir } = conn;
  const { session, lanes, reader, mine } = reading(ctx, conn, at);
  const by = new Map<number, ShowbyClient>();
  const letters: Letter[] = [];
  const left: { askId: number; session: string }[] = [];
  const passed: { askId: number; session: string }[] = [];
  const earlier: { askId: number; readAt: string }[] = [];
  for (const [i, l] of lanes.entries()) {
    let found: Letter[];
    let read: typeof earlier | undefined;
    try {
      ({ letters: found, read } = await l.client.inbox({ project: l.project, lane: l.lane }));
    } catch (error) {
      if (i === 0) throw error;
      line(ctx.stderr, `Could not read lane ${where(l)}: ${(error as Error).message}`);
      continue;
    }
    for (const letter of found) {
      if (by.has(letter.id)) continue;
      // Another session's answer is left for it, but not for ever: that session may be gone.
      const other = reader(letter.askId);
      const own = mine(letter.askId, i === 0);
      const late = i === 0 && Date.now() - Date.parse(letter.at) > LEFT_MS;
      if (own || late) {
        by.set(letter.id, l.client);
        letters.push(letter);
        if (!own && other) passed.push({ askId: letter.askId, session: other });
      } else if (i === 0 && other) left.push({ askId: letter.askId, session: other });
    }
    for (const { askId, readAt } of read ?? [])
      if (mine(askId, i === 0) && !earlier.some((e) => e.askId === askId))
        earlier.push({ askId, readAt });
  }
  const clientOf = (letter: Letter) => by.get(letter.id) ?? client;
  if (values.peek && letters.length > 0) {
    const standing = new Set<number>();
    for (const reader of new Set(by.values())) {
      const own = letters.filter((letter) => by.get(letter.id) === reader);
      for (const id of await handOver(reader, own)) standing.add(id);
    }
    letters.splice(0, letters.length, ...letters.filter((letter) => standing.has(letter.id)));
  }
  // Taken before the held asks are read, so one held while this runs is not counted as seen.
  const looking = new Date().toISOString();
  const held = session ? await heldFor(ctx, client, stateDir, server.url, session) : undefined;
  // Said every time until the maker writes how it made the ask.
  const fame = await hallNotice(lanes, mine);
  const extra = {
    ...(left.length > 0 ? { leftFor: left } : {}),
    ...(passed.length > 0 ? { passedOn: passed } : {}),
    ...(held ? { held } : {}),
    ...(letters.length === 0 && earlier.length > 0 ? { read: earlier } : {}),
    ...(fame.length > 0 ? { hallOfFame: fame.map((entry) => wanted(entry, at)) } : {}),
  };
  if (!values.json && letters.length === 0) {
    const places = lanes.map(where).join(", ");
    if (earlier.length === 0) line(ctx.stdout, `no answers yet in ${places}`);
    else {
      const each = earlier.map(({ askId, readAt }) => `ask ${askId} at ${readAt}`).join(", ");
      line(
        ctx.stdout,
        `no unread answers in ${places}`,
        `Read in the last day: ${each}. If you have not seen one, showby show <id> prints it again.`,
      );
    }
  } else await printLetters(ctx, clientOf, letters, values.json ?? false, extra);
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
  if (!values.json && passed.length > 0) {
    line(
      ctx.stdout,
      `\nNot asked by you, and unread for over a day by the session that asked: ${passed.map((each) => `ask ${each.askId} from ${sessionName(each.session)}`).join(", ")}. If the answer still matters, act on it or tell whoever has that work now.`,
    );
  }
  if (!values.json && left.length > 0) {
    const [one] = left;
    line(
      ctx.stdout,
      left.length === 1 && one
        ? `Left 1 answer unread: ask ${one.askId} is read by another session, ${sessionName(one.session)}.`
        : `Left ${count(left.length, "answer")} unread, each read by another session: ${left.map((each) => `ask ${each.askId} for ${sessionName(each.session)}`).join(", ")}.`,
    );
  }
  if (!values.json && fame.length > 0) line(ctx.stdout, `\n${noticeWords(fame, at)}`);
  if (!values.json) closing(ctx, letters, values.peek);
  if (!values.peek)
    for (const reader of new Set(by.values()))
      await ackPrinted(
        reader,
        letters.filter((letter) => by.get(letter.id) === reader),
      );
  // Listed, the held asks its doorbell covered are read; later ones ring it again.
  if (session && held && !values.peek) setLooked(stateDir, server.url, session, looking);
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
  const deadline = Date.now() + (options.timeout ?? 0) * 1000;
  let letters = await waitForLetters(ctx, client, options);
  // Waiting for one ask, an answer taken back is not what it waits for: said, and it waits on.
  while (options.ask !== undefined && letters.length > 0 && letters.every(tookBack)) {
    const text = letters.map((letter) => formatLetter(letter)).join("\n\n");
    line(options.json ? ctx.stderr : ctx.stdout, text, `\nWaiting for the new answer.`);
    await ackPrinted(client, letters);
    letters = await waitForLetters(ctx, client, {
      ...options,
      follow: await findAsk(ctx, client, options.ask),
      ...(options.timeout === undefined
        ? {}
        : { timeout: Math.max(0, (deadline - Date.now()) / 1000) }),
    });
  }
  await printLetters(ctx, () => client, letters, options.json, options.extra);
  if (letters.length === 0) {
    const what = options.ask === undefined ? `lane ${where(options)}` : `ask ${options.ask}`;
    line(
      ctx.stderr,
      `No answer for ${what} ${options.timeout === undefined ? "yet" : `within ${count(options.timeout, "second")}`}. Run the same command to keep waiting.`,
    );
    return EXIT.timedOut;
  }
  if (!options.json) closing(ctx, letters);
  await ackPrinted(client, letters);
  return EXIT.done;
}
