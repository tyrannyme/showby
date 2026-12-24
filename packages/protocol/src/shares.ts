// Sharing one ask with a friend: a link shows it to them, and they give an opinion on it.
// The person still answers; an opinion is never a verdict. It reaches the agent only when the
// person sends it with their answer, as a friend's view beside it (Verdict.views).
import { z } from "zod";
import { Choice, OpinionChoice, Opinion, ShareLink, TakeFile } from "./model.ts";
import { CODE_ALPHABET } from "./runtime.ts";

export const SHARE = {
  /** How long a link works, at most. */
  days: 7,
  /** Live links one ask may have. */
  maxLinks: 8,
  /** An opinion's line, in characters. */
  lineMax: 280,
  /** Guest sessions one link may have; a new one past this replaces the oldest. */
  guestsPerLink: 20,
} as const;

/** The page a link opens: `<origin>/shared#<secret>`. */
export const SHARED_PATH = "/shared";
/**
 * A link's secret: 20 characters of the pairing code's alphabet (no 0, O, 1, I or L), in
 * lowercase, in groups of four joined by hyphens, such as `k7mq-3xht-9pwd-r4sn-bf2e`. That
 * is 20 × log2(31), over 99 bits, since nothing limits guesses at /api/guest.
 */
export const SHARE_SECRET = { alphabet: CODE_ALPHABET.toLowerCase(), groups: 5, group: 4 } as const;

/**
 * The secret a link holds, from what reached the page or the server: capitals, spaces, extra
 * hyphens and stray punctuation, such as a chat app's full stop, do not count. Anything that is
 * not the 20 characters (an older link's base64url secret) is kept exactly as it came.
 */
export function readShareSecret(text: string): string {
  if (/^[A-Za-z0-9_-]{32}$/.test(text)) return text;
  const chars = text.toLowerCase().replace(/[^0-9a-z]/g, "");
  const { alphabet, groups, group } = SHARE_SECRET;
  if (chars.length !== groups * group || [...chars].some((char) => !alphabet.includes(char))) {
    return text;
  }
  return chars.match(new RegExp(`.{${group}}`, "g"))!.join("-");
}

/**
 * The guest's cookies, one per link (`showby_guest_<link>`), so two links in one browser never
 * meet. Sent only to /api, and never counted as signed in. Links opened before have the bare name.
 */
export const GUEST_COOKIE = "showby_guest";
export const GUEST_PREFIX = "sbg_";
/** The scope of an operation only a guest may call, with the cookie its link gave it. */
export const GUEST = "guest" as const;

/** The friend's name, shown on their opinion. */
export const ShareLabel = z.string().trim().min(1).max(40);

/** Every guest call names the link its page was opened with; a page from before may not. */
export const GuestInput = z.object({ share: z.number().int().optional() }).optional();

export const OpinionInput = z
  .object({
    share: z.number().int().optional(),
    choice: OpinionChoice.optional(),
    /** On an ask that takes several picks, in place of one choice. */
    picks: z.array(z.number().int().nonnegative()).min(1).max(26).optional(),
    text: z.string().trim().min(1).max(SHARE.lineMax).optional(),
  })
  .refine((o) => o.choice !== undefined || o.picks !== undefined || o.text !== undefined, {
    message: "An opinion needs a choice, a line or both.",
  });
export type OpinionInput = z.infer<typeof OpinionInput>;

/** What a friend sees: the ask and nothing around it. */
export const Shared = z.object({
  /** The link, so the page names it on each call: one browser may hold several. */
  share: z.number().int(),
  askId: z.number().int(),
  question: z.string(),
  note: z.string().optional(),
  choices: z.array(Choice),
  /** The friend may pick any number of the choices. */
  multi: z.boolean().optional(),
  /** An fyi: only to look at, with no choices and nothing to answer. */
  fyi: z.boolean().optional(),
  files: z.array(TakeFile),
  /** What has become of the ask since. The link goes on: the friend still sees it and gives a view. */
  since: z.enum(["answered", "replaced", "withdrawn"]).optional(),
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
