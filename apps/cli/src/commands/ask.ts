import { accessSync, constants, existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  type AskInput,
  type Choice,
  DESCRIPTION_MAX_CHARS,
  type FileInput,
  FYI_MAX_CHARS,
  QUICK,
  type ShowbyClient,
  ShowbyError,
} from "@showby/protocol";
import { probe, type Probed, videoCodec } from "@showby/core";
import { bitrateWarning, readyClips } from "../clips.ts";
import { parse } from "../args.ts";
import { resolveWhere, where, type Where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context, type Out } from "../context.ts";
import { askState, choiceList, count } from "../print.ts";
import { connect } from "../session.ts";
import { askingSession, threadOf } from "../waker/asker.ts";
import { addWake, rememberReader, wakerRunning } from "../waker/store.ts";
import { fullyTransparent } from "../png.ts";
import { isPageFolder, type PageFiles, readyPages } from "../page.ts";
import { makePoster } from "../poster.ts";
import { refuseSilence } from "../silence.ts";
import { maybeHintIcon } from "./icon.ts";
import { finishWait } from "./letters.ts";
import { defaultWake } from "./wake.ts";
import { snoozeTime } from "../when.ts";

/** SHA-256 of a file, read as a stream so large clips never sit in memory. */
export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

export function optionLabels(n: number, labels: string[] = []): string[] {
  return Array.from({ length: n }, (_, i) => labels[i] ?? String.fromCharCode(65 + i));
}

export interface UploadedFile {
  input: FileInput;
  uploaded: boolean;
}

/** Files at least this big say how their upload is going. */
const SHOW_PROGRESS_BYTES = 64 * 1024 ** 2;

const mb = (bytes: number) => (bytes / 1024 ** 2).toFixed(0);

export async function uploadFiles(
  client: ShowbyClient,
  paths: string[],
  labels: (string | undefined)[] = [],
  progress?: Out,
  /** Send each clip's still beside it, for its thumbnail. */
  posters = false,
  /** What the pages among them bring, by index. */
  pages: Map<number, PageFiles> = new Map(),
): Promise<UploadedFile[]> {
  const out: UploadedFile[] = [];
  for (const [i, path] of paths.entries()) {
    const sha = await sha256File(path);
    const file = Bun.file(path);
    const page = pages.get(i);
    const name = page?.name ?? basename(path);
    const uploaded = !(await client.hasBlob(sha));
    if (uploaded) {
      const onProgress =
        progress && file.size >= SHOW_PROGRESS_BYTES
          ? ({ sent, total }: { sent: number; total: number }) =>
              line(progress, `uploading ${name}: ${mb(sent)} of ${mb(total)} MB`)
          : undefined;
      await client.putBlob(sha, file, onProgress ? { onProgress } : undefined);
    }
    const input: FileInput = { name, blob: sha };
    const mime = file.type.split(";")[0];
    if (mime && mime !== "application/octet-stream") input.mime = mime;
    const label = labels[i];
    if (label) input.label = label;
    if (posters && mime?.startsWith("video/")) {
      const still = await makePoster(path);
      if (still) {
        const poster = new Bun.CryptoHasher("sha256").update(still).digest("hex");
        if (!(await client.hasBlob(poster))) await client.putBlob(poster, still);
        input.poster = poster;
      }
    }
    if (page && page.files.length > 0)
      input.parts = { entry: page.entry, files: await uploadParts(client, page.files) };
    out.push({ input, uploaded });
  }
  return out;
}

/** How many of a page's files go up at once: most are small, so the round trips are the wait. */
const PARTS_AT_ONCE = 6;

async function uploadParts(client: ShowbyClient, files: PageFiles["files"]) {
  const parts: NonNullable<FileInput["parts"]>["files"] = [];
  const left = [...files.entries()];
  const work = async () => {
    for (let next = left.shift(); next; next = left.shift()) {
      const [index, { path, file }] = next;
      const blob = await sha256File(file);
      if (!(await client.hasBlob(blob))) await client.putBlob(blob, Bun.file(file));
      parts[index] = { path, blob };
    }
  };
  await Promise.all(Array.from({ length: PARTS_AT_ONCE }, work));
  return parts;
}

