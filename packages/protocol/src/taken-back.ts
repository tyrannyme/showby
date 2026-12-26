// The person takes an answer back: the ask is open again, and their next answer comes as any does.
// A lane that had read the answer is told with a letter; one that had not never sees it.
import { z } from "zod";

export const TakeBackInput = z.object({
  id: z.number().int(),
  /** The answer to take back, so a second press, or another device's, never takes back a newer one. */
  verdict: z.number().int().optional(),
});

/** An ask whose answer was taken back, for a waker: where it is, and its letters not yet read. */
export const ReopenedAsk = z.object({
  id: z.number().int(),
  project: z.string(),
  lane: z.string(),
  /** It waits for a new answer. */
  open: z.boolean(),
  unread: z.array(z.number().int()),
});

/** What a lane that had read the answer is told, in words that cannot be read as an answer. */
export function takenBackWords(answeredAgain = false): string {
  return `ANSWER TAKEN BACK. The person took back the answer you read. Stop acting on it, and undo what you did because of it if you can. ${
    answeredAgain
      ? "They have answered again: that newer answer is the one to act on."
      : "The ask is open again, and their new answer will come to you as any answer does. Do not ask again."
  }`;
}

/** The record's line for `ask.taken_back`. */
export function takenBackHistory(type: string, data?: unknown): string | undefined {
  if (type !== "ask.taken_back") return undefined;
  const told = (data as { told?: unknown } | undefined)?.told;
  return `the person took the answer back, ${told ? "and its lane was told" : "before its lane read it"}`;
}
