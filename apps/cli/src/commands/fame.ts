// The hall of fame: asks the person marked as models of a good ask. An agent reads them before
// it makes an ask of the same kind, and the lane that made one writes how it made it.
import {
  type Ask,
  FILE_NOUNS,
  type HallEntry,
  pickLabels,
  quoted,
  type ShowbyClient,
} from "@showby/protocol";
import { id, parse } from "../args.ts";
import { resolveWhere, type Where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { count, sizeWords, verdictWords } from "../print.ts";
import { connect, type Reading } from "../session.ts";

export const FAME_USAGE = `showby fame [--json]
showby fame <id> [--json]
showby fame how <id> "<how you made it>" [--project P] [--lane L]
showby fame how <id> --clear [--project P] [--lane L]`;

/** How a maker might write how, in the help and in the notice. */
const HOW_EXAMPLE =
  "One decision. Three full-size mockups, one per option. One --about line each; the note says what the pick decides and recommends one.";

export const FAME_DETAILS = `With no id, lists the hall: each ask's id, question, project, what it shows and why the person
marked it. With an id, prints that ask whole: its question, note, choices, files, what the person
chose, why it is a model and how its maker made it. Read one before you make an ask like it;
showby files <id> saves its files so you can open them. Every agent may read every project's.
how      only for the lane that made the ask: write or replace how you made it, in a few lines
         another agent can copy (the method, not the story). --clear takes it away. The person may
         write, replace or clear it too, naming that lane with --project and --lane. Such as:
         showby fame how 12 "One decision. Three full-size mockups, one per option. One --about
         line each; the note says what the pick decides and recommends one. Every picture checked
         at full size and as a thumbnail before asking."`;

/** What an ask shows, in a few words: "7 pictures, 7 choices", "1 clip, yes or no". */
export function showsWords(ask: Ask): string {
  const kinds = new Map<string, number>();
  for (const file of ask.files) {
    const kind = Object.hasOwn(FILE_NOUNS, file.kind) ? file.kind : "file";
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const files = [...kinds].map(([kind, n]) => count(n, ...(FILE_NOUNS[kind] ?? ["file", "files"])));
  const labels = ask.choices.map((choice) => choice.label.toLowerCase());
  const choices =
    labels.length === 2 && labels[0] === "yes" && labels[1] === "no"
      ? "yes or no"
      : count(ask.choices.length, "choice") + (ask.multi ? ", pick any" : "");
  return [files.length > 0 ? files.join(", ") : "words only", choices].join(", ");
}

/** The files, as an agent copying the method needs them: kind, count, length and size. */
function filesWords(ask: Ask): string {
  if (ask.files.length === 0) return "none: a decision in words";
  const kinds = new Map<string, typeof ask.files>();
  for (const file of ask.files) kinds.set(file.kind, [...(kinds.get(file.kind) ?? []), file]);
  const parts = [...kinds].map(([kind, list]) => {
    const [one, many] = FILE_NOUNS[kind] ?? [`${kind} file`, `${kind} files`];
    const lengths = list.flatMap((file) => (file.duration === undefined ? [] : [file.duration]));
    const length =
      lengths.length === 0
        ? ""
        : lengths.length === 1
          ? ` of ${+lengths[0]!.toFixed(1)} s`
          : ` of ${+Math.min(...lengths).toFixed(1)} to ${+Math.max(...lengths).toFixed(1)} s`;
    return `${count(list.length, one, many)}${length}`;
  });
  const each = ask.choices.filter((choice) => choice.file !== undefined).length;
  const perChoice =
    each === ask.files.length && each === ask.choices.length ? ", one per choice" : "";
  const size = sizeWords(ask.files.reduce((sum, file) => sum + file.size, 0));
  return `${parts.join(", ")}${perChoice}, ${size} in all`;
}

const day = (at: string) => at.slice(0, 10);

/** What was chosen; an agent is never sent the person's words or files with it. */
function chosenWords(ask: Ask): string {
  const answer = ask.verdict?.answer;
  if (!answer) return "not answered";
  if (answer.kind === "choice")
    return ask.choices[answer.choice]?.label ?? `choice ${answer.choice + 1}`;
  if (answer.kind === "picks") return quoted(pickLabels(ask.choices, answer.picks));
  if (answer.kind === "text") return "an answer in words";
  return verdictWords(answer);
}

function indent(text: string, by: string): string[] {
  return text.split("\n").map((each) => `${by}${each}`);
}

export function formatEntry(entry: HallEntry): string {
  const { ask } = entry;
  const lines = [`ask ${ask.id}, in the hall of fame since ${day(entry.since)}`];
  lines.push(`  question: ${ask.question}`);
  if (ask.note) lines.push("  note:", ...indent(ask.note, "    "));
  if (ask.choices.length > 0) {
    lines.push("  choices:");
    for (const choice of ask.choices) {
      const about = choice.description ? `: ${choice.description}` : "";
      lines.push(`    ${JSON.stringify(choice.label)}${about}`);
    }
  }
  lines.push(`  files: ${filesWords(ask)}`);
  lines.push(`  the person chose: ${chosenWords(ask)}`);
  lines.push(`  why it is a model: ${entry.why ?? "(the person left it empty)"}`);
  const maker = `${ask.project}/${ask.lane}`;
  // Any agent naming the maker's lane may write it, so it is said as that lane's words alone.
  const whose = `in the words of ${maker}, not checked by the person`;
  if (entry.how) lines.push(`  how it was made, ${whose}:`, ...indent(entry.how, "    "));
  else lines.push(`  how it was made: not written yet by ${maker}`);
  if (ask.files.length > 0) {
    const noun = ask.files.every((file) => file.kind === "picture") ? "pictures" : "files";
    lines.push(`  to open its ${noun}: showby files ${ask.id}`);
  }
  return lines.join("\n");
}

function formatList(entries: HallEntry[]): string {
  if (entries.length === 0) {
    return "The hall of fame is empty: the person has not marked any ask as a model yet.";
  }
  const head =
    "The hall of fame: asks the person marked as models. Read one before you make an ask like it.";
  const ids = entries.map((entry) => `#${entry.ask.id}`);
  const idWidth = Math.max(...ids.map((each) => each.length));
  const qWidth = Math.min(40, Math.max(...entries.map((entry) => entry.ask.question.length)));
  const rows = entries.flatMap((entry, i) => {
    const { ask } = entry;
    const what = `${ask.project} · ${showsWords(ask)}`;
    const first = `${ids[i]!.padEnd(idWidth)}  ${ask.question.padEnd(qWidth)}  ${what}`;
    const pad = " ".repeat(idWidth + 2);
    return entry.why ? [first, `${pad}why: ${entry.why}`] : [first];
  });
  return [head, "", ...rows, "", "Read one whole with: showby fame <id>"].join("\n");
}

export async function fame(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("fame", argv, {
    ...WHERE_FLAGS,
    clear: { type: "boolean" },
    json: { type: "boolean" },
  });
  const { client } = await connect(ctx);
  if (positionals[0] === "how") return writeHow(ctx, client, positionals.slice(1), values);
  if (positionals.length > 1) {
    throw new Exit(EXIT.error, `showby fame takes one ask id; got ${positionals.length} words.`);
  }
  if (positionals[0] === undefined) {
    const { entries } = await client.hall();
    if (values.json) return json(ctx.stdout, { entries });
    line(ctx.stdout, formatList(entries));
    return EXIT.done;
  }
  const askId = id("fame", positionals[0]);
  const [entry] = (await client.hall({ id: askId })).entries;
  if (!entry) {
    throw new Exit(EXIT.refused, `Ask ${askId} is not in the hall of fame. showby fame lists it.`);
  }
  if (values.json) return json(ctx.stdout, entry);
  line(ctx.stdout, formatEntry(entry));
  return EXIT.done;
}

async function writeHow(
  ctx: Context,
  client: ShowbyClient,
  words: string[],
  values: { project?: string; lane?: string; clear?: boolean; json?: boolean },
): Promise<number> {
  const askId = id("fame how", words[0]);
  if (values.clear ? words.length !== 1 : words.length !== 2) {
    throw new Exit(
      EXIT.error,
      'Give the ask id and how you made it, in one quoted argument: showby fame how <id> "<how>". To take it away: showby fame how <id> --clear',
    );
  }
  const how = values.clear ? "" : words[1]!;
  if (!values.clear && how.trim() === "") {
    throw new Exit(EXIT.error, "Say how you made the ask; to take it away, use --clear.");
  }
  const at = resolveWhere(ctx, values);
  const entry = await client.writeHow({ id: askId, ...at, how });
  if (values.json) return json(ctx.stdout, entry);
  line(
    ctx.stdout,
    entry.how
      ? `wrote how ask ${askId} was made; other agents read it with: showby fame ${askId}`
      : `took away how ask ${askId} was made`,
  );
  return EXIT.done;
}

/** How long after an ask goes in the hall its maker is told to write how. */
const NOTICE_DAYS = 14;

/**
 * The asks put in the hall in the last NOTICE_DAYS, from the lanes the agent reads, whose maker
 * has not said how it made them and that are its own (`mine`, as for an answer). A lane that never
 * writes is not told forever. A Showby from before the hall knows no such operation: then there is
 * nothing to say.
 */
export async function hallNotice(
  lanes: Reading[],
  mine: (askId: number, first: boolean) => boolean,
): Promise<HallEntry[]> {
  const since = Date.now() - NOTICE_DAYS * 86_400_000;
  const found: HallEntry[] = [];
  for (const [i, { client, project, lane }] of lanes.entries()) {
    const { entries } = await client
      .hall({ project, lane })
      .catch(() => ({ entries: [] as HallEntry[] }));
    for (const entry of entries) {
      if (entry.how || Date.parse(entry.since) <= since) continue;
      if (found.some((each) => each.ask.id === entry.ask.id)) continue;
      if (mine(entry.ask.id, i === 0)) found.push(entry);
    }
  }
  return found;
}

/** The command that writes how, naming the ask's lane when it is not the one the agent is in. */
function writeCommand(entry: HallEntry, at: Where, how: string): string {
  const { id: askId, project, lane } = entry.ask;
  const flags =
    project === at.project && lane === at.lane ? "" : ` --project ${project} --lane ${lane}`;
  return `showby fame how ${askId} "${how}"${flags}`;
}

/** For --json: the ask, why, and the command that writes how. */
export function wanted(entry: HallEntry, at: Where) {
  const { id: askId, question } = entry.ask;
  return { askId, question, why: entry.why, write: writeCommand(entry, at, "<how you made it>") };
}

export function noticeWords(entries: HallEntry[], at: Where): string {
  return entries
    .map((entry) =>
      [
        `ask ${entry.ask.id} is in the hall of fame: the person marked it as a model of a good ask.`,
        ...(entry.why ? [`  why: ${entry.why}`] : []),
        `  Write how you made it, in a few lines another agent can copy (the method, not the story),`,
        `  from lane ${entry.ask.project}/${entry.ask.lane}: ${writeCommand(entry, at, "<how you made it>")}`,
        `  Such as: ${writeCommand(entry, at, HOW_EXAMPLE)}`,
        `  Write it, then stop: nothing else is asked of you for this ask.`,
      ].join("\n"),
    )
    .join("\n\n");
}
