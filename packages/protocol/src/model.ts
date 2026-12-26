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
  /** A clip's still, made when it was sent: its thumbnail, so a list never loads the clip. */
  poster: Sha256.optional(),
  /** A page made of several files: how many came with it, and the bytes of all of them, its own too. */
  parts: z
    .object({ count: z.number().int().positive(), size: z.number().int().nonnegative() })
    .optional(),
});
export type TakeFile = z.infer<typeof TakeFile>;

/** An option's description is one short line under its label. */
export const DESCRIPTION_MAX_CHARS = 120;

export const Choice = z.object({
  label: Line,
  file: z.number().int().nonnegative().optional(),
  /** What picking this option means. The note gives what the options share. */
  description: z
    .string()
    .trim()
    .min(1)
    .max(
      DESCRIPTION_MAX_CHARS,
      `An option's description is at most ${DESCRIPTION_MAX_CHARS} characters. Say what picking it means in one short line, and put what the options share in the note`,
    )
    .optional(),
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

export const Place = z.enum(["window", "snoozed", "paused"]);
export type Place = z.infer<typeof Place>;

export const AskKind = z.enum(["ask", "fyi", "quick"]);
export type AskKind = z.infer<typeof AskKind>;

export const FYI_MAX_CHARS = 280;
export const FYI_MAX_FILES = 8;

/** A quick ask is decided in a second or two: a short question, at most one short file, two answers. */
export const QUICK = {
  maxChars: 100,
  maxSeconds: 15,
  maxChoiceChars: 24,
  choices: ["Yes", "No"],
} as const;

/** How far back an ask's files count as shown, and how far back quick asks count as a run. */
export const REPEAT = {
  filesMinutes: 60,
  quickMinutes: 10,
} as const;

export const NOT_NOW_MAX_MINUTES = 365 * 24 * 60;

/** The most files a person may attach to one answer. */
export const ANSWER_MAX_FILES = 8;

/**
 * A file the person attached to an answer: uploaded first, like an ask's files, then named by
 * its blob. Showby fills in its size, type and kind when the answer is kept.
 */
export const AnswerFile = z.object({
  name: z.string().min(1).max(500),
  blob: Sha256,
  mime: z.string().max(200).optional(),
  size: z.number().int().nonnegative().optional(),
  kind: FileKind.optional(),
});
export type AnswerFile = z.infer<typeof AnswerFile>;

const Attached = z.array(AnswerFile).min(1).max(ANSWER_MAX_FILES).optional();

/** Choices by index, on an ask that takes several picks. Kept in the order of the choices. */
const Picks = z.array(z.number().int().nonnegative()).min(1).max(26);

/** Picks as they are kept: each once, in the order of the choices. */
export function inOrder(picks: readonly number[]): number[] {
  return [...new Set(picks)].sort((x, y) => x - y);
}

/** Picks with this choice picked, or unpicked when it was. */
export function togglePick(picks: readonly number[], choice: number): number[] {
  return inOrder(picks.includes(choice) ? picks.filter((p) => p !== choice) : [...picks, choice]);
}

/** Every one of `count` choices picked, or none once every one is: "Pick all", then "Unpick all". */
export function pickAll(picks: readonly number[], count: number): number[] {
  return picks.length >= count ? [] : Array.from({ length: count }, (_, index) => index);
}

/** The labels of the picks, in the order of the choices. */
export function pickLabels(choices: readonly { label: string }[], picks: readonly number[]) {
  return picks.map((pick) => choices[pick]?.label ?? `choice ${pick + 1}`);
}

/** Labels as an agent reads them: `"Islands", "Rivers"`. */
export function quoted(labels: readonly string[]): string {
  return labels.map((label) => JSON.stringify(label)).join(", ");
}

/**
 * A few words the person wrote on one of the ask's choices, picked or not: input on that choice,
 * never an answer by itself. Choices by index; kept each once, in the order of the choices.
 */
export const Remark = z.object({ choice: z.number().int().nonnegative(), text: Line });
export type Remark = z.infer<typeof Remark>;
const Remarks = z.array(Remark).min(1).max(26).optional();

/** A remark as the agent reads it: with the label of the choice it is about. */
export const LabelledRemark = Remark.extend({ label: z.string() });
export type LabelledRemark = z.infer<typeof LabelledRemark>;

/** The remarks of an answer with their choices' labels, in the order of the choices. */
export function labelledRemarks(
  choices: readonly { label: string }[],
  remarks: readonly Remark[] = [],
): LabelledRemark[] {
  return remarks
    .toSorted((x, y) => x.choice - y.choice)
    .map((r) => ({ ...r, label: choices[r.choice]?.label ?? `choice ${r.choice + 1}` }));
}

export const VerdictInput = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("choice"),
      choice: z.number().int().nonnegative(),
      text: Line.optional(),
      files: Attached,
      remarks: Remarks,
    }),
    /** Every choice the person picked, on an ask that takes several. */
    z.object({
      kind: z.literal("picks"),
      picks: Picks,
      text: Line.optional(),
      files: Attached,
      remarks: Remarks,
    }),
    z.object({ kind: z.literal("none"), text: Line.optional(), files: Attached, remarks: Remarks }),
    /** A written answer: a line, files, or both. */
    z.object({ kind: z.literal("text"), text: Line.optional(), files: Attached, remarks: Remarks }),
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
      files: Attached,
    }),
  ])
  .refine((verdict) => verdict.kind !== "text" || verdict.text || verdict.files, {
    message: "A written answer needs a line or a file.",
  });
