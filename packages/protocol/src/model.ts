// The shapes every part of Showby shares. Change these only with the whole
// workspace in view: the core, the server, the CLI, the page and plugins all
// read them.
import { z } from "zod";

/** One line of text: a question, a reason, a typed answer. */
export const Line = z.string().trim().min(1).max(2000);

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * A project: what a lane belongs to, such as a game or a tool. It exists from
 * its first ask. No "/" (the pair prints as "<project>/<lane>") and no "*"
 * (patterns use it).
 */
export const ProjectName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^/*]+$/, 'A project name has no "/" and no "*".');

/** The project an ask goes to when it names none. */
export const DEFAULT_PROJECT = "default";

/** What a token may do. The person holds all of them. */
export const Scope = z.enum(["ask", "review", "answer", "watch", "admin"]);
export type Scope = z.infer<typeof Scope>;

/** Built-in kinds of file. A plugin adds kinds named "<plugin id>/<kind>". */
export const BUILTIN_KINDS = ["clip", "picture", "sound", "page"] as const;
export const FileKind = z.string().min(1).max(100);
export type FileKind = z.infer<typeof FileKind>;

export const TakeFile = z.object({
  /** Position within the take, from 0. */
  index: z.number().int().nonnegative(),
  name: z.string(),
  /** Shown above the file when the take has several. */
  label: z.string().optional(),
  blob: Sha256,
  size: z.number().int().nonnegative(),
  mime: z.string(),
  kind: FileKind,
  /** Seconds, for clips and sounds, when known. */
  duration: z.number().nonnegative().optional(),
  /** Seconds of attention this file costs. */
  price: z.number().nonnegative(),
});
export type TakeFile = z.infer<typeof TakeFile>;

export const Choice = z.object({
  label: Line,
  /** Index of the file that shows this choice, when each choice is a file. */
  file: z.number().int().nonnegative().optional(),
});
export type Choice = z.infer<typeof Choice>;

/**
 * held        waiting for a reviewer's second look
 * open        waiting for the person (see Place)
 * answered    the person gave a verdict
 * returned    the reviewer sent it back to its lane
 * withdrawn   its lane took it back
 * superseded  a later ask about the same thing replaced it
 * unseen      an fyi the person has not looked at yet
 * seen        an fyi the person has looked at
 */
export const AskState = z.enum([
  "held",
  "open",
  "answered",
  "returned",
  "withdrawn",
  "superseded",
  "unseen",
  "seen",
]);
export type AskState = z.infer<typeof AskState>;

/**
 * Where an open ask stands.
 * window   in front of the person now
 * queued   waiting for room in the window
 * snoozed  put back with "not now" until `snoozedUntil`
 * paused   held back because its project is paused, or another project has the focus
 */
export const Place = z.enum(["window", "queued", "snoozed", "paused"]);
export type Place = z.infer<typeof Place>;

/**
 * ask  a question the person answers
 * fyi  a heads-up the person only looks at: one short line, perhaps with
 *      files, never in the window and never answered (F1)
 */
export const AskKind = z.enum(["ask", "fyi"]);
export type AskKind = z.infer<typeof AskKind>;

/** The longest line an fyi may be, so a glance takes it in (F2). */
export const FYI_MAX_CHARS = 280;
/** The most files an fyi may show. */
export const FYI_MAX_FILES = 8;

/** The longest "not now": a year. */
export const NOT_NOW_MAX_MINUTES = 365 * 24 * 60;

export const VerdictInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("choice"),
    /** Index into the ask's choices. */
    choice: z.number().int().nonnegative(),
    text: Line.optional(),
  }),
  z.object({ kind: z.literal("none"), text: Line.optional() }),
  z.object({ kind: z.literal("text"), text: Line }),
  z.object({
    kind: z.literal("not_now"),
    /** How long to put the ask back for, at most a year. Defaults to the setting. */
    minutes: z.number().positive().max(NOT_NOW_MAX_MINUTES).optional(),
  }),
  z.object({
    kind: z.literal("custom"),
    /** "<plugin id>/<control id>" */
    control: z.string().min(1),
    value: z.unknown(),
    text: Line.optional(),
  }),
]);
export type VerdictInput = z.infer<typeof VerdictInput>;

export const Verdict = z.object({
  id: z.number().int(),
  askId: z.number().int(),
  at: z.string(),
  answer: VerdictInput,
});
export type Verdict = z.infer<typeof Verdict>;

