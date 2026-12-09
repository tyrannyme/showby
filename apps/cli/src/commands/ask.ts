// ask: upload the files the server lacks, ask, and optionally store a wake or wait.
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  type AskInput,
  type Choice,
  type FileInput,
  FYI_MAX_CHARS,
  type ShowbyClient,
} from "@showby/protocol";
import { parse } from "../args.ts";
import { resolveWhere, where, type Where } from "../config.ts";
import { EXIT, Exit, json, line, type Context, type Out } from "../context.ts";
import { askState, choiceList, count } from "../print.ts";
import { connect } from "../session.ts";
import { addWake, lockHolder } from "../waker/store.ts";
import { maybeHintIcon } from "./icon.ts";
import { finishWait } from "./letters.ts";

/** SHA-256 of a file, read as a stream so large clips never sit in memory. */
export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

/** A, B, … Z, then the --label values in their place where given. */
export function optionLabels(n: number, labels: string[] = []): string[] {
  return Array.from({ length: n }, (_, i) => labels[i] ?? String.fromCharCode(65 + i));
}

export interface UploadedFile {
  path: string;
  input: FileInput;
  uploaded: boolean;
}

/** Files at least this big say how their upload is going. */
const SHOW_PROGRESS_BYTES = 64 * 1024 ** 2;

const mb = (bytes: number) => (bytes / 1024 ** 2).toFixed(0);

/** Hashes each file and uploads only those the server does not hold. */
export async function uploadFiles(
  client: ShowbyClient,
  paths: string[],
  labels: (string | undefined)[] = [],
  progress?: Out,
): Promise<UploadedFile[]> {
  const out: UploadedFile[] = [];
  for (const [i, path] of paths.entries()) {
    const sha = await sha256File(path);
    const file = Bun.file(path);
    let uploaded = false;
    if (!(await client.hasBlob(sha))) {
      const name = basename(path);
      const onProgress =
        progress && file.size >= SHOW_PROGRESS_BYTES
          ? ({ sent, total }: { sent: number; total: number }) =>
              line(progress, `uploading ${name}: ${mb(sent)} of ${mb(total)} MB`)
          : undefined;
      await client.putBlob(sha, file, onProgress ? { onProgress } : undefined);
      uploaded = true;
    }
    const input: FileInput = { name: basename(path), blob: sha };
    const mime = file.type.split(";")[0];
    if (mime && mime !== "application/octet-stream") input.mime = mime;
    const label = labels[i];
    if (label) input.label = label;
    out.push({ path, input, uploaded });
  }
  return out;
}

export function checkFiles(cwd: string, names: string[]): string[] {
  return names.map((name) => {
    const path = resolve(cwd, name);
    if (!existsSync(path) || !statSync(path).isFile()) {
      throw new Exit(EXIT.error, `There is no file at ${name}. Check the path and ask again.`);
    }
    return path;
  });
}

export interface AskRequest {
  where: Where;
  /** An ask to answer (the default), or an fyi to look at. */
  kind?: "ask" | "fyi";
  question: string;
  paths: string[];
  fileLabels: (string | undefined)[];
  choices: Choice[];
  note?: string;
  thing?: string;
  after?: number;
  wake?: string;
  json: boolean;
}

/** Connects, uploads what the server lacks, asks, stores any wake, and prints the result. */
export async function submitAsk(ctx: Context, request: AskRequest) {
  const { project, lane } = request.where;
  const { client, server, stateDir } = await connect(ctx);
  const files = await uploadFiles(client, request.paths, request.fileLabels, ctx.stderr);
  const input: AskInput = {
    project,
    lane,
    kind: request.kind ?? "ask",
    question: request.question,
    files: files.map((file) => file.input),
  };
  if (request.note) input.note = request.note;
  if (request.thing) input.thing = request.thing;
  if (request.after !== undefined) input.after = request.after;
  if (request.choices.length > 0) input.choices = request.choices;

  // The wake command is kept out of `input` on purpose: it never leaves this machine (B5).
  const result = await client.ask(input);
  const created = result.ask;
  if (input.kind === "fyi" && created.kind !== "fyi") {
    // A Showby from before fyis reads this as an ask; take it back at once.
    await client.withdraw({ id: created.id }).catch(() => {});
    throw new Exit(
      EXIT.refused,
      `The Showby at ${server.url} is too old to take an fyi, so nothing was sent. Update it, then send the fyi again.`,
    );
  }
  for (const warning of result.warnings) line(ctx.stderr, `warning: ${warning}`);

  let wakePath: string | undefined;
  if (request.wake) {
    wakePath = addWake(stateDir, {
      server: server.url,
      project: created.project,
      lane: created.lane,
      askId: created.id,
      command: request.wake,
      cwd: resolve(ctx.cwd),
      createdAt: new Date().toISOString(),
    });
    if (ctx.background && lockHolder(stateDir) === undefined) {
      const log = join(stateDir, "waker.log");
      ctx.background(["waker"], log);
      line(ctx.stderr, `Started a waker in the background; its log is ${log}`);
    }
  }

  const summary = {
    ...result,
    uploaded: files.filter((file) => file.uploaded).map((file) => file.input.name),
    wake: wakePath ? { file: wakePath } : undefined,
  };
  if (!request.json) {
    line(ctx.stdout, askState(created));
    line(ctx.stdout, `  lane: ${where(created)}`);
    if (created.choices.length > 0) {
      line(ctx.stdout, `  choices: ${choiceList(created.choices)}`);
    }
    for (const id of result.replaced) line(ctx.stdout, `  replaces ask ${id}`);
    if (wakePath) line(ctx.stdout, `  wake: runs when the answer arrives (${wakePath})`);
  }
  return { created, client, server, summary };
}