function filesAndAfter(
  ctx: Context,
  what: "an ask id" | "an fyi's id",
  names: string[],
  values: { after?: string; label?: string[] },
) {
  const after = values.after === undefined ? undefined : Number(values.after);
  if (after !== undefined && !Number.isInteger(after)) {
    throw new Exit(EXIT.error, `--after takes ${what}, such as 12; got "${values.after}".`);
  }
  const paths = checkFiles(ctx.cwd, names, true);
  const labels = values.label ?? [];
  if (labels.length > paths.length) {
    throw new Exit(
      EXIT.error,
      `There are ${count(labels.length, "--label value")} for ${count(paths.length, "file")}; give one per file at most.`,
    );
  }
  return { after, paths, labels };
}

/** `sites`: a folder with an index.html is taken too, as a page with all its files. */
export function checkFiles(cwd: string, names: string[], sites = false): string[] {
  return names.map((name) => {
    const path = resolve(cwd, name);
    if (!existsSync(path)) {
      throw new Exit(EXIT.error, `There is no file at ${name}. Check the path and ask again.`);
    }
    if (sites && isPageFolder(path)) return path;
    if (!statSync(path).isFile()) {
      throw new Exit(
        EXIT.error,
        `${name} is a folder, not a file. Name the files in it one by one, such as ${join(name, "a.png")}.${sites ? " A folder with an index.html is sent whole, as one page." : ""}`,
      );
    }
    try {
      accessSync(path, constants.R_OK);
    } catch {
      throw new Exit(
        EXIT.error,
        `The file ${name} cannot be read; check its permissions, or send another file.`,
      );
    }
    return path;
  });
}

/** Refuses, before anything is uploaded, what would show the person nothing: a clip whose video
 * browsers cannot play (read from its container's header), or a PNG with no visible pixel. One
 * it cannot read, or whose codec is not known here, goes through. */
export async function checkTakes(paths: string[], quick = false): Promise<Probed[]> {
  const probes: Probed[] = [];
  for (const path of paths) {
    const file = Bun.file(path);
    const probed = await probe({
      name: basename(path),
      size: file.size,
      read: async (offset, length) => file.slice(offset, offset + length).bytes(),
    });
    probes.push(probed);
    const { mime, video, duration } = probed;
    const name = basename(path);
    if (mime === "image/png" && fullyTransparent(await file.bytes())) {
      throw new Exit(
        EXIT.refused,
        [
          `Every pixel of ${name} is fully transparent (alpha 0), so the person would see an empty picture. A screenshot often keeps an unused alpha channel this way.`,
          "Drop the alpha channel and send that instead, such as:",
          `  ffmpeg -i ${name} -pix_fmt rgb24 ${name.replace(/\.[^.]+$/, "")}-opaque.png`,
          "  magick in.png -alpha off out.png",
        ].join("\n"),
      );
    }
    // The server refuses it too; saying so here saves the upload.
    if (quick && duration !== undefined && duration > QUICK.maxSeconds) {
      throw new Exit(
        EXIT.refused,
        `A quick clip or sound is at most ${QUICK.maxSeconds} s; ${name} is ${duration.toFixed(1)} s. Cut it shorter, or ask without --quick.`,
      );
    }
    const codec = video === undefined ? undefined : videoCodec(video, probed.profile);
    const stem = name.replace(/\.[^.]+$/, "");
    if (mime === "video/x-matroska" && codec?.plays) {
      throw new Exit(
        EXIT.refused,
        [
          `${name} is a Matroska file, which Safari and every iPhone cannot play, so the person or a friend would see "This browser cannot play ${name}".`,
          "Send the same video in an MP4 instead; nothing is encoded again:",
          `  ffmpeg -i ${name} -c copy -movflags +faststart ${stem}.mp4`,
        ].join("\n"),
      );
    }
    if (!codec || codec.plays) continue;
    throw new Exit(
      EXIT.refused,
      [
        `${name} is ${codec.name} video (${video}), which an iPhone or some browsers cannot play, so the person or a friend could see "This browser cannot play ${name}".`,
        "Encode it as 8-bit H.264 or VP9 and send that instead, such as:",
        `  ffmpeg -i ${name} -c:v libopenh264 -pix_fmt yuv420p ${stem}-h264.mp4   (or -c:v libx264)`,
        `  ffmpeg -i ${name} -c:v libvpx-vp9 ${stem}.webm`,
      ].join("\n"),
    );
  }
  return probes;
}

