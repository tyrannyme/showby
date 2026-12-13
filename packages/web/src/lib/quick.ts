// The quick page's rules, apart from the page: which way a card was sent, and what that answers.
import type { Ask, VerdictInput } from "@showby/protocol";

/** How long an answer waits on the page, to be taken back, before it is sent. */
export const HOLD_MS = 4000;

/** Right is the first choice, left the second, up is not now. */
export type Way = "right" | "left" | "up";

/** A note is one short line. */
export const NOTE_MAX = 280;

/**
 * What a way answers. A note goes with a choice as its text. Not now is no answer and carries
 * nothing to the agent, so the page keeps the note for when the ask comes back.
 */
export function answerFor(ask: Ask, way: Way, note = ""): { verdict: VerdictInput; label: string } {
  if (way === "up") return { verdict: { kind: "not_now" }, label: "Not now" };
  const choice = way === "right" ? 0 : 1;
  const text = note.trim();
  return {
    verdict: { kind: "choice", choice, ...(text && { text }) },
    label: ask.choices[choice]?.label ?? "",
  };
}

/**
 * Where a card let go of goes: past a quarter of the card, or flicked faster than
 * half a pixel a millisecond. Sideways wins over up unless the drag was mostly up.
 */
export function wayOf(
  move: { dx: number; dy: number; vx: number; vy: number },
  card: { width: number; height: number },
): Way | null {
  const { dx, dy, vx, vy } = move;
  if ((dy < -card.height * 0.2 || vy < -0.5) && -dy > Math.abs(dx)) return "up";
  if (Math.abs(vx) > 0.5) return vx > 0 ? "right" : "left";
  if (Math.abs(dx) > card.width * 0.25) return dx > 0 ? "right" : "left";
  return null;
}