export async function ask(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("ask", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    thing: { type: "string" },
    after: { type: "string" },
    choice: { type: "string", multiple: true },
    options: { type: "boolean" },
    label: { type: "string", multiple: true },
    note: { type: "string" },
    wake: { type: "string" },
    wait: { type: "boolean" },
    json: { type: "boolean" },
  });
  const [question, ...names] = positionals;
  if (!question?.trim() || (names.length === 0 && (values.choice ?? []).length === 0)) {
    throw new Exit(
      EXIT.error,
      [
        'showby ask needs a question and at least one file, such as: showby ask "Which logo?" a.png b.png',
        'A decision in words needs no file when it names its choices: showby ask "Ship it today?" --choice Yes --choice No',
        'To tell the person something with nothing to answer, send an fyi: showby fyi "<line>"',
      ].join("\n"),
    );
  }
  if (values.options && names.length === 0) {
    throw new Exit(EXIT.error, "--options makes each file a choice, but there are no files.");
  }
  const after = values.after === undefined ? undefined : Number(values.after);
  if (after !== undefined && !Number.isInteger(after)) {
    throw new Exit(EXIT.error, `--after takes an ask id, such as 12; got "${values.after}".`);
  }
  const paths = checkFiles(ctx.cwd, names);
  const labels = values.label ?? [];
  if (labels.length > paths.length) {
    throw new Exit(
      EXIT.error,
      `There are ${count(labels.length, "--label value")} for ${count(paths.length, "file")}; give one per file at most.`,
    );
  }
  const fileLabels = values.options ? optionLabels(paths.length, labels) : labels;
  const choices: Choice[] = values.options
    ? fileLabels.map((label, file) => ({ label: label as string, file }))
    : [];
  for (const label of values.choice ?? []) choices.push({ label });
  for (const warning of askAdvice(question, choices.length))
    line(ctx.stderr, `warning: ${warning}`);

  const { created, client, server, summary } = await submitAsk(ctx, {
    where: resolveWhere(ctx, values),
    question,
    paths,
    fileLabels,
    choices,
    note: values.note,
    thing: values.thing,
    after,
    wake: values.wake,
    json: values.json ?? false,
  });
  maybeHintIcon(ctx, server.url, summary);
  if (values.wait) {
    return finishWait(ctx, client, {
      project: created.project,
      lane: created.lane,
      ask: created.id,
      json: values.json ?? false,
      extra: summary,
    });
  }
  if (values.json) json(ctx.stdout, summary);
  return EXIT.done;
}

/** A question longer than this takes study, not a glance. */
const LONG_QUESTION = 140;

/** What would make the ask quicker to answer, said before it is sent. */
export function askAdvice(question: string, choices: number): string[] {
  const advice: string[] = [];
  if (question.trim().length > LONG_QUESTION) {
    advice.push(
      `The question is ${question.trim().length} characters. The person answers at a glance: ask one thing in one short sentence, and put context in --note.`,
    );
  }
  if (choices === 0) {
    advice.push(
      "This ask offers no choices, so the person must type an answer. For a yes-or-no question add --choice Yes --choice No; to pick among the files add --options.",
    );
  }
  return advice;
}

export async function fyi(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("fyi", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    thing: { type: "string" },
    after: { type: "string" },
    label: { type: "string", multiple: true },
    json: { type: "boolean" },
  });
  const [text, ...names] = positionals;
  if (!text?.trim()) {
    throw new Exit(
      EXIT.error,
      'showby fyi needs one short line, such as: showby fyi "Title screen merged: loads in 0.4 s"',
    );
  }
  if (text.trim().length > FYI_MAX_CHARS) {
    throw new Exit(
      EXIT.refused,
      `An fyi is one line of at most ${FYI_MAX_CHARS} characters; this one has ${text.trim().length}. Say what happened in one short sentence, and show the rest as a file.`,
    );
  }
  const after = values.after === undefined ? undefined : Number(values.after);
  if (after !== undefined && !Number.isInteger(after)) {
    throw new Exit(EXIT.error, `--after takes an fyi's id, such as 12; got "${values.after}".`);
  }
  const paths = checkFiles(ctx.cwd, names);
  const labels = values.label ?? [];
  if (labels.length > paths.length) {
    throw new Exit(
      EXIT.error,
      `There are ${count(labels.length, "--label value")} for ${count(paths.length, "file")}; give one per file at most.`,
    );
  }
  const { summary } = await submitAsk(ctx, {
    where: resolveWhere(ctx, values),
    kind: "fyi",
    question: text.trim(),
    paths,
    fileLabels: labels,
    choices: [],
    thing: values.thing,
    after,
    json: values.json ?? false,
  });
  if (values.json) json(ctx.stdout, summary);
  return EXIT.done;
}
