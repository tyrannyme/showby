// Sharing one ask with a friend: a link shows it to them, and they give an opinion on it.
// The person still answers; an opinion is never a verdict and never reaches the agent.
import { z } from "zod";
import { type Ask, Choice, OpinionChoice, Opinion, ShareLink, TakeFile } from "./model.ts";

export const SHARE = {
  /** How long a link works, at most. */
  days: 7,
  /** Live links one ask may have. */
  maxLinks: 8,
  /** Sharing puts the ask away until the first opinion, or this long. */
  snoozeHours: 24,
  /** An opinion's line, in characters. */
  lineMax: 280,
  /** Guest sessions one link may have; a new one past this replaces the oldest. */
  guestsPerLink: 20,
} as const;

/** The page a link opens: `<origin>/shared#<secret>`. */
export const SHARED_PATH = "/shared";
/** The guest's cookie. It is sent only to /api, and never counts as signed in. */
export const GUEST_COOKIE = "showby_guest";
export const GUEST_PREFIX = "sbg_";
/** The scope of an operation only a guest may call, with the cookie its link gave it. */
export const GUEST = "guest" as const;

/** The friend's name, shown on their opinion. */
export const ShareLabel = z.string().trim().min(1).max(40);

export const OpinionInput = z
  .object({
    choice: OpinionChoice.optional(),
    text: z.string().trim().min(1).max(SHARE.lineMax).optional(),
  })
  .refine((opinion) => opinion.choice !== undefined || opinion.text !== undefined, {
    message: "An opinion needs a choice, a line or both.",
  });
export type OpinionInput = z.infer<typeof OpinionInput>;

/** What a friend sees: the ask and nothing around it. */
export const Shared = z.object({
  askId: z.number().int(),
  question: z.string(),
  note: z.string().optional(),
  choices: z.array(Choice),
  files: z.array(TakeFile),
  /** The name the person gave this friend. */
  label: z.string(),
  expiresAt: z.string(),
  opinion: Opinion.optional(),
});
export type Shared = z.infer<typeof Shared>;

export const ShareMade = z.object({
  share: ShareLink,
  /** `<origin>/shared#<secret>`, shown only now. */
  url: z.string(),
});
export type ShareMade = z.infer<typeof ShareMade>;

/** When the snooze a link set ends: a day after it was made. */
export function shareSnoozeEnd(createdAt: string): string {
  return new Date(Date.parse(createdAt) + SHARE.snoozeHours * 3_600_000).toISOString();
}

/** The friends an ask put away by sharing waits on, or none when another snooze holds it. */
export function waitsOn(ask: Pick<Ask, "snoozedUntil" | "shares">): string[] {
  const links = ask.shares ?? [];
  const shared = links.some((link) => shareSnoozeEnd(link.createdAt) === ask.snoozedUntil);
  return shared ? links.map((link) => link.label) : [];
}
