// Human text for asks and letters. Machine output is the protocol's JSON as-is.
import type { Ask, Letter, VerdictInput } from "@showby/protocol";

export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : plural}`;
}

export function choiceList(choices: readonly { label: string; description?: string }[]): string {
  return choices
    .map((c) => JSON.stringify(c.label) + (c.description ? ` (${c.description})` : ""))
    .join(", ");
}

/** One line saying where an ask stands, e.g. "ask 12 is open, in the window". */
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
    queued: "waiting for room in the window",
    snoozed: `put back until ${ask.snoozedUntil ?? "later"}`,
    paused: `waiting while project ${ask.project} is paused or another project has the focus`,
  };
  return Object.hasOwn(words, ask.place ?? "") ? words[ask.place!]! : String(ask.place);
}

/** The verdict in words an agent acts on without guessing. */
export function verdictWords(answer: VerdictInput, choiceLabel?: string): string {
  switch (answer.kind) {
    case "choice":
      return `chose ${JSON.stringify(choiceLabel ?? `choice ${answer.choice + 1}`)}`;
    case "none":
      return "none of these";
    case "text":
      return `answered in words: ${JSON.stringify(answer.text)}`;
    case "custom":
      return `answered with ${answer.control}: ${JSON.stringify(answer.value ?? null)}`;
    case "not_now":
      return "not now";
  }
}

export function letterSummary(letter: Letter): string {
  if (letter.kind === "return") {
    return `returned by the reviewer: ${letter.reason ?? "no reason given"}`;
  }
  const answer = letter.verdict?.answer;
  return answer ? verdictWords(answer, letter.choiceLabel) : "answered";
}

export function formatLetter(letter: Letter): string {
  const lines = [`ask ${letter.askId}: ${letterSummary(letter)}`];
  const answer = letter.verdict?.answer;
  if (answer && answer.kind !== "text" && answer.kind !== "not_now" && answer.text) {
    lines.push(`  note: ${answer.text}`);
  }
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
  if (ask.choices.length > 0) lines.push(`  choices: ${choiceList(ask.choices)}`);
  for (const file of ask.files) {
    const label = file.label ? `${file.label}: ` : "";
    // The length, never the price: a clip's price adds a few seconds for looking at it.
    const length = file.duration === undefined ? "" : `, ${+file.duration.toFixed(3)} s`;
    lines.push(`  file ${file.index}: ${label}${file.name} (${file.kind}${length})`);
  }
  if (ask.replaces !== undefined) lines.push(`  replaces: ask ${ask.replaces}`);
  if (ask.replacedBy !== undefined) lines.push(`  replaced by: ask ${ask.replacedBy}`);
  if (ask.returnReason) lines.push(`  returned: ${ask.returnReason}`);
  if (ask.verdict) {
    const { answer } = ask.verdict;
    const label = answer.kind === "choice" ? ask.choices[answer.choice]?.label : undefined;
    // A line written beside a choice is part of the answer: on the same line, so it is never missed.
    const line =
      answer.kind !== "text" && answer.kind !== "not_now" && answer.text
        ? `, and wrote: ${JSON.stringify(answer.text)}`
        : "";
    lines.push(`  verdict: ${verdictWords(answer, label)}${line}`);
  }
  return lines.join("\n");
}

export function askRow(ask: Ask): string {
  const place = ask.place ? ` ${ask.place}` : "";
  const kind = ask.kind === "fyi" ? "fyi " : "";
  return `${String(ask.id).padStart(5)}  ${kind}${ask.state}${place}  ${ask.project}/${ask.lane}  ${ask.question}`;
}
