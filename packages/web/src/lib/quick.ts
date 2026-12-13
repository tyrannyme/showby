// The quick page's rules, apart from the page: which way a card was sent, and what that answers.
import type { Ask, VerdictInput } from "@showby/protocol";

/** How long an answer waits on the page, to be taken back, before it is sent. */
export const HOLD_MS = 4000;

/** Right is the first choice, left the second, up is not now. */
export type Way = "right" | "left" | "up";

export function answerFor(ask: Ask, way: Way): { verdict: VerdictInput; label: string } {
  if (way === "up") return { verdict: { kind: "not_now" }, label: "Not now" };
  const choice = way === "right" ? 0 : 1;
  return { verdict: { kind: "choice", choice }, label: ask.choices[choice]?.label ?? "" };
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