export interface AskRequest {
  where: Where;
  kind?: "ask" | "fyi" | "quick";
  question: string;
  paths: string[];
  fileLabels: (string | undefined)[];
  choices: Choice[];
  /** The person may pick any number of the choices. */
  multi?: boolean;
  note?: string;
  thing?: string;
  after?: number;
  /** Ask even though it repeats a recent ask. */
  again?: boolean;
  /** Made already put back: until then, or for these minutes. */
  snooze?: { until: string } | { minutes: number };
  wake?: string;
  /** Where the wake came from when the ask did not name one. */
  wakeFrom?: string;
  /** The session the ask was made in, which alone reads its answer. */
  session?: string;
  json: boolean;
}

/** With a remote Showby nothing else runs the wakes, so start a waker if none holds the lock. */
export function ensureWaker(ctx: Context, stateDir: string): void {
  if (!ctx.background || wakerRunning(stateDir)) return;
  const log = join(stateDir, "waker.log");
  ctx.background(["waker"], log);
  line(ctx.stderr, `Started a waker in the background; its log is ${log}`);
}

export async function submitAsk(ctx: Context, request: AskRequest) {
  const { project, lane } = request.where;
  const paths = request.paths.map((path) => (isPageFolder(path) ? join(path, "index.html") : path));
  const probes = await checkTakes(paths, request.kind === "quick");
  await refuseSilence(paths, probes);
  const pages = readyPages(request.paths, ctx.stderr);
  for (const [i, path] of paths.entries()) {
    const warning = bitrateWarning(basename(path), Bun.file(path).size, probes[i]!);
    if (warning) line(ctx.stderr, warning);
  }
  const { client, server, stateDir } = await connect(ctx);
  const clips = await readyClips(paths, probes, ctx.stderr);
  const files = await uploadFiles(
    client,
    clips.paths,
    request.fileLabels,
    ctx.stderr,
    true,
    pages,
  ).finally(() => clips.done());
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
  if (request.again) input.again = true;
  if (request.choices.length > 0) input.choices = request.choices;
  if (request.multi) input.multi = true;
  if (request.snooze && "until" in request.snooze) input.snoozeUntil = request.snooze.until;
  if (request.snooze && "minutes" in request.snooze) input.snoozeMinutes = request.snooze.minutes;

  // The wake command is kept out of `input` on purpose: it never leaves this machine.
  const result = await client.ask(input).catch((error: unknown) => {
    // A Showby from before quick asks refuses the kind it does not know.
    if (
      input.kind === "quick" &&
      error instanceof ShowbyError &&
      error.code === "invalid" &&
      /kind/.test(error.message)
    ) {
      throw new Exit(
        EXIT.refused,
        `The Showby at ${server.url} is too old to take a quick ask. Update it, or ask without --quick.`,
      );
    }
    throw error;
  });
  const created = result.ask;
  // A Showby from before fyis reads one as an ask, and one from before several picks lets the
  // person pick one; take it back at once.
  const tooOld =
    input.kind === "fyi" && created.kind !== "fyi"
      ? "an fyi"
      : input.multi && !created.multi
        ? "an ask with several picks"
        : request.snooze && !created.snoozedUntil
          ? "an ask made put back"
          : input.files.some((file, i) => file.parts && !created.files[i]?.parts)
            ? "a page with files of its own"
            : undefined;
  if (tooOld) {
    const withdrawn = await client.withdraw({ id: created.id }).catch(() => undefined);
    const reason = `The Showby at ${server.url} is too old to take ${tooOld}.`;
    if (withdrawn?.id !== created.id || withdrawn.state !== "withdrawn") {
      throw new Exit(
        EXIT.refused,
        `${reason} It created ask ${created.id} instead. Withdrawal could not be confirmed. Run showby withdraw ${created.id} to take it back.`,
      );
    }
    throw new Exit(
      EXIT.refused,
      `${reason} The CLI withdrew ask ${created.id}. Update the server, then send it again.`,
    );
  }
  for (const warning of result.warnings) line(ctx.stderr, `warning: ${warning}`);

  // The thread the wake sends to reads the answer, and is rung once while it has anything unread;
  // without one, the session that asked reads it.
  const thread = request.wake ? threadOf(request.wake) : undefined;
  const reader = thread ? `t3:${thread}` : request.session;
  // A token from the environment is this agent's own; the waker and the reader read with it.
  const token = server.token && server.token === ctx.env.SHOWBY_TOKEN ? server.token : undefined;
  if (reader) rememberReader(stateDir, server.url, created, reader, token);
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
      ...(reader ? { session: reader } : {}),
      ...(thread ? { doorbell: true } : {}),
      ...(token ? { token } : {}),
    });
    ensureWaker(ctx, stateDir);
  }

  const summary = {
    ...result,
    uploaded: files.filter((file) => file.uploaded).map((file) => file.input.name),
    wake: wakePath
      ? { file: wakePath, ...(request.wakeFrom ? { from: request.wakeFrom } : {}) }
      : undefined,
  };
  if (!request.json) {
    line(ctx.stdout, askState(created), `  lane: ${where(created)}`);
    if (created.choices.length > 0) {
      line(ctx.stdout, `  choices: ${choiceList(created)}`);
    }
    for (const id of result.replaced) line(ctx.stdout, `  replaces ask ${id}`);
    if (wakePath) {
      const from = request.wakeFrom ? `${request.wakeFrom}, ` : "";
      const when = thread
        ? "rung when the answer arrives, unless it was rung for something it has not read"
        : "runs when the answer arrives";
      line(ctx.stdout, `  wake: ${from}${when} (${wakePath})`);
      if (reader !== request.session)
        line(ctx.stdout, `  read by: T3 Code thread (${thread}), which the wake sends to`);
    }
  }
  return { created, client, server, summary };
}

