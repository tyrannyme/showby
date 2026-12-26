// Human text for asks and letters. Machine output is the protocol's JSON as-is.
import {
  type AnswerFile,
  type Ask,
  type FriendView,
  hallWords,
  snoozeWords,
  type LabelledRemark,
  type Letter,
  labelledRemarks,
  pickLabels,
  takenBackHistory,
  takenBackWords,
  quoted,
  type VerdictInput,
} from "@showby/protocol";

export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

export function choiceList(ask: Pick<Ask, "choices" | "multi">): string {
  const list = ask.choices
    .map((c) => JSON.stringify(c.label) + (c.description ? ` (${c.description})` : ""))
    .join(", ");
  return ask.multi ? `${list}; the person may pick several` : list;
}

/** One line saying where an ask stands, e.g. "ask 12 is open, in front of the person now". */
export function askState(ask: Ask): string {
  if (ask.kind === "fyi") {
    if (ask.state === "unseen") return `fyi ${ask.id} is posted; the person has not seen it yet`;
    if (ask.state === "seen") return `fyi ${ask.id} was seen by the person`;
    return `fyi ${ask.id} is ${ask.state}`;
  }
  if (ask.state === "held")
    return `ask ${ask.id} is held for a second look before the person sees it`;
  const place = ask.place ? `, ${placeWords(ask)}` : "";
  const noun = ask.kind === "quick" ? "quick ask" : "ask";
  return `${noun} ${ask.id} is ${ask.state}${place}`;
}

function placeWords(ask: Ask): string {
  const words: Record<string, string> = {
    window: ask.kind === "quick" ? "on the person's quick page" : "in front of the person now",
    snoozed: `put back until ${ask.snoozedUntil ?? "later"}${ask.snoozedBy === "agent" ? " by an agent" : ask.snoozedBy === "person" ? " by the person" : ""}`,
    paused: `waiting while project ${ask.project} is paused or another project has the focus`,
  };
  return Object.hasOwn(words, ask.place ?? "") ? words[ask.place!]! : String(ask.place);
}

/** The verdict in words an agent acts on without guessing. */
export function verdictWords(
  answer: VerdictInput,
  choiceLabel?: string,
  picked?: readonly string[],
): string {
  switch (answer.kind) {
    case "choice":
      return `chose ${JSON.stringify(choiceLabel ?? `choice ${answer.choice + 1}`)}`;
    case "picks":
      return `chose ${quoted(picked ?? pickLabels([], answer.picks))}`;
    case "none":
      return "none of these";
    case "text":
      return answer.text
        ? `answered in words: ${JSON.stringify(answer.text)}`
        : `answered with ${count(answer.files?.length ?? 0, "file")} and no words`;
    case "custom":
      return `answered with ${answer.control}: ${JSON.stringify(answer.value ?? null)}`;
    case "not_now":
      return "not now";
  }
}

/** `answeredAgain`: the same reading holds the person's newer answer to the ask. */
export function letterSummary(letter: Letter, answeredAgain = false): string {
  if (letter.kind === "taken_back") return takenBackWords(answeredAgain);
  if (letter.kind === "return") {
    return `returned by the reviewer: ${letter.reason ?? "no reason given"}`;
  }
  const answer = letter.verdict?.answer;
  return answer ? verdictWords(answer, letter.choiceLabel, letter.pickLabels) : "answered";
}

/**
 * A friend's view the person sent with their answer, on a line of its own that starts "friend",
 * so it is never read as the answer: `friend Aris picked "Not yet": "Too dark"`.
 */
export function viewWords(view: FriendView): string {
  const pick = view.picks
    ? ` picked ${quoted(view.pickLabels ?? pickLabels([], view.picks))}`
    : view.choice === undefined
      ? ""
      : view.choice === "none"
        ? " picked none of these"
        : ` picked ${JSON.stringify(view.choiceLabel ?? `choice ${view.choice + 1}`)}`;
  if (!view.text) return `friend ${view.label}${pick}`;
  return `friend ${view.label}${pick || " said"}: ${JSON.stringify(view.text)}`;
}

/** The views sent with an answer, under a line that says whose they are. */
function viewLines(views: FriendView[] = []): string[] {
  if (views.length === 0) return [];
  const head = "  friends' views the person sent with their answer (not their answer):";
  return [head, ...views.map((view) => `  ${viewWords(view)}`)];
}

/**
 * The person's remarks on choices, one line each naming the choice: input on that choice, picked
 * or not, never the answer: `remark on "Ring": "too thin"`.
 */
export function remarkLines(remarks: LabelledRemark[] = []): string[] {
  return remarks.map((r) => `  remark on ${JSON.stringify(r.label)}: ${JSON.stringify(r.text)}`);
}

/** A file attached to an answer, once the CLI has tried to save it. */
export interface SavedAttachment {
  index: number;
  name: string;
  kind?: string;
  size?: number;
  /** Where it was saved; absent if it could not be. */
  path?: string;
  problem?: string;
}