export const Ask = z.object({
  id: z.number().int(),
  kind: AskKind,
  project: z.string(),
  /** The lane within its project. */
  lane: z.string(),
  question: z.string(),
  /** What the take is for. */
  note: z.string().optional(),
  thing: z.string().optional(),
  choices: z.array(Choice),
  files: z.array(TakeFile),
  state: AskState,
  /** Present while the ask is open. */
  place: Place.optional(),
  /** Seconds of attention the whole ask costs. */
  price: z.number().nonnegative(),
  createdAt: z.string(),
  /** When it joined the line: its creation, release, or return from "not now". */
  queuedAt: z.string(),
  snoozedUntil: z.string().optional(),
  /** The ask this one replaced. */
  replaces: z.number().int().optional(),
  replacedBy: z.number().int().optional(),
  returnReason: z.string().optional(),
  /** The current verdict, once answered. */
  verdict: Verdict.optional(),
});
export type Ask = z.infer<typeof Ask>;

export const FileInput = z.object({
  name: z.string().min(1).max(500),
  /** Must already be uploaded: PUT /api/blobs/<sha256>. */
  blob: Sha256,
  mime: z.string().optional(),
  kind: FileKind.optional(),
  label: z.string().max(200).optional(),
  duration: z.number().nonnegative().optional(),
});
export type FileInput = z.infer<typeof FileInput>;

export const AskInput = z.object({
  /** Defaults to "default", so a script that names only a lane still works. */
  project: ProjectName.default(DEFAULT_PROJECT),
  /** The lane within the project. */
  lane: z.string().trim().min(1).max(200),
  /** An ask to answer, or an fyi to look at. */
  kind: AskKind.default("ask"),
  /** The question, or an fyi's one line. */
  question: Line,
  note: z.string().max(2000).optional(),
  /** Names what the ask is about. Asking again with the same thing replaces. */
  thing: z.string().trim().min(1).max(200).optional(),
  /** Replace this exact earlier ask. */
  after: z.number().int().optional(),
  choices: z.array(Choice).max(26).optional(),
  /** At least one for an ask; an fyi may have none. */
  files: z.array(FileInput).max(26),
});
export type AskInput = z.infer<typeof AskInput>;

export const AskResult = z.object({
  ask: Ask,
  /** Ids of the asks this one superseded. */
  replaced: z.array(z.number().int()),
  warnings: z.array(z.string()),
  /**
   * Whether the ask's project has an icon (J9): set by an agent or by the
   * person, none yet, or removed by the person, who then wants none.
   */
  projectIcon: z.enum(["agent", "person", "none", "removed"]).optional(),
});
export type AskResult = z.infer<typeof AskResult>;

export const HistoryEntry = z.object({
  seq: z.number().int(),
  at: z.string(),
  type: z.string(),
  data: z.unknown().optional(),
});

export const AskDetail = z.object({
  ask: Ask,
  /** Every verdict given, oldest first. Earlier ones are kept when changed. */
  verdicts: z.array(Verdict),
  /** What happened to this ask, oldest first. */
  history: z.array(HistoryEntry),
  /** The chain of takes of the same thing, oldest first, this ask included. */
  takes: z.array(z.number().int()),
});
export type AskDetail = z.infer<typeof AskDetail>;

/** What a lane receives: an answer, or a return from the reviewer. */
export const Letter = z.object({
  id: z.number().int(),
  project: z.string(),
  lane: z.string(),
  askId: z.number().int(),
  question: z.string(),
  thing: z.string().optional(),
  kind: z.enum(["verdict", "return"]),
  verdict: Verdict.optional(),
  /** The chosen choice's label, for a "choice" verdict. */
  choiceLabel: z.string().optional(),
  reason: z.string().optional(),
  at: z.string(),
});
export type Letter = z.infer<typeof Letter>;