type Token = ReturnType<typeof parse>["tokens"][number];

/**
 * Pairs each --about with what was named just before it: a file, a --label (which names the
 * file of its turn) or a --choice. Returns the descriptions of the files and of the choices.
 */
export function abouts(tokens: Token[]) {
  const files: (string | undefined)[] = [];
  const choices: (string | undefined)[] = [];
  let positionals = 0;
  let labels = 0;
  let target: { list: (string | undefined)[]; index: number; name: string } | undefined;
  for (const token of tokens) {
    if (token.kind === "positional") {
      // The first is the question.
      if (positionals++ > 0) target = { list: files, index: positionals - 2, name: token.value };
    } else if (token.kind === "option" && token.name === "label") {
      target = { list: files, index: labels++, name: `--label ${token.value}` };
    } else if (token.kind === "option" && token.name === "choice") {
      target = { list: choices, index: choices.length, name: `--choice ${token.value}` };
      choices.push(undefined);
    } else if (token.kind === "option" && token.name === "about") {
      const text = (token.value ?? "").trim();
      if (!target) {
        throw new Exit(
          EXIT.error,
          "--about describes the option just before it, but nothing comes before this one. Put it right after a file, a --label or a --choice.",
        );
      }
      if (target.list[target.index] !== undefined) {
        throw new Exit(
          EXIT.error,
          `${target.name} has two --about; give each option one short description.`,
        );
      }
      if (!text) throw new Exit(EXIT.error, `The --about after ${target.name} is empty.`);
      if (text.length > DESCRIPTION_MAX_CHARS) {
        throw new Exit(
          EXIT.refused,
          `The --about after ${target.name} is ${text.length} characters; an option's description is at most ${DESCRIPTION_MAX_CHARS}. Say what picking it means in one short line, and put what the options share in --note.`,
        );
      }
      target.list[target.index] = text;
    }
  }
  return { files, choices };
}

