import { z } from "zod";

export const Line = z.string().trim().min(1).max(2000);

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const ProjectName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^/*]+$/, 'A project name has no "/" and no "*".');

export const DEFAULT_PROJECT = "default";

/** A lane within its project. Trimmed, so " main " and "main" are one lane wherever it is named. */
export const LaneName = z.string().trim().min(1).max(200);

export const Scope = z.enum(["ask", "review", "answer", "watch", "admin"]);
export type Scope = z.infer<typeof Scope>;

/** "clip", "picture", "sound", "page", or a plugin's "<plugin id>/<kind>". */
export const FileKind = z.string().min(1).max(100);
export type FileKind = z.infer<typeof FileKind>;

export const TakeFile = z.object({
  index: z.number().int().nonnegative(),
  name: z.string(),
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
  file: z.number().int().nonnegative().optional(),
});
export type Choice = z.infer<typeof Choice>;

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

export const Place = z.enum(["window", "queued", "snoozed", "paused"]);
export type Place = z.infer<typeof Place>;

export const AskKind = z.enum(["ask", "fyi"]);
export type AskKind = z.infer<typeof AskKind>;

export const FYI_MAX_CHARS = 280;
export const FYI_MAX_FILES = 8;

export const NOT_NOW_MAX_MINUTES = 365 * 24 * 60;

export const VerdictInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("choice"),
    choice: z.number().int().nonnegative(),
    text: Line.optional(),
  }),
  z.object({ kind: z.literal("none"), text: Line.optional() }),
  z.object({ kind: z.literal("text"), text: Line }),
  z.object({
    kind: z.literal("not_now"),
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
  lane: z.string(),
  question: z.string(),
  note: z.string().optional(),
  thing: z.string().optional(),
  choices: z.array(Choice),
  files: z.array(TakeFile),
  state: AskState,
  place: Place.optional(),
  /** Seconds of attention the whole ask costs. */
  price: z.number().nonnegative(),
  createdAt: z.string(),
  queuedAt: z.string(),
  snoozedUntil: z.string().optional(),
  replaces: z.number().int().optional(),
  replacedBy: z.number().int().optional(),
  returnReason: z.string().optional(),
  verdict: Verdict.optional(),
});
export type Ask = z.infer<typeof Ask>;

export const FileInput = z.object({
  name: z.string().min(1).max(500),
  blob: Sha256,
  mime: z.string().optional(),
  kind: FileKind.optional(),
  label: z.string().max(200).optional(),
  duration: z.number().nonnegative().optional(),
});
export type FileInput = z.infer<typeof FileInput>;

export const AskInput = z.object({
  project: ProjectName.default(DEFAULT_PROJECT),
  lane: LaneName,
  kind: AskKind.default("ask"),
  question: Line,
  note: z.string().max(2000).optional(),
  thing: z.string().trim().min(1).max(200).optional(),
  after: z.number().int().optional(),
  choices: z.array(Choice).max(26).optional(),
  files: z.array(FileInput).max(26),
});
export type AskInput = z.infer<typeof AskInput>;

export const AskResult = z.object({
  ask: Ask,
  replaced: z.array(z.number().int()),
  warnings: z.array(z.string()),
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
  verdicts: z.array(Verdict),
  history: z.array(HistoryEntry),
  takes: z.array(z.number().int()),
});
export type AskDetail = z.infer<typeof AskDetail>;

export const Letter = z.object({
  id: z.number().int(),
  project: z.string(),
  lane: z.string(),
  askId: z.number().int(),
  question: z.string(),
  thing: z.string().optional(),
  kind: z.enum(["verdict", "return"]),
  verdict: Verdict.optional(),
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
  laneLimit: z.number().int().positive(),
  price: z.object({
    clipExtra: z.number().nonnegative(),
    soundExtra: z.number().nonnegative(),
    picture: z.number().nonnegative(),
    page: z.number().nonnegative(),
    unknown: z.number().nonnegative(),
  }),
  /** Lanes held for a second look, matched against "<project>/<lane>"; `*` matches any run. */
  heldLanes: z.array(z.string()),
  notNowMinutes: z.number().positive().max(NOT_NOW_MAX_MINUTES),
  theme: z.object({
    follow: z.enum(["system", "light", "dark"]),
    light: z.string(),
    dark: z.string(),
  }),
  notify: z.object({
    enabled: z.boolean(),
    minGapMinutes: z.number().min(0).max(1440),
    held: z.boolean(),
  }),
});
export type Settings = z.infer<typeof Settings>;