export const EVENT_TYPES = [
  "ask.created",
  "ask.held",
  "ask.released",
  "ask.returned",
  "ask.answered",
  "ask.snoozed",
  "ask.unsnoozed",
  "ask.withdrawn",
  "ask.superseded",
  "ask.repriced",
  "ask.seen",
  "verdict.changed",
  "settings.changed",
  "theme.changed",
  "plugin.changed",
  "project.paused",
  "project.resumed",
  "project.icon",
  "empty.changed",
  "focus.changed",
  "device.paired",
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/** One entry in the feed of everything that happens. Append-only. */
export const ShowbyEvent = z.object({
  seq: z.number().int(),
  at: z.string(),
  type: EventType,
  askId: z.number().int().optional(),
  project: z.string().optional(),
  lane: z.string().optional(),
  data: z.unknown().optional(),
});
export type ShowbyEvent = z.infer<typeof ShowbyEvent>;

export const Settings = z.object({
  /** Seconds of price in front of the person at once. */
  windowSeconds: z.number().positive(),
  /** Unanswered asks a lane may have at once. */
  laneLimit: z.number().int().positive(),
  price: z.object({
    /** Added to a clip's length. */
    clipExtra: z.number().nonnegative(),
    /** Added to a sound's length. */
    soundExtra: z.number().nonnegative(),
    picture: z.number().nonnegative(),
    page: z.number().nonnegative(),
    /** A clip or sound whose length is unknown, or a kind nothing prices. */
    unknown: z.number().nonnegative(),
  }),
  /**
   * Lanes held for a second look, matched against "<project>/<lane>": "game/*"
   * holds a whole project. `*` matches any run of characters.
   */
  heldLanes: z.array(z.string()),
  /** How long "not now" puts an ask back. */
  notNowMinutes: z.number().positive().max(NOT_NOW_MAX_MINUTES),
  theme: z.object({
    follow: z.enum(["system", "light", "dark"]),
    light: z.string(),
    dark: z.string(),
  }),
  /** Push notifications to the devices that turned them on. */
  notify: z.object({
    enabled: z.boolean(),
    /** The least time between two notifications of one kind. */
    minGapMinutes: z.number().min(0).max(1440),
    /**
     * Whether asks held for a second look notify. Off when an agent does the
     * reviewing, so the person hears only about asks that reach them.
     */
    held: z.boolean(),
  }),
});
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = {
  windowSeconds: 600,
  laneLimit: 4,
  price: { clipExtra: 5, soundExtra: 5, picture: 5, page: 60, unknown: 30 },
  heldLanes: [],
  notNowMinutes: 30,
  theme: { follow: "system", light: "paper", dark: "room" },
  notify: { enabled: true, minGapMinutes: 5, held: true },
};

export const QueueView = z.object({
  /** In front of the person now, oldest first. */
  window: z.array(Ask),
  windowPrice: z.number(),
  /** Open asks not in the window, not snoozed and not paused. */
  waiting: z.object({ count: z.number().int(), price: z.number() }),
  snoozed: z.number().int(),
  /** Open asks held back because their project is paused or another has the focus. */
  paused: z.number().int(),
  held: z.number().int(),
  /** Fyis the person has not looked at yet. */
  fyi: z.number().int(),
  /** The project whose asks alone may enter the window, or null. */
  focus: z.string().nullable(),
});
export type QueueView = z.infer<typeof QueueView>;

/**
 * What really made a device, passkey, token or plugin: the token or person token it came
 * from, or the session or passkey that made it. It never changes, even after
 * the maker signs itself out.
 */
export const MadeBy = z.object({
  kind: z.enum(["person", "token", "session", "passkey"]),
  /** The token's, session's or passkey's id; absent for the person token. */
  id: z.number().int().optional(),
  /** Its name or label, when it still exists. */
  label: z.string().optional(),
  /** For a session maker: whether it is still signed in, or has left or lapsed. */
  state: z.enum(["live", "left", "lapsed"]).optional(),
});
export type MadeBy = z.infer<typeof MadeBy>;

/** What throwing something out ended, so the person can be told. */
export const ThrowOut = z.object({
  /** Other sessions, passkeys and tokens that ended with it. */
  ended: z.number().int().nonnegative(),
  /** Plugins it, or anything below it, had installed or changed, now switched off. */
  pluginsOff: z.number().int().nonnegative(),
});
export type ThrowOut = z.infer<typeof ThrowOut>;

export const Token = z.object({
  id: z.number().int(),
  name: z.string(),
  scopes: z.array(Scope),
  /** Restricts "ask" to projects matching this pattern. `*` matches any run. */
  project: z.string().optional(),
  /** Restricts "ask" to lanes, within the project, matching this pattern. */
  lane: z.string().optional(),
  createdAt: z.string(),
  lastUsedAt: z.string().optional(),
  /** What made it: the person token, or a device, passkey or token. */
  madeBy: MadeBy.optional(),
  /** Live sessions, passkeys and tokens below it that end if it is revoked. */
  descendants: z.number().int().nonnegative().optional(),
});
export type Token = z.infer<typeof Token>;

export const TokenInput = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(Scope).min(1),
  project: z.string().trim().min(1).max(100).optional(),
  lane: z.string().trim().min(1).max(200).optional(),
});
export type TokenInput = z.infer<typeof TokenInput>;

export const Me = z.object({
  scopes: z.array(Scope),
  project: z.string().optional(),
  lane: z.string().optional(),
  host: z.enum(["local", "cloudflare"]),
  /** True on the person's own machine, where nothing needs a token. */
  open: z.boolean(),
  version: z.string(),
  /** The signed-in device that is asking, when it uses a session cookie. */
  session: z.object({ id: z.number().int(), label: z.string() }).optional(),
});
export type Me = z.infer<typeof Me>;