export function attachedFiles(answer: VerdictInput | undefined): AnswerFile[] {
  return answer && answer.kind !== "not_now" ? (answer.files ?? []) : [];
}

function attachedLine(file: AnswerFile): string {
  const facts = [file.kind, file.size === undefined ? undefined : sizeWords(file.size)];
  return `${file.name} (${facts.filter(Boolean).join(", ")})`;
}

export function sizeWords(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** The letter, with each file attached to its answer: where it was saved, or how to save it. */
export function formatLetter(
  letter: Letter,
  saved: SavedAttachment[] = [],
  answeredAgain = false,
): string {
  const lines = [`ask ${letter.askId}: ${letterSummary(letter, answeredAgain)}`];
  const answer = letter.verdict?.answer;
  if (answer && answer.kind !== "text" && answer.kind !== "not_now" && answer.text) {
    lines.push(`  note: ${answer.text}`);
  }
  const files = attachedFiles(answer);
  for (const [index, file] of files.entries()) {
    const kept = saved.find((each) => each.index === index);
    if (kept?.path) lines.push(`  attached: ${kept.path}`);
    else {
      const why = kept?.problem ? `; not saved: ${kept.problem}` : "";
      lines.push(`  attached: ${attachedLine(file)}${why}`);
    }
  }
  if (files.some((_, index) => !saved.find((e) => e.index === index)?.path)) {
    lines.push(`  to save the attached files: showby files ${letter.askId}`);
  }
  lines.push(...remarkLines(letter.remarks));
  lines.push(...viewLines(letter.verdict?.views));
  lines.push(`  question: ${letter.question}`);
  if (letter.thing) lines.push(`  thing: ${letter.thing}`);
  lines.push(`  lane: ${letter.project}/${letter.lane}`, `  at: ${letter.at}`);
  return lines.join("\n");
}

export function formatAsk(ask: Ask): string {
  const lines = [
    `${askState(ask)}`,
    `  lane: ${ask.project}/${ask.lane}`,
    ask.kind === "fyi" ? `  line: ${ask.question}` : `  question: ${ask.question}`,
  ];
  if (ask.thing) lines.push(`  thing: ${ask.thing}`);
  if (ask.note) lines.push(`  note: ${ask.note}`);
  if (ask.choices.length > 0) lines.push(`  choices: ${choiceList(ask)}`);
  for (const file of ask.files) {
    const label = file.label ? `${file.label}: ` : "";
    const length = file.duration === undefined ? "" : `, ${+file.duration.toFixed(3)} s`;
    lines.push(`  file ${file.index}: ${label}${file.name} (${file.kind}${length})`);
  }
  if (ask.replaces !== undefined) lines.push(`  replaces: ask ${ask.replaces}`);
  if (ask.replacedBy !== undefined) lines.push(`  replaced by: ask ${ask.replacedBy}`);
  if (ask.returnReason) lines.push(`  returned: ${ask.returnReason}`);
  if (ask.verdict) {
    const { answer } = ask.verdict;
    const label = answer.kind === "choice" ? ask.choices[answer.choice]?.label : undefined;
    const picked = answer.kind === "picks" ? pickLabels(ask.choices, answer.picks) : undefined;
    // A line written beside a choice is part of the answer: on the same line, so it is never missed.
    const line =
      answer.kind !== "text" && answer.kind !== "not_now" && answer.text
        ? `, and wrote: ${JSON.stringify(answer.text)}`
        : "";
    lines.push(`  verdict: ${verdictWords(answer, label, picked)}${line}`);
    for (const [index, file] of attachedFiles(answer).entries()) {
      lines.push(`  attached ${index}: ${attachedLine(file)}`);
    }
    const remarks = "remarks" in answer ? answer.remarks : undefined;
    lines.push(...remarkLines(labelledRemarks(ask.choices, remarks)));
    lines.push(...viewLines(ask.verdict.views));
  }
  return lines.join("\n");
}

export function askRow(ask: Ask): string {
  const place = ask.place ? ` ${ask.place}` : "";
  const kind = ask.kind === "fyi" ? "fyi " : "";
  return `${String(ask.id).padStart(5)}  ${kind}${ask.state}${place}  ${ask.project}/${ask.lane}  ${ask.question}`;
}

/** Sharing in the record, in words that name no friend and show no view. */
const SHARING: Record<string, string> = {
  "ask.shared": "the person asked a friend for their view",
  "ask.unshared": "a friend's link ended",
  "ask.opinion": "a friend gave their view",
  "ask.opinion_removed": "a friend took back their view",
};

export function historyWords(type: string, data?: unknown): string {
  return (
    SHARING[type] ??
    takenBackHistory(type, data) ??
    hallWords(type, data) ??
    snoozeWords(type, data) ??
    type
  );
}