export type VerdictInput = z.infer<typeof VerdictInput>;

/** What a friend made of an ask the person shared with them: a choice and/or a line. Never a verdict. */
export const OpinionChoice = z.union([z.number().int().nonnegative(), z.literal("none")]);
export type OpinionChoice = z.infer<typeof OpinionChoice>;

/**
 * A friend's view the person passed on with their answer, as it stood when the answer was kept:
 * input for the agent, never the person's answer, which `answer` alone holds.
 */
export const FriendView = z.object({
  /** The friend's name, as the person gave it. */
  label: z.string(),
  /** One of the ask's choices by index, or "none" for none of these. */
  choice: OpinionChoice.optional(),
  /** The label of the choice the friend picked. */
  choiceLabel: z.string().optional(),
  /** On an ask that takes several picks: the friend's, and their labels. */
  picks: Picks.optional(),
  pickLabels: z.array(z.string()).optional(),
  text: z.string().optional(),
  at: z.string(),
});
export type FriendView = z.infer<typeof FriendView>;

export const Verdict = z.object({
  id: z.number().int(),
  askId: z.number().int(),
  at: z.string(),
  answer: VerdictInput,
  /** Friends' views the person chose to send with the answer. */
  views: z.array(FriendView).optional(),
  /** When the person took it back. It no longer stands. */
  takenBackAt: z.string().optional(),
});
export type Verdict = z.infer<typeof Verdict>;

export const Opinion = z.object({
  /** The link it came through. */
  share: z.number().int(),
  /** The friend's name, as the person gave it. */
  label: z.string(),
  /** One of the ask's choices by index, or "none" for none of these. */
  choice: OpinionChoice.optional(),
  /** On an ask that takes several picks: the friend's. */
  picks: Picks.optional(),
  text: z.string().optional(),
  at: z.string(),
});
export type Opinion = z.infer<typeof Opinion>;