/** The largest project icon, in bytes (J9). */
export const ICON_MAX_BYTES = 256 * 1024;
/** The types a project icon may be, always decided by sniffing its bytes. */
export const ICON_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;

/** A project's icon (J9): a small picture shown wherever the project is named. */
export const ProjectIcon = z.object({
  /** Where to fetch it, with its version in it, so a changed icon is never served stale. */
  url: z.string(),
  /** The person's icon stays until the person changes it; an agent's may be replaced. */
  setBy: z.enum(["person", "agent"]),
  at: z.string(),
});
export type ProjectIcon = z.infer<typeof ProjectIcon>;

/** A project and how its asks stand. */
export const ProjectSummary = z.object({
  name: z.string(),
  /** Its asks wait and stay out of the window. */
  paused: z.boolean(),
  /** Only its asks enter the window. */
  focused: z.boolean(),
  /** Open asks, wherever they stand. */
  open: z.number().int(),
  inWindow: z.number().int(),
  held: z.number().int(),
  createdAt: z.string(),
  lastAskAt: z.string().optional(),
  icon: ProjectIcon.optional(),
  /** When the person removed the icon, while there is none: they want none. */
  iconRemovedAt: z.string().optional(),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const Theme = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(100),
  scheme: z.enum(["light", "dark"]),
  /** CSS custom properties without the leading "--", e.g. { background: "#111" }. */
  tokens: z.record(z.string(), z.string()),
  builtin: z.boolean().optional(),
});
export type Theme = z.infer<typeof Theme>;

export const PluginKind = z.object({
  /** Local name; the full kind is "<plugin id>/<kind>". */
  kind: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  match: z.object({
    /** Lower-case extensions with the dot, e.g. [".glb"]. */
    ext: z.array(z.string()).optional(),
    mime: z.array(z.string()).optional(),
  }),
  /** Seconds of attention a file of this kind costs. */
  price: z.number().nonnegative(),
});
export type PluginKind = z.infer<typeof PluginKind>;

export const PluginControl = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  /** File kinds it applies to. Omit for every ask. */
  kinds: z.array(FileKind).optional(),
  /** True when the control can give a verdict. */
  answers: z.boolean().optional(),
});
export type PluginControl = z.infer<typeof PluginControl>;

export const PANEL_SLOTS = ["queue.side", "queue.empty", "ask.below", "page"] as const;
export const PluginPanel = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  slot: z.enum(PANEL_SLOTS),
});
export type PluginPanel = z.infer<typeof PluginPanel>;

export const PluginManifest = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(50),
  description: z.string().max(500).optional(),
  /** Path of the ES module among the plugin's files. Omit if it has none. */
  entry: z.string().optional(),
  kinds: z.array(PluginKind).optional(),
  controls: z.array(PluginControl).optional(),
  panels: z.array(PluginPanel).optional(),
});
export type PluginManifest = z.infer<typeof PluginManifest>;

export const PluginFile = z.object({
  /** Relative path, forward slashes, no "..". Served at /plugins/<id>/<path>. */
  path: z.string().min(1).max(500),
  blob: Sha256,
  size: z.number().int().nonnegative(),
  mime: z.string(),
});
export type PluginFile = z.infer<typeof PluginFile>;

export const InstalledPlugin = z.object({
  manifest: PluginManifest,
  enabled: z.boolean(),
  files: z.array(PluginFile),
  installedAt: z.string(),
  /** Who installed or last changed it, when known. */
  madeBy: MadeBy.optional(),
});
export type InstalledPlugin = z.infer<typeof InstalledPlugin>;

export const PluginInput = z.object({
  manifest: PluginManifest,
  /** Blobs must already be uploaded. */
  files: z.array(z.object({ path: z.string(), blob: Sha256, mime: z.string().optional() })),
});
export type PluginInput = z.infer<typeof PluginInput>;

/** A browser's push subscription, as PushSubscription.toJSON() gives it. */
export const PushSubscriptionInput = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  /** A name the person recognises, such as "Phone" or the browser's name. */
  label: z.string().trim().max(100).optional(),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>;

export const PushDevice = z.object({
  id: z.number().int(),
  label: z.string(),
  /** What this device is told about: asks to answer, held asks to review, or both. */
  scopes: z.array(Scope),
  createdAt: z.string(),
  lastSentAt: z.string().optional(),
  /** Set when the push service said the subscription is gone. */
  failed: z.boolean().optional(),
});
export type PushDevice = z.infer<typeof PushDevice>;

