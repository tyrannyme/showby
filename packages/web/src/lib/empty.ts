// The empty queue, as the page decides it: whether the backdrop may show
// at all, and the last answers as rows. Pure, so it is tested without a browser.
import type { Ask, VerdictInput } from "@showby/protocol";
import { choiceName, remarkWords } from "./keys.ts";
import { lanePath } from "./projects.ts";
import type { QueueScreen } from "./queue-view.ts";

/** The backdrop shows only when no ask is in front, so nothing colours a take. */
export function emptyRoom(screen: Pick<QueueScreen, "current"> | null): boolean {
  return screen !== null && screen.current === null;
}

/** How a verdict is coloured beside its words. */
export type VerdictTone = "chosen" | "none" | "line";

export interface AnswerRow {
  id: number;
  /** The verdict in a word or a few: the chosen label, None of these, a line's first words. */
  word: string;
  tone: VerdictTone;
  question: string;
  /** `<project>/<lane>`, in the mono face. */
  where: string;
  project: string;
  /** When it was answered. */
  at: string;
  /** The file whose thumbnail stands for the take: the chosen one's, or the first. */
  file: number;
  /** No agent has read it yet, over an hour on. */
  unread?: boolean;
  /** The remarks on choices, `B “too thin” · C “shorter”`, when there are any. */
  remarks?: string;
}

/** The first few words of a line, so a long answer fits a row. */
export function firstWords(text: string, words = 5, characters = 32): string {
  const all = text.trim().split(/\s+/);
  let out = all.slice(0, words).join(" ");
  if (out.length > characters) out = out.slice(0, characters).trimEnd();
  return out.length < text.trim().length ? `${out}…` : out;
}

/** A custom control's value as a short word. */
/** A plugin answer's value in a few plain words. */
export function valueWords(value: unknown): string {
  if (typeof value === "string") return firstWords(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "answered";
  const json = JSON.stringify(value);
  return json.length > 24 ? `${json.slice(0, 23)}…` : json;
}

/** An answered ask as a row of "Your last answers"; null for one with no verdict. */
export function answerRow(ask: Ask): AnswerRow | null {
  const verdict = ask.verdict;
  if (!verdict) return null;
  const answer = verdict.answer;
  let word: string;
  let tone: VerdictTone;
  let file = 0;
  switch (answer.kind) {
    case "choice":
      word = choiceName(ask, answer.choice) || "?";
      tone = "chosen";
      file = ask.choices[answer.choice]?.file ?? 0;
      break;
    case "picks":
      word = answer.picks.map((pick) => choiceName(ask, pick)).join(", ");
      tone = "chosen";
      file = ask.choices[answer.picks[0]!]?.file ?? 0;
      break;
    case "none":
      word = "None of these";
      tone = "none";
      break;
    case "text":
      word = answer.text
        ? firstWords(answer.text)
        : `${answer.files?.length ?? 0} ${answer.files?.length === 1 ? "file" : "files"}`;
      tone = "line";
      break;
    case "custom":
      word = valueWords(answer.value);
      tone = "chosen";
      break;
    case "not_now":
      return null;
  }
  return {
    id: ask.id,
    word,
    tone,
    question: ask.question,
    where: lanePath(ask),
    project: ask.project,
    at: verdict.at,
    ...(ask.unread && { unread: true }),
    file: Math.min(file, Math.max(0, ask.files.length - 1)),
    ...(remarkWords(answer) && { remarks: remarkWords(answer) }),
  };
}

/** The last answers as rows, newest first, at most `limit`. */
export function answerRows(asks: readonly Ask[], limit = 8): AnswerRow[] {
  return asks
    .map(answerRow)
    .filter((row): row is AnswerRow => row !== null)
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}

/**
 * The server's last answers with the answers given here that it does not have yet, held or on
 * the way, so an answer shows the moment it is given. Undo takes one back out.
 */
export function withGiven(
  asks: readonly Ask[],
  given: readonly { ask: Ask; verdict: VerdictInput; at: number }[],
): Ask[] {
  const known = new Set(asks.map((ask) => ask.id));
  const mine = given
    .filter((each) => !known.has(each.ask.id))
    .map(({ ask, verdict, at }): Ask => ({
      ...ask,
      state: "answered",
      verdict: { id: 0, askId: ask.id, at: new Date(at).toISOString(), answer: verdict },
    }));
  return [...mine, ...asks];
}
