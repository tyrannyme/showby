import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { join, resolve } from "node:path";
import { id, parse } from "../args.ts";
import { resolveWhere, stateDir, where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import {
  type Ask,
  type AskDetail,
  PartPath,
  ShowbyError,
  type ShowbyClient,
  type TakeFile,
  type Verdict,
} from "@showby/protocol";
import {
  askRow,
  askState,
  attachedFiles,
  count,
  formatAsk,
  historyWords,
  type SavedAttachment,
} from "../print.ts";
import { connect, reading, type Session } from "../session.ts";
import { askingSession } from "../waker/asker.ts";
import { listHoldWakes, readerOf } from "../waker/store.ts";
import { hallNotice, noticeWords, wanted } from "./fame.ts";

// Commands that name an ask by id take --project and --lane too, and ignore them: the id
// already says where the ask is, and agents pass them by habit.
const WHERE_IGNORED = WHERE_FLAGS;

export async function status(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("status", argv, {
    ...WHERE_FLAGS,
    json: { type: "boolean" },
  });
  const at = resolveWhere(ctx, values);
  const pair = where(at);
  const conn = await connect(ctx);
  const { client } = conn;
  // Only the asks that are still waiting, by state, so the lane's history is never read.
  const all = async (state: "open" | "held" | "unseen") => {
    const query = { ...at, state, limit: 200 };
    const asks: Ask[] = [];
    let page = await client.listAsks(query);
    for (;;) {
      asks.push(...page.asks);
      if (!page.next) return asks;
      page = await client.listAsks({ ...query, before: page.next });
    }
  };
  const open = await all("open").catch(async (error: unknown) => {
    // An ask-only token may read its answers but not list asks.
    const forbidden = error instanceof ShowbyError && error.code === "forbidden";
    if (!forbidden || !/watch/.test(error.message)) throw error;
    const { letters } = await client.inbox(at);
    const unread =
      letters.length > 0
        ? `\n${count(letters.length, "answer")} for lane ${pair} not read yet; showby answers prints ${letters.length === 1 ? "it" : "them"}.`
        : "";
    throw new Exit(
      EXIT.refused,
      `This token may ask and read answers, but showby status also needs the "watch" scope to list asks.${unread}\nTo use showby status, ask for a token made with --scope ask --scope watch.`,
    );
  });
  const [onHold, fyis] = await Promise.all([all("held"), all("unseen")]);
  // Oldest first.
  const waiting = [...open, ...onHold].toSorted((a, b) => a.id - b.id);
  const unseen = fyis.length;
  const { lanes, mine } = reading(ctx, conn, at);
  const fame = await hallNotice(lanes, mine);
  if (values.json) {
    const hallOfFame =
      fame.length > 0 ? { hallOfFame: fame.map((entry) => wanted(entry, at)) } : {};
    return json(ctx.stdout, { ...at, asks: waiting, unseenFyis: unseen, ...hallOfFame });
  }
  if (waiting.length === 0) line(ctx.stdout, `no unanswered asks in lane ${pair}`);
  else {
    line(ctx.stdout, `lane ${pair} has ${count(waiting.length, "unanswered ask")}:`);
    for (const ask of waiting) line(ctx.stdout, `  ${askState(ask)}: ${ask.question}`);
  }
  if (unseen > 0) line(ctx.stdout, `${count(unseen, "fyi")} not seen by the person yet`);
  if (fame.length > 0) line(ctx.stdout, `\n${noticeWords(fame, at)}`);
  return EXIT.done;
}

export async function show(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("show", argv, {
    json: { type: "boolean" },
    ...WHERE_IGNORED,
  });
  const askId = id("show", positionals[0]);
  const conn = await connect(ctx);
  const { client } = conn;
  const detail = withoutTakenBack(await client.getAsk({ id: askId }));
  if (values.json) json(ctx.stdout, detail);
  else printAsk(ctx, detail);
  if (detail.ask.verdict || detail.history.some((e) => e.type === "ask.taken_back"))
    await markShown(ctx, conn, detail.ask);
  return EXIT.done;
}

/** An answer the person took back is never shown to an agent, only that there was one. */
function withoutTakenBack(detail: AskDetail): AskDetail {
  const last = detail.history.findLastIndex((entry) => entry.type === "ask.taken_back");
  if (last < 0) return detail;
  return {
    ...detail,
    verdicts: detail.verdicts.filter((verdict) => verdict.takenBackAt === undefined),
    history: detail.history.map((entry, i) => {
      if (entry.type !== "ask.answered" || i > last) return entry;
      const { data: _data, ...kept } = entry;
      return kept;
    }),
  };
}

/** The session that reads an ask's answer has read it once it is shown it here. Another's stays
 * unread for it, so looking at someone's ask takes nothing from them. */
async function markShown(ctx: Context, { client, server, stateDir }: Session, ask: Ask) {
  const session = askingSession(ctx.env, ctx.platform)?.id;
  if (!session || readerOf(stateDir, server.url, ask.id) !== session) return;
  try {
    const { letters } = await client.inbox({ project: ask.project, lane: ask.lane, ask: ask.id });
    if (letters.length > 0) await client.ack({ ids: letters.map((letter) => letter.id) });
  } catch {
    // A token that may not read the lane's answers: showby answers reads it with the ask's own.
  }
}

function printAsk(ctx: Context, detail: AskDetail): void {
  line(ctx.stdout, formatAsk(detail.ask));
  const back = detail.history.findLast((entry) => entry.type === "ask.taken_back");
  if (back && detail.ask.state === "open") {
    line(
      ctx.stdout,
      `  no answer now: the person took their answer back at ${back.at}. Do not act on it; their new answer will come as any does.`,
    );
  }
  if (detail.takes.length > 1) line(ctx.stdout, `  takes: ${detail.takes.join(" → ")}`);
  line(ctx.stdout, "  history:");
  for (const entry of detail.history) {
    line(ctx.stdout, `    ${entry.at}  ${historyWords(entry.type, entry.data)}`);
  }
  const attached = attachedFiles(detail.ask.verdict?.answer).length > 0;
  if (detail.ask.files.length > 0 || attached) {
    const what = attached ? "files sent and attached" : "files sent";
    line(ctx.stdout, `  to open the exact ${what}: showby files ${detail.ask.id}`);
  }
}

/** The ask, or for a token that may not read the record, the ask as the hall of fame shows it. */
async function readAsk(client: ShowbyClient, askId: number): Promise<Ask> {
  try {
    return (await client.getAsk({ id: askId })).ask;
  } catch (error) {
    if (!(error instanceof ShowbyError && error.code === "forbidden")) throw error;
    const [entry] = (await client.hall({ id: askId }).catch(() => ({ entries: [] }))).entries;
    if (entry) return entry.ask;
    throw error;
  }
}

// Reserve names the same way even on a case-sensitive disk.
const nameKey = (name: string) => name.normalize().toLowerCase();

/** File names on disk: the names sent, with the file's index in front when two are the same. */
export function savedNames(names: string[]): string[] {
  const safe = names.map((name) => name.replace(/[/\\]/g, "_").replace(/^\.+/, "_") || "file");
  const keys = safe.map(nameKey);
  const reserved = new Set(keys);
  return safe.map((name, index) => {
    const original = keys[index]!;
    if (keys.indexOf(original) === keys.lastIndexOf(original)) return name;
    let candidate = `${index}-${name}`;
    while (reserved.has(nameKey(candidate))) candidate = `${index}-${candidate}`;
    reserved.add(nameKey(candidate));
    return candidate;
  });
}

export async function files(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("files", argv, {
    out: { type: "string" },
    force: { type: "boolean" },
    json: { type: "boolean" },
    ...WHERE_IGNORED,
  });
  const askId = id("files", positionals[0]);
  const { client } = await connect(ctx);
  const ask = await readAsk(client, askId);
  const attached = attachedFiles(ask.verdict?.answer).length > 0;
  if (ask.files.length === 0 && !attached) {
    throw new Exit(EXIT.refused, `Ask ${ask.id} has no files; its words are all there is.`);
  }
  const dir = values.out
    ? resolve(ctx.cwd, values.out)
    : join(stateDir(ctx), "files", String(ask.id));
  const from = `the file ask ${ask.id} sent`;
  const names = savedNames(ask.files.map((file) => file.name));
  const single = ask.files.filter((file) => !file.parts);
  const paths = new Map<number, string>();
  const saves = await saveExact(
    dir,
    single.map((file) => ({
      ...file,
      name: names[file.index]!,
      read: () => client.readFile(ask.id, file.index),
    })),
    values.force,
    from,
  );
  single.forEach((file, i) => paths.set(file.index, saves[i]!));
  // A page of several files is a folder, laid out as it was sent.
  for (const file of ask.files) {
    if (!file.parts) continue;
    const folder = join(dir, names[file.index]!.replace(/\.html?$/i, ""));
    const page = await savePage(client, ask.id, file, folder, values.force, from);
    paths.set(file.index, page);
  }
  const saved = ask.files.map((file) => ({
    index: file.index,
    path: paths.get(file.index)!,
    blob: file.blob,
    kind: file.kind,
  }));
  const answer = await saveAttachments(ctx, client, ask.id, ask.verdict, join(dir, "answer"));
  if (values.json) {
    return json(ctx.stdout, {
      ask: ask.id,
      dir,
      files: saved,
      ...(attached ? { attachments: answer } : {}),
    });
  }
  if (saved.length > 0) {
    line(ctx.stdout, `saved ${count(saved.length, "file")} of ask ${ask.id} as sent:`);
    for (const file of saved) {
      const label = ask.files[file.index]?.label;
      line(ctx.stdout, `  ${label ? `${label}: ` : ""}${file.path}`);
    }
  }
  if (attached) {
    line(ctx.stdout, `saved ${count(answer.length, "file")} attached to the answer:`);
    for (const file of answer) {
      line(ctx.stdout, `  ${file.path ?? `${file.name}, not saved: ${file.problem}`}`);
    }
  }
  return answer.every((file) => file.path) ? EXIT.done : EXIT.error;
}

/** Saves a page and the files it brought under `folder`, and says where the page itself is. */
async function savePage(
  client: ShowbyClient,
  askId: number,
  file: TakeFile,
  folder: string,
  force: boolean | undefined,
  from: string,
): Promise<string> {
  const view = await client.openPage(askId, file.index);
  const folders = new Map<string, Parameters<typeof saveExact>[1]>();
  for (const [path, { blob }] of Object.entries(view.files)) {
    // What the server made to open the page faster was never sent.
    if (!PartPath.safeParse(path).success) continue;
    const at = path.lastIndexOf("/") + 1;
    const own = path === view.entry;
    const list = folders.get(path.slice(0, at)) ?? [];
    folders.set(path.slice(0, at), list);
    list.push({
      name: path.slice(at),
      blob: own ? file.blob : blob,
      read: () => (own ? client.readFile(askId, file.index) : client.readPageFile(view, path)),
    });
  }
  for (const [name, list] of folders) await saveExact(join(folder, name), list, force, from);
  return join(folder, view.entry);
}

/**
 * Saves files exactly as they were sent into `dir`, under their names, and says where. A file
 * already there with the same bytes is kept; a different one is never replaced without `force`.
 */
export async function saveExact(
  dir: string,
  list: { name: string; blob: string; read: () => Promise<Response> }[],
  force: boolean | undefined,
  from: string,
): Promise<string[]> {
  const paths = savedNames(list.map((file) => file.name)).map((name) => join(dir, name));
  const existing = new Set<string>();
  if (!force) {
    for (const [i, file] of list.entries()) {
      const path = paths[i]!;
      if (!existsSync(path)) continue;
      if (!(await sameBytes(path, file.blob))) {
        throw new Exit(
          EXIT.refused,
          `${path} already exists and differs from ${from}, so nothing was saved. Choose an empty folder with --out, or add --force to replace it.`,
        );
      }
      existing.add(path);
    }
  }
  mkdirSync(dir, { recursive: true });
  for (const [i, file] of list.entries()) {
    const path = paths[i]!;
    if (existing.has(path)) continue;
    const response = await file.read();
    if (force) await Bun.write(path, response);
    else await saveNew(path, response, file.blob);
  }
  return paths;
}

/**
 * Saves the files the person attached to an answer, by default under the state folder beside
 * the ask's own files. A file already there with the same bytes is kept. Each that cannot be
 * saved says why, and the rest are still saved.
 */
export async function saveAttachments(
  ctx: Context,
  client: ShowbyClient,
  askId: number,
  verdict: Verdict | undefined,
  dir = join(stateDir(ctx), "files", String(askId), "answer"),
): Promise<SavedAttachment[]> {
  const files = attachedFiles(verdict?.answer);
  if (!verdict || files.length === 0) return [];
  const names = savedNames(files.map((file) => file.name));
  const saved: SavedAttachment[] = [];
  for (const [index, file] of files.entries()) {
    const facts = { index, name: file.name, kind: file.kind, size: file.size };
    const path = join(dir, names[index]!);
    try {
      if (!(existsSync(path) && (await sameBytes(path, file.blob)))) {
        mkdirSync(dir, { recursive: true });
        await Bun.write(path, await client.readAnswerFile(verdict.id, index));
      }
      saved.push({ ...facts, path });
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      saved.push({ ...facts, problem });
    }
  }
  return saved;
}

/** A file can appear after the directory check, even while the download is in progress. */
async function saveNew(path: string, response: Response, blob: string): Promise<void> {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    await response.body?.cancel();
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (await sameBytes(path, blob)) return;
    throw new Exit(
      EXIT.refused,
      `${path} appeared during the download and was left untouched. Choose an empty folder with --out, or add --force to replace it.`,
    );
  }
  try {
    await Bun.write(Bun.file(fd), response);
  } finally {
    closeSync(fd);
  }
}

