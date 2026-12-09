// Every operation Showby offers, as data. The core implements each one, the
// server exposes each one at POST /api/<name>, and the client calls each one.
import { z } from "zod";
import {
  Ask,
  AskDetail,
  AskInput,
  AskKind,
  AskResult,
  AskState,
  DEFAULT_PROJECT,
  InstalledPlugin,
  Letter,
  Line,
  Me,
  PluginInput,
  ProjectIcon,
  ProjectName,
  ProjectSummary,
  PushDevice,
  PushLogEntry,
  Looker,
  PushSubscriptionInput,
  QueueView,
  Scope,
  Settings,
  Sha256,
  ShowbyEvent,
  Theme,
  ThrowOut,
  Token,
  TokenInput,
  VerdictInput,
} from "./model.ts";
import {
  type PairRequest,
  Pairing,
  PairingInput,
  Passkey,
  type PasskeyAssertion,
  PasskeyCreationOptions,
  PasskeyRegistration,
  type PasskeyRequestOptions,
  Session,
  DeviceLabel,
} from "./devices.ts";
import { BackdropScheme, EmptyPage, EmptyWordsInput, SetBackdropInput } from "./backdrop.ts";

const Id = z.object({ id: z.number().int() });
const None = z.object({}).optional();

/** One scope, any one of several, or none. Read it with `permits`, never by comparing. */
export type OperationScope = Scope | readonly Scope[] | null;

function op<I extends z.ZodType, O extends z.ZodType>(scope: OperationScope, input: I, output: O) {
  return { scope, input, output };
}

/** True when an actor holding `held` may call an operation that needs `scope`. */
export function permits(scope: OperationScope, held: readonly Scope[]): boolean {
  if (scope === null) return true;
  if (typeof scope === "string") return held.includes(scope);
  return scope.some((each) => held.includes(each));
}

/** The scopes an operation needs, as a list: empty when it needs none. */
export function scopesOf(scope: OperationScope): readonly Scope[] {
  if (scope === null) return [];
  return typeof scope === "string" ? [scope] : scope;
}

/** What setting or removing a project's icon answers: the project and its icon now. */
const IconResult = z.object({ project: z.string(), icon: ProjectIcon.optional() });

const ANSWER_OR_REVIEW = ["answer", "review"] as const satisfies readonly Scope[];
const Endpoint = z.object({ endpoint: z.string().max(2000) });