/** A link that shows one ask to a friend. Its secret is shown once, when it is made. */
export const ShareLink = z.object({
  id: z.number().int(),
  label: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type ShareLink = z.infer<typeof ShareLink>;

export const Ask = z.object({
  id: z.number().int(),
  kind: AskKind,
  project: z.string(),
  lane: z.string(),
  question: z.string(),
  note: z.string().optional(),
  thing: z.string().optional(),
  choices: z.array(Choice),
  /** The person may pick any number of the choices, not one. */
  multi: z.boolean().optional(),
  files: z.array(TakeFile),
  state: AskState,
  place: Place.optional(),
  createdAt: z.string(),
  queuedAt: z.string(),
  snoozedUntil: z.string().optional(),
  /** Who put it back while `snoozedUntil` holds: the person ("not now") or an agent (`snoozeAsks`). */
  snoozedBy: z.enum(["person", "agent"]).optional(),
  replaces: z.number().int().optional(),
  replacedBy: z.number().int().optional(),
  returnReason: z.string().optional(),
  verdict: Verdict.optional(),
  /** Friends' opinions, the newest from each friend, oldest link first. Only for `answer`. */
  opinions: z.array(Opinion).optional(),
  /** The links that still show it. Only for `answer`. */
  shares: z.array(ShareLink).optional(),
  /** Friends whose links ended when this ask replaced a shared one. Only for `answer`. */
  sharedBefore: z.array(z.string()).optional(),
  /** When the person made it a favorite, to find it again. Only for `answer`. */
  favoriteAt: z.string().optional(),
  /** While it is open again: the answer the person took back, to fill in. Only in the person's own
   * `queue`, `quick` and `takeBack`, never where an agent looks an ask up. */
  takenBack: Verdict.optional(),
  /** Answered over an hour ago, in the last week, and no agent has read the answer yet. */
  unread: z.boolean().optional(),
});
export type Ask = z.infer<typeof Ask>;

/** The most files one page may bring. */
export const PAGE_MAX_PARTS = 500;

/** Where a page's file sits beside the others: "art/cat.webp". Never a way out, and never the
 * folder the server keeps for what it takes out of a page itself. */
export const PartPath = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (path) =>
      !/[\\\0]/.test(path) &&
      path.split("/").every((name) => !["", ".", "..", "showby~"].includes(name)),
    'A page\'s file needs a plain path, such as "art/cat.webp".',
  );

/** The files a page loads from beside it. The page itself is the file they came with, at `entry`. */
export const PageParts = z.object({
  entry: PartPath,
  files: z
    .array(z.object({ path: PartPath, blob: Sha256, mime: z.string().max(200).optional() }))
    .min(1)
    .max(PAGE_MAX_PARTS),
});
export type PageParts = z.infer<typeof PageParts>;

export const FileInput = z.object({
  name: z.string().min(1).max(500),
  blob: Sha256,
  mime: z.string().optional(),
  kind: FileKind.optional(),
  label: z.string().max(200).optional(),
  duration: z.number().nonnegative().optional(),
  /** A clip's still: an uploaded PNG, JPEG or WebP of at most POSTER_MAX_BYTES. */
  poster: Sha256.optional(),
  /** A page's own files, so the browser fetches each when the page wants it. */
  parts: PageParts.optional(),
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
  /** Let the person pick any number of the choices: at least two, not on a quick ask. */
  multi: z.boolean().optional(),
  files: z.array(FileInput).max(26),
  /** Ask even though it repeats a recent ask: the same file, or a quick ask of the same shape. */
  again: z.boolean().optional(),
  /** Make it already put back until then, as an agent's snooze: it waits out of the window. */
  snoozeUntil: z.iso.datetime({ offset: true }).optional(),
  /** Or for this many minutes from now; not with snoozeUntil. */
  snoozeMinutes: z.number().positive().max(NOT_NOW_MAX_MINUTES).optional(),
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

/** An ask in the hall of fame (hall.ts): when the person put it in, why, and how it was made. */
export const HallMark = z.object({
  /** When the person put it in, last. */
  since: z.string(),
  why: z.string().optional(),
  /** How it was made, in the words of the lane that made it, and when it wrote them. */
  how: z.string().optional(),
  howAt: z.string().optional(),
});
export type HallMark = z.infer<typeof HallMark>;

export const AskDetail = z.object({
  ask: Ask,
  /** Present while the ask is in the hall of fame. */
  hall: HallMark.optional(),
  verdicts: z.array(Verdict),
  /** A newer ask about the same thing in its lane, so its answer can no longer be taken back. */
  newer: z.number().int().optional(),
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
  /** `taken_back`: the person took back an answer the lane had read. It carries no answer. */
  kind: z.enum(["verdict", "return", "taken_back"]),
  verdict: Verdict.optional(),
  choiceLabel: z.string().optional(),
  /** The chosen option's description, when it has one. */
  choiceDescription: z.string().optional(),
  /** The labels of the picks, on an ask that takes several. */
  pickLabels: z.array(z.string()).optional(),
  /** The person's remarks on choices, each with its choice's label, in the order of the choices. */
  remarks: z.array(LabelledRemark).optional(),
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
  "ask.taken_back",
  "ask.snoozed",
  "ask.unsnoozed",
  "ask.withdrawn",
  "ask.superseded",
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
  "ask.shared",
  "ask.unshared",
  "ask.opinion",
  "ask.opinion_removed",
  "map.changed",
  "map.seen",
  "hall.changed",
  "ask.favorite",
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
  laneLimit: z.number().int().positive(),
  /** Unanswered quick asks one lane may have; they do not count against laneLimit. */
  quickLimit: z.number().int().positive(),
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

/**
 * A change to the settings: any of them, and within theme and notify any of their keys. A key it
 * does not know is refused, so an older client setting the window or a price hears that it is gone.
 */
export const SettingsChange = z.strictObject(
  Settings.extend({
    theme: Settings.shape.theme.partial(),
    notify: Settings.shape.notify.partial(),
  }).partial().shape,
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `${issue.keys.map((key) => `"${key}"`).join(", ")} is not a setting. Showby has no window or prices any more: every open ask is in front of the person`
        : undefined,
  },
);
export type SettingsChange = z.infer<typeof SettingsChange>;

export const QueueView = z.object({
  window: z.array(Ask),
  snoozed: z.number().int(),
  paused: z.number().int(),
  held: z.number().int(),
  fyi: z.number().int(),
  /** Quick asks waiting on the quick page. */
  quick: z.number().int(),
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
export const POSTER_MAX_BYTES = 256 * 1024;
export const POSTER_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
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
  /** Asks out of the queue because their project is paused or out of focus. */
  waiting: z.number().int().default(0),
  /** Asks put back with "not now" that have not come back yet. */
  putBack: z.number().int().default(0),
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
  kind: z.enum(["queue", "held", "quick", "opinion", "test"]),
  outcome: z.enum(["sent", "failed", "looking", "gap", "nothing", "no_devices", "off"]),
  device: z.object({ id: z.number().int(), label: z.string() }).optional(),
  viewer: z.string().optional(),
  attempt: z.number().int().optional(),
  service: z.string().optional(),
  status: z.number().int().optional(),
  error: z.string().optional(),
  ms: z.number().int().optional(),
  /** How many asks the message was about; for `opinion`, how many friends' views. */
  asks: z.number().int().optional(),
  next: z.string().optional(),
});
export type PushLogEntry = z.infer<typeof PushLogEntry>;

export const PushPayload = z.object({
  kind: z.enum(["queue", "held", "quick", "opinion", "test"]),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  waiting: z.number().int().nonnegative(),
  tag: z.string(),
  icon: z.string().optional(),
  /**
   * An update to a notification already shown, after answers lowered its count: it replaces it
   * without a sound, or closes it when `count` is 0, and is never shown on its own.
   */
  quiet: z.boolean().optional(),
  /** How many asks of this kind there are now. */
  count: z.number().int().nonnegative().optional(),
});
export type PushPayload = z.infer<typeof PushPayload>;

export const ErrorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    hint: z.string().optional(),
    replacedBy: z.number().int().optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;