export async function ask(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals, tokens } = parse("ask", argv, {
    ...WHERE_FLAGS,
    thing: { type: "string" },
    after: { type: "string" },
    choice: { type: "string", multiple: true },
    options: { type: "boolean" },
    label: { type: "string", multiple: true },
    about: { type: "string", multiple: true },
    note: { type: "string" },
    quick: { type: "boolean" },
    multi: { type: "boolean" },
    again: { type: "boolean" },
    "snooze-until": { type: "string" },
    "snooze-for": { type: "string" },
    wake: { type: "string" },
    "no-wake": { type: "boolean" },
    wait: { type: "boolean" },
    json: { type: "boolean" },
  });
  const [question, ...names] = positionals;
  const quick = values.quick ?? false;
  if (quick && values.options) {
    throw new Exit(
      EXIT.error,
      "A quick ask shows one file at most, so it has no --options. Give its two answers with --choice, or none for Yes and No.",
    );
  }
  if (quick && values.multi) {
    throw new Exit(
      EXIT.error,
      "A quick ask takes one of two answers, so it has no --multi. To let the person pick several, ask without --quick.",
    );
  }
  if (!question?.trim() || (!quick && names.length === 0 && (values.choice ?? []).length === 0)) {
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
  const { after, paths, labels } = filesAndAfter(ctx, "an ask id", names, values);
  const about = abouts(tokens);
  if (!values.options && about.files.some(Boolean)) {
    throw new Exit(
      EXIT.error,
      "--about after a file describes it as an option, so add --options. To describe a named choice, put --about right after its --choice.",
    );
  }
  const described = (choice: Choice, description?: string) =>
    description ? { ...choice, description } : choice;
  const fileLabels = values.options ? optionLabels(paths.length, labels) : labels;
  const choices: Choice[] = values.options
    ? fileLabels.map((label, file) =>
        described({ label: label as string, file }, about.files[file]),
      )
    : [];
  for (const [i, label] of (values.choice ?? []).entries())
    choices.push(described({ label }, about.choices[i]));
  if (values.multi && choices.length < 2) {
    throw new Exit(
      EXIT.error,
      `--multi lets the person pick several choices, but this ask has ${count(choices.length, "choice")}. Offer at least two with --choice, or the files with --options.`,
    );
  }
  if (!quick) {
    for (const warning of askAdvice(question, choices, values.note))
      line(ctx.stderr, `warning: ${warning}`);
  }

  const quiet = { until: values["snooze-until"], for: values["snooze-for"] };
  const snooze =
    quiet.until === undefined && quiet.for === undefined
      ? undefined
      : snoozeTime("ask", quiet, new Date(), { until: "--snooze-until", for: "--snooze-for" });
  if (values.wake !== undefined && values["no-wake"]) {
    throw new Exit(EXIT.error, "Give --wake COMMAND or --no-wake, not both.");
  }
  const at = resolveWhere(ctx, values);
  const session = askingSession(ctx.env, ctx.platform);
  const fallback =
    values.wake === undefined && !values["no-wake"] ? defaultWake(ctx, at, session) : undefined;
  const { created, client, server, summary } = await submitAsk(ctx, {
    where: at,
    ...(quick ? { kind: "quick" as const } : {}),
    question,
    paths,
    fileLabels,
    choices,
    multi: values.multi ?? false,
    note: values.note,
    thing: values.thing,
    after,
    again: values.again ?? false,
    ...(snooze ? { snooze } : {}),
    wake: values.wake ?? fallback?.command,
    wakeFrom: fallback?.from,
    session: session?.id,
    json: values.json ?? false,
  });
  maybeHintIcon(ctx, server.url, summary);
  if (values.wait) {
    return finishWait(ctx, client, {
      project: created.project,
      lane: created.lane,
      ask: created.id,
      follow: created,
      json: values.json ?? false,
      extra: summary,
    });
  }
  return values.json ? json(ctx.stdout, summary) : EXIT.done;
}

/** A question longer than this takes study, not a glance. */
const LONG_QUESTION = 140;

/** Whether the note seems to go through the options one by one, as in "A: … B: …". */
function noteListsOptions(note: string, choices: Choice[]): boolean {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const listed = choices.filter((choice, i) => {
    const names = [String.fromCharCode(65 + i), choice.label].map(escape).join("|");
    return new RegExp(`(^|[\\s(])(${names})(:|\\))\\s`, "i").test(note);
  });
  return listed.length >= 2;
}

/** What would make the ask quicker to answer, said before it is sent. */
export function askAdvice(question: string, choices: Choice[], note?: string): string[] {
  const advice: string[] = [];
  if (question.trim().length > LONG_QUESTION) {
    advice.push(
      `The question is ${question.trim().length} characters. The person answers at a glance: ask one thing in one short sentence, and put context in --note.`,
    );
  }
  if (note && choices.length >= 2 && noteListsOptions(note, choices)) {
    advice.push(
      'The note seems to describe the options one by one ("A: …, B: …"). Put what each one means in an --about right after it, and keep the note to what they share and what the answer decides.',
    );
  }
  if (choices.length === 0) {
    advice.push(
      "This ask offers no choices, so the person must type an answer. For a yes-or-no question add --choice Yes --choice No; to pick among the files add --options.",
    );
  }
  return advice;
}

export async function fyi(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("fyi", argv, {
    ...WHERE_FLAGS,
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
  const { after, paths, labels } = filesAndAfter(ctx, "an fyi's id", names, values);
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
  return values.json ? json(ctx.stdout, summary) : EXIT.done;
}