export const OPERATIONS = {
  /** Who am I, and what may I do? Needs no scope. */
  me: op(null, None, Me),

  // Asking
  ask: op("ask", AskInput, AskResult),
  withdraw: op("ask", Id, Ask),
  /** Undelivered letters for a lane. With `wait`, holds up to that many seconds for one. */
  inbox: op(
    "ask",
    z.object({
      /** Defaults to "default", as when asking. */
      project: ProjectName.default(DEFAULT_PROJECT),
      lane: z.string(),
      /** Only letters about this ask. */
      ask: z.number().int().optional(),
      wait: z.number().min(0).max(55).optional(),
    }),
    z.object({ letters: z.array(Letter) }),
  ),
  /** Mark letters delivered. Until acked, a letter is returned again. */
  ack: op(
    "ask",
    z.object({ ids: z.array(z.number().int()) }),
    z.object({ acked: z.number().int() }),
  ),

  // The queue and answering
  queue: op("answer", None, QueueView),
  answer: op("answer", z.object({ id: z.number().int(), verdict: VerdictInput }), Ask),
  /**
   * The person has looked at the fyis: every unseen fyi up to and
   * including `through` becomes seen. Without `through`, every unseen fyi.
   */
  seeFyis: op(
    "answer",
    z.object({ through: z.number().int().optional() }).optional(),
    z.object({ seen: z.number().int() }),
  ),
  /** Bring a snoozed ask back to the front. */
  unsnooze: op("answer", Id, Ask),
  /** The page reports a clip's or sound's real length once it has loaded. */
  setDuration: op(
    "answer",
    z.object({ id: z.number().int(), index: z.number().int(), duration: z.number().nonnegative() }),
    Ask,
  ),

  // Second look
  held: op("review", None, z.object({ asks: z.array(Ask) })),
  release: op("review", z.object({ id: z.number().int(), question: Line.optional() }), Ask),
  return: op("review", z.object({ id: z.number().int(), reason: Line }), Ask),

  // The record
  getAsk: op("watch", Id, AskDetail),
  listAsks: op(
    "watch",
    z
      .object({
        project: z.string().optional(),
        /** The lane within its project; give `project` too, or it matches that lane in any project. */
        lane: z.string().optional(),
        state: AskState.optional(),
        /** Only asks, or only fyis. */
        kind: AskKind.optional(),
        thing: z.string().optional(),
        /** Only asks with an id below this, for paging backwards. */
        before: z.number().int().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .optional(),
    z.object({ asks: z.array(Ask), next: z.number().int().optional() }),
  ),
  /** The feed, after a sequence number. With `wait`, holds for the next event. */
  events: op(
    "watch",
    z
      .object({
        after: z.number().int().optional(),
        wait: z.number().min(0).max(55).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .optional(),
    z.object({ events: z.array(ShowbyEvent), next: z.number().int() }),
  ),

  // Projects. One exists from its first ask; none is ever deleted.
  listProjects: op("watch", None, z.object({ projects: z.array(ProjectSummary) })),
  /** Pause or resume a project. Pausing the focused project lifts the focus. */
  setProject: op("answer", z.object({ name: z.string(), paused: z.boolean() }), ProjectSummary),
  /** Let only one project's asks into the window, or null for all. Focusing a paused project resumes it. */
  setFocus: op(
    "answer",
    z.object({ project: z.string().nullable() }),
    z.object({ focus: z.string().nullable() }),
  ),

  /** Give a project an uploaded icon. An agent may not replace the person's. */
  setProjectIcon: op(
    ["ask", "answer"],
    z.object({
      project: ProjectName,
      blob: Sha256,
      /** Whose choice this is: "person" by default for a caller holding "answer", which alone may say so. */
      by: z.enum(["person", "agent"]).optional(),
    }),
    IconResult,
  ),
  /** The person removes a project's icon. Agents may set one again later. */
  clearProjectIcon: op("answer", z.object({ project: ProjectName }), IconResult),

  // The empty queue: the person's backdrop and words, and their last answers.
  /** The backdrop for each scheme and the person's words, when set. */
  emptyPage: op(["answer", "watch"], None, EmptyPage),
  /** The person sets an uploaded backdrop, or new options for the current one. */
  setBackdrop: op("answer", SetBackdropInput, EmptyPage),
  /** The person removes a backdrop. "both" removes the dark and the light one. */
  clearBackdrop: op(
    "answer",
    z.object({ scheme: z.enum(["dark", "light", "both"]).default("both") }),
    EmptyPage,
  ),
  /** The person's headline and line for the empty queue; null or empty for the built-in words. */
  setEmptyWords: op("answer", EmptyWordsInput, EmptyPage),
  /** The latest answered asks, the latest answer first. */
  lastAnswers: op(
    "watch",
    z.object({ limit: z.number().int().min(1).max(50).optional() }).optional(),
    z.object({ asks: z.array(Ask) }),
  ),

  // Settings, themes, plugins, tokens
  getSettings: op("watch", None, Settings),
  putSettings: op("admin", Settings.partial(), Settings),
  listThemes: op("watch", None, z.object({ themes: z.array(Theme) })),
  putTheme: op("admin", Theme, Theme),
  deleteTheme: op("admin", z.object({ id: z.string() }), z.object({ deleted: z.boolean() })),
  listPlugins: op("watch", None, z.object({ plugins: z.array(InstalledPlugin) })),
  putPlugin: op("admin", PluginInput, InstalledPlugin),
  setPluginEnabled: op(
    "admin",
    z.object({ id: z.string(), enabled: z.boolean() }),
    InstalledPlugin,
  ),
  deletePlugin: op("admin", z.object({ id: z.string() }), z.object({ deleted: z.boolean() })),
  listTokens: op("admin", None, z.object({ tokens: z.array(Token) })),
  /** `secret` is shown once and never stored in the clear. */
  createToken: op("admin", TokenInput, z.object({ token: Token, secret: z.string() })),
  /** Revoking a token throws it out, with everything made from it (`ended`, `pluginsOff`). */
  revokeToken: op("admin", Id, ThrowOut.extend({ revoked: z.boolean() })),

  // Push notifications. A device is told about what its subscriber may do:
  // asks to answer, held asks to review, or both.
  /** The VAPID public key, base64url, for pushManager.subscribe. */
  pushKey: op(ANSWER_OR_REVIEW, None, z.object({ publicKey: z.string() })),
  /** Idempotent by endpoint; stores the caller's answer and review scopes. */
  subscribePush: op(ANSWER_OR_REVIEW, PushSubscriptionInput, PushDevice),
  unsubscribePush: op(ANSWER_OR_REVIEW, Endpoint, z.object({ removed: z.boolean() })),
  /** The devices told about asks, and, from the host, those in use right now (`looking`). */
  listPushDevices: op(
    ANSWER_OR_REVIEW,
    None,
    z.object({ devices: z.array(PushDevice), looking: z.array(Looker).optional() }),
  ),
  removePushDevice: op("admin", Id, z.object({ removed: z.boolean() })),
  /** Sends a test to that device, or to every one not failed; `devices` counts those that took it. */
  testPush: op(
    ANSWER_OR_REVIEW,
    z.object({ endpoint: z.string().max(2000).optional() }).optional(),
    z.object({ sent: z.boolean(), devices: z.number().int().optional() }),
  ),

  /** The notification log, newest first: what was sent or tried, and why something was not. */
  pushLog: op(
    "admin",
    z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
    z.object({ entries: z.array(PushLogEntry) }),
  ),

  // Signed-in devices, pairing and passkeys (devices.ts).
  /** Every signed-in device. */
  listSessions: op("admin", None, z.object({ sessions: z.array(Session) })),
  /**
   * Sign a device out. Ending itself is leaving: what it made keeps working.
   * Ending another needs admin and throws it out with all it made (`ended`).
   */
  revokeSession: op(null, Id, ThrowOut.extend({ revoked: z.boolean() })),
  /** Rename a device, by default the one asking. Renaming another needs admin. */
  renameSession: op(
    null,
    z.object({ id: z.number().int().optional(), label: DeviceLabel }),
    Session,
  ),
  /** A link and a short code that sign in one new device once, with no more than the caller holds. */
  startPairing: op(["answer", "review"], PairingInput, Pairing),
  /** The options for navigator.credentials.create. Needs a person-level caller. */
  passkeyRegisterOptions: op(["answer", "review"], None, PasskeyCreationOptions),
  /** Store a passkey made with those options. It grants the caller's scopes, never more. */
  passkeyRegister: op(["answer", "review"], PasskeyRegistration, Passkey),
  listPasskeys: op("admin", None, z.object({ passkeys: z.array(Passkey) })),
  /** Remove a passkey: it is thrown out with everything that came from it (`ended`). */
  removePasskey: op("admin", Id, ThrowOut.extend({ removed: z.boolean() })),
} as const;

export type OperationName = keyof typeof OPERATIONS;
export type Input<K extends OperationName> = z.input<(typeof OPERATIONS)[K]["input"]>;
export type Output<K extends OperationName> = z.output<(typeof OPERATIONS)[K]["output"]>;

/** Who is calling. The server builds this from a token, or grants every scope in open mode. */
export interface Actor {
  scopes: readonly Scope[];
  /** Project pattern an "ask" token is restricted to. */
  project?: string;
  /** Lane pattern, within the project, an "ask" token is restricted to. */
  lane?: string;
  tokenId?: number;
  /** The signed-in device, when the actor came from a session cookie. */
  sessionId?: number;
}

/** A blob the server has finished storing. The core records it so `ask` can check files exist. */
export const BlobRecord = z.object({
  sha256: Sha256,
  size: z.number().int().nonnegative(),
  /** Sniffed or declared type, when known. */
  mime: z.string().optional(),
  /** Seconds, when the server could read it from the file. */
  duration: z.number().nonnegative().optional(),
});
export type BlobRecord = z.infer<typeof BlobRecord>;

export interface PutBlobOptions {
  /** Bytes per part. A larger body of known size goes up in parts. Default 32 MiB. */
  partSize?: number;
  /** Called after each part, skipped or sent, and once when a single upload is done. */
  onProgress?: (progress: { sent: number; total: number }) => void;
}

/**
 * The client every program uses: the CLI, the page, plugins, outside programs.
 * One method per operation, plus the few calls that are not JSON in, JSON out.
 */
export type ShowbyClient = {
  [K in OperationName]: undefined extends Input<K>
    ? (input?: Input<K>) => Promise<Output<K>>
    : (input: Input<K>) => Promise<Output<K>>;
} & {
  /** True when the server already holds this blob. */
  hasBlob(sha256: string): Promise<boolean>;
  /**
   * Upload bytes under their SHA-256. Safe to repeat. A body of known size
   * larger than one part goes up in parts that are then joined, so no request
   * is large and an interrupted upload resumes where it stopped.
   */
  putBlob(
    sha256: string,
    body: Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    options?: PutBlobOptions,
  ): Promise<BlobRecord>;
  /** URL of a take's file, for <video src> or a download. */
  fileUrl(askId: number, index: number): string;
  /** A take's stored bytes, as sent with the ask. Refuses like an operation does. */
  readFile(askId: number, index: number): Promise<Response>;
  /** URL of a file inside an installed plugin. */
  pluginUrl(pluginId: string, path: string): string;
  /** Exchange a token for a browser session cookie. */
  signIn(token: string, label?: string): Promise<Me>;
  /** Sign out: ends this browser's session and clears its cookie. */
  signOut(): Promise<void>;
  /** Sign in with a sign-in link's secret or a short code. Sets the cookie. */
  pair(request: PairRequest): Promise<Me>;
  /** A fresh challenge for navigator.credentials.get. */
  passkeyOptions(): Promise<PasskeyRequestOptions>;
  /** Sign in with what navigator.credentials.get gave. Sets the cookie. */
  passkeySignIn(assertion: PasskeyAssertion): Promise<Me>;
};

/**
 * HTTP surface. Everything is under /api, JSON unless noted.
 *
 *   POST   /api/<operation>           body: the operation's input; 200 with its output
 *   HEAD   /api/blobs/<sha256>        200 if stored, 404 if not           (scope: ask, answer or admin)
 *   PUT    /api/blobs/<sha256>        body: the bytes; 200 BlobRecord     (scope: ask, answer or admin)
 *   PUT    /api/blobs/<sha256>?part   a part of a larger upload: stored, not registered; HEAD ?part too
 *   POST   /api/blobs/<sha256>/join   { parts: [sha256, ...] } -> BlobRecord (scope: ask, answer or admin)
 *   GET    /api/files/<ask>/<index>   the file, with Range support        (scope: answer, review or watch)
 *   GET    /api/projects/<project>/icon?v=<version>
 *                                      a project's icon, as an image only     (any caller who may read its name)
 *   GET    /api/backdrop/<dark|light>?v=<version>
 *                                      the empty queue's backdrop, as an image only (scope: answer, review or watch)
 *   GET    /plugins/<id>/<path>       a plugin's file                     (scope: any)
 *   POST   /api/session               { token, label? } -> Me; makes a session and sets its cookie
 *   DELETE /api/session               ends the session and clears the cookie
 *   POST   /api/pair                  { secret, label? } or { code, label? } -> Me, sets the cookie
 *   POST   /api/passkey/options       -> PasskeyRequestOptions
 *   POST   /api/passkey/verify        PasskeyAssertion -> Me, sets the cookie
 *   GET    /api/live                  WebSocket; {"seq":n} after each change, presence beats in (scope: any)
 *
 * A token travels as `Authorization: Bearer <secret>`. The session cookie holds
 * a session's secret, never a token; the three sign-in routes need no token.
 * Errors are an ErrorBody with the status from ERROR_CODES.
 */
export const PATHS = {
  operation: (name: OperationName) => `/api/${name}`,
  blob: (sha256: string) => `/api/blobs/${sha256}`,
  blobJoin: (sha256: string) => `/api/blobs/${sha256}/join`,
  file: (askId: number, index: number) => `/api/files/${askId}/${index}`,
  plugin: (id: string, path: string) => `/plugins/${id}/${path}`,
  projectIcon: (project: string, version: number) =>
    `/api/projects/${encodeURIComponent(project)}/icon?v=${version}`,
  backdrop: (scheme: BackdropScheme, version: number) => `/api/backdrop/${scheme}?v=${version}`,
  session: "/api/session",
  pair: "/api/pair",
  passkeyOptions: "/api/passkey/options",
  passkeyVerify: "/api/passkey/verify",
  live: "/api/live",
} as const;

export const SESSION_COOKIE = "showby_session";
export const TOKEN_PREFIX = "sby_";
export const DEFAULT_PORT = 4747;