async function sameBytes(path: string, sha256: string): Promise<boolean> {
  try {
    const hasher = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
    return hasher.digest("hex") === sha256;
  } catch {
    return false; // a folder, or a file that cannot be read
  }
}

export async function withdraw(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("withdraw", argv, WHERE_IGNORED);
  const askId = id("withdraw", positionals[0]);
  const { client } = await connect(ctx);
  const ask = await client.withdraw({ id: askId });
  line(
    ctx.stdout,
    `withdrew ${ask.kind === "fyi" ? "fyi" : "ask"} ${ask.id} from lane ${where(ask)}`,
  );
  return EXIT.done;
}

export async function held(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("held", argv, { json: { type: "boolean" } });
  const session = await connect(ctx);
  const { client, server } = session;
  const { asks } = await client.held();
  const wakes = listHoldWakes(session.stateDir).filter((hold) => hold.server === server.url);
  // The patterns need the watch scope; a review-only token still lists the asks.
  const heldLanes = await client.getSettings().then(
    (settings) => settings.heldLanes,
    () => undefined,
  );
  if (values.json) {
    const holdWakes = wakes.map(({ pattern, command }) => ({ pattern, command }));
    return json(ctx.stdout, { heldLanes, holdWakes, asks });
  }
  if (heldLanes) {
    line(
      ctx.stdout,
      heldLanes.length > 0
        ? `held lanes: ${heldLanes.join(", ")}`
        : 'no lanes are held; hold a project\'s lanes with: showby hold "intern/*"',
    );
  }
  for (const hold of wakes) line(ctx.stdout, `  "${hold.pattern}" wakes: ${hold.command}`);
  if (asks.length === 0) line(ctx.stdout, "nothing is waiting for a second look");
  else for (const ask of asks) line(ctx.stdout, askRow(ask));
  return EXIT.done;
}

export async function release(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("release", argv, {
    question: { type: "string" },
    ...WHERE_IGNORED,
  });
  const askId = id("release", positionals[0]);
  const { client } = await connect(ctx);
  const ask = await client.release({ id: askId, question: values.question });
  line(ctx.stdout, `released: ${askState(ask)}`);
  return EXIT.done;
}

export async function returnAsk(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("return", argv, {
    reason: { type: "string" },
    ...WHERE_IGNORED,
  });
  const askId = id("return", positionals[0]);
  if (!values.reason?.trim()) {
    throw new Exit(
      EXIT.error,
      'showby return needs --reason, such as: showby return 12 --reason "Too dark"',
    );
  }
  const { client } = await connect(ctx);
  const ask = await client.return({ id: askId, reason: values.reason });
  line(ctx.stdout, `returned ask ${ask.id} to lane ${where(ask)}`);
  return EXIT.done;
}