/** A device whose page is open and in use right now, so notifications wait (N2). */
export const Looker = z.object({
  label: z.string(),
  /** What it is looking at: the queue ("answer"), held asks ("review"), or both. */
  scopes: z.array(Scope),
});
export type Looker = z.infer<typeof Looker>;

/**
 * One line of the notification log: a message sent or tried, or a decision not
 * to send one, and why. The newest 200 are kept. Nothing secret: the push
 * service is named by its host only.
 *
 * outcome
 *   sent        the push service took it
 *   failed      it did not (see status or error); `next` says when it is tried again
 *   looking     held back: the person was at the page; `viewer` names the device
 *   gap         inside the gap since the last one; `next` says when it goes
 *   nothing     not sent: the asks it was about had left (answered, snoozed, released)
 *   no_devices  no device is told about this kind
 *   off         notifications are off
 */
export const PushLogEntry = z.object({
  id: z.number().int(),
  at: z.string(),
  kind: z.enum(["queue", "held", "test"]),
  outcome: z.enum(["sent", "failed", "looking", "gap", "nothing", "no_devices", "off"]),
  /** The device, for a message sent or tried. */
  device: z.object({ id: z.number().int(), label: z.string() }).optional(),
  /** For `looking`: the signed-in device (or devices) in use, such as "Chrome on Linux". */
  viewer: z.string().optional(),
  /** 1 for the first try of a message, 2 for its first retry, and so on. */
  attempt: z.number().int().optional(),
  /** The push service's host name, such as fcm.googleapis.com. */
  service: z.string().optional(),
  /** The push service's HTTP status. */
  status: z.number().int().optional(),
  /** What went wrong, in a few words, when there was no status. */
  error: z.string().optional(),
  /** How long the push service took to answer, in milliseconds. */
  ms: z.number().int().optional(),
  /** How many asks the message (or the decision) was about. */
  asks: z.number().int().optional(),
  /** When it is tried again, or sent once the gap ends. */
  next: z.string().optional(),
});
export type PushLogEntry = z.infer<typeof PushLogEntry>;

/** What a push message carries; the service worker turns it into a notification. */
export const PushPayload = z.object({
  kind: z.enum(["queue", "held", "test"]),
  title: z.string(),
  body: z.string(),
  /** Path to open when tapped, such as "/" or "/review". */
  url: z.string(),
  /**
   * The app icon's badge, counted as the open page counts it (badgeCount): for
   * a device that answers, the asks in the window plus those waiting behind
   * it; for a device that only reviews, the held asks.
   */
  waiting: z.number().int().nonnegative(),
  /** Notifications with the same tag replace each other. */
  tag: z.string(),
  /** The project's icon (J9), when every ask in the message belongs to one project that has one. */
  icon: z.string().optional(),
});
export type PushPayload = z.infer<typeof PushPayload>;

/**
 * The number on the app icon (N5), the same from the open page and from a push
 * message: someone who answers sees the asks in the window plus those waiting
 * (not snoozed or held); someone who only reviews sees the held asks. Null for
 * a token that does neither.
 */
export function badgeCount(
  scopes: readonly string[],
  counts: { window: number; waiting: number; held: number },
): number | null {
  if (scopes.includes("answer")) return counts.window + counts.waiting;
  if (scopes.includes("review")) return counts.held;
  return null;
}

export const ERROR_CODES = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  /** The ask's state does not allow this. */
  conflict: 409,
  /** A3: the lane already has its limit of asks. */
  lane_full: 409,
  /** R7: the ask was replaced; `replacedBy` names the new one. */
  superseded: 409,
  /** A file names a blob that was never uploaded. */
  missing_blob: 409,
  /** W6: this copy has no tokens set, so it refuses everything. */
  closed: 503,
  /** Something failed inside the server; the request itself was fine. */
  internal: 500,
  /** The client could not reach the server, or could not read its answer. */
  unreachable: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export const ErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    /** What to do about it. */
    hint: z.string().optional(),
    replacedBy: z.number().int().optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Thrown by the core and the client alike; the server turns it into ErrorBody. */
export class ShowbyError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly replacedBy?: number;

  constructor(
    code: ErrorCode,
    message: string,
    extra: { hint?: string; replacedBy?: number } = {},
  ) {
    super(message);
    this.name = "ShowbyError";
    this.code = code;
    this.hint = extra.hint;
    this.replacedBy = extra.replacedBy;
  }

  get status(): number {
    return ERROR_CODES[this.code];
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        hint: this.hint,
        replacedBy: this.replacedBy,
      },
    };
  }
}