/** A change to the settings: any of them, and within price, theme and notify any of their keys. */
export const SettingsChange = Settings.extend({
  price: Settings.shape.price.partial(),
  theme: Settings.shape.theme.partial(),
  notify: Settings.shape.notify.partial(),
}).partial();
export type SettingsChange = z.infer<typeof SettingsChange>;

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
  window: z.array(Ask),
  windowPrice: z.number(),
  waiting: z.object({ count: z.number().int(), price: z.number() }),
  snoozed: z.number().int(),
  paused: z.number().int(),
  held: z.number().int(),
  fyi: z.number().int(),
  focus: z.string().nullable(),
});
export type QueueView = z.infer<typeof QueueView>;

export const MadeBy = z.object({
  kind: z.enum(["person", "token", "session", "passkey"]),
  id: z.number().int().optional(),
  label: z.string().optional(),
  state: z.enum(["live", "left", "lapsed"]).optional(),
});
export type MadeBy = z.infer<typeof MadeBy>;

export const ThrowOut = z.object({
  ended: z.number().int().nonnegative(),
  pluginsOff: z.number().int().nonnegative(),
});
export type ThrowOut = z.infer<typeof ThrowOut>;

export const Token = z.object({
  id: z.number().int(),
  name: z.string(),
  scopes: z.array(Scope),
  project: z.string().optional(),
  lane: z.string().optional(),
  createdAt: z.string(),
  lastUsedAt: z.string().optional(),
  madeBy: MadeBy.optional(),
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
  open: z.boolean(),
  version: z.string(),
  session: z.object({ id: z.number().int(), label: z.string() }).optional(),
});
export type Me = z.infer<typeof Me>;

export const ICON_MAX_BYTES = 256 * 1024;
export const ICON_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;

export const ProjectIcon = z.object({
  url: z.string(),
  setBy: z.enum(["person", "agent"]),
  at: z.string(),
});
export type ProjectIcon = z.infer<typeof ProjectIcon>;

export const ProjectSummary = z.object({
  name: z.string(),
  paused: z.boolean(),
  focused: z.boolean(),
  open: z.number().int(),
  inWindow: z.number().int(),
  held: z.number().int(),
  createdAt: z.string(),
  lastAskAt: z.string().optional(),
  icon: ProjectIcon.optional(),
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
  kinds: z.array(FileKind).optional(),
  answers: z.boolean().optional(),
});
export type PluginControl = z.infer<typeof PluginControl>;

export const PluginPanel = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string(),
  slot: z.enum(["queue.side", "queue.empty", "ask.below", "page"]),
});
export type PluginPanel = z.infer<typeof PluginPanel>;

export const PluginManifest = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(50),
  description: z.string().max(500).optional(),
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
  madeBy: MadeBy.optional(),
});
export type InstalledPlugin = z.infer<typeof InstalledPlugin>;

export const PluginInput = z.object({
  manifest: PluginManifest,
  files: z.array(z.object({ path: z.string(), blob: Sha256, mime: z.string().optional() })),
});
export type PluginInput = z.infer<typeof PluginInput>;

export const PushSubscriptionInput = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  label: z.string().trim().max(100).optional(),
});
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>;

export const PushDevice = z.object({
  id: z.number().int(),
  label: z.string(),
  scopes: z.array(Scope),
  createdAt: z.string(),
  lastSentAt: z.string().optional(),
  failed: z.boolean().optional(),
});
export type PushDevice = z.infer<typeof PushDevice>;

export const Looker = z.object({
  label: z.string(),
  scopes: z.array(Scope),
});
export type Looker = z.infer<typeof Looker>;

export const PushLogEntry = z.object({
  id: z.number().int(),
  at: z.string(),
  kind: z.enum(["queue", "held", "test"]),
  outcome: z.enum(["sent", "failed", "looking", "gap", "nothing", "no_devices", "off"]),
  device: z.object({ id: z.number().int(), label: z.string() }).optional(),
  viewer: z.string().optional(),
  attempt: z.number().int().optional(),
  service: z.string().optional(),
  status: z.number().int().optional(),
  error: z.string().optional(),
  ms: z.number().int().optional(),
  asks: z.number().int().optional(),
  next: z.string().optional(),
});
export type PushLogEntry = z.infer<typeof PushLogEntry>;

export const PushPayload = z.object({
  kind: z.enum(["queue", "held", "test"]),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  waiting: z.number().int().nonnegative(),
  tag: z.string(),
  icon: z.string().optional(),
});
export type PushPayload = z.infer<typeof PushPayload>;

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
  conflict: 409,
  lane_full: 409,
  superseded: 409,
  missing_blob: 409,
  closed: 503,
  internal: 500,
  unreachable: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

export const ErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    replacedBy: z.number().int().optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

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
