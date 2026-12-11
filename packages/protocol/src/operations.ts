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
  LaneName,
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
  SettingsChange,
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

export type OperationScope = Scope | readonly Scope[] | null;

function op<I extends z.ZodType, O extends z.ZodType>(scope: OperationScope, input: I, output: O) {
  return { scope, input, output };
}

export function permits(scope: OperationScope, held: readonly Scope[]): boolean {
  if (scope === null) return true;
  if (typeof scope === "string") return held.includes(scope);
  return scope.some((each) => held.includes(each));
}

export function scopesOf(scope: OperationScope): readonly Scope[] {
  if (scope === null) return [];
  return typeof scope === "string" ? [scope] : scope;
}

const IconResult = z.object({ project: z.string(), icon: ProjectIcon.optional() });

const ANSWER_OR_REVIEW = ["answer", "review"] as const satisfies readonly Scope[];
const Endpoint = z.object({ endpoint: z.string().max(2000) });

export const OPERATIONS = {
  me: op(null, None, Me),

  // Asking
  ask: op("ask", AskInput, AskResult),
  withdraw: op("ask", Id, Ask),
  inbox: op(
    "ask",
    z.object({
      project: ProjectName.default(DEFAULT_PROJECT),
      lane: LaneName,
      ask: z.number().int().optional(),
      wait: z.number().min(0).max(55).optional(),
    }),
    z.object({ letters: z.array(Letter) }),
  ),
  ack: op(
    "ask",
    z.object({ ids: z.array(z.number().int()) }),
    z.object({ acked: z.number().int() }),
  ),

  // The queue and answering
  queue: op("answer", None, QueueView),
  answer: op("answer", z.object({ id: z.number().int(), verdict: VerdictInput }), Ask),
  seeFyis: op(
    "answer",
    z
      .object({
        through: z.number().int().optional(),
        /** Only this project's fyis, as a filtered list shows them. */
        project: ProjectName.optional(),
        lane: LaneName.optional(),
      })
      .optional(),
    z.object({ seen: z.number().int() }),
  ),
  unsnooze: op("answer", Id, Ask),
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
        project: ProjectName.optional(),
        /** The lane within its project; give `project` too, or it matches that lane in any project. */
        lane: LaneName.optional(),
        state: AskState.optional(),
        kind: AskKind.optional(),
        thing: z.string().optional(),
        before: z.number().int().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .optional(),
    z.object({ asks: z.array(Ask), next: z.number().int().optional() }),
  ),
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
  setProject: op("answer", z.object({ name: z.string(), paused: z.boolean() }), ProjectSummary),
  setFocus: op(
    "answer",
    z.object({ project: z.string().nullable() }),
    z.object({ focus: z.string().nullable() }),
  ),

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
  clearProjectIcon: op("answer", z.object({ project: ProjectName }), IconResult),

  // The empty queue: the person's backdrop and words, and their last answers.
  emptyPage: op(["answer", "watch"], None, EmptyPage),
  setBackdrop: op("answer", SetBackdropInput, EmptyPage),
  clearBackdrop: op(
    "answer",
    z.object({ scheme: z.enum(["dark", "light", "both"]).default("both") }),
    EmptyPage,
  ),
  setEmptyWords: op("answer", EmptyWordsInput, EmptyPage),
  lastAnswers: op(
    "watch",
    z.object({ limit: z.number().int().min(1).max(50).optional() }).optional(),
    z.object({ asks: z.array(Ask) }),
  ),

  // Settings, themes, plugins, tokens
  getSettings: op("watch", None, Settings),
  putSettings: op("admin", SettingsChange, Settings),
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
  createToken: op("admin", TokenInput, z.object({ token: Token, secret: z.string() })),
  revokeToken: op("admin", Id, ThrowOut.extend({ revoked: z.boolean() })),

  // Push notifications
  /** The VAPID public key, base64url, for pushManager.subscribe. */
  pushKey: op(ANSWER_OR_REVIEW, None, z.object({ publicKey: z.string() })),
  /** Idempotent by endpoint; stores the caller's answer and review scopes. */
  subscribePush: op(ANSWER_OR_REVIEW, PushSubscriptionInput, PushDevice),
  unsubscribePush: op(ANSWER_OR_REVIEW, Endpoint, z.object({ removed: z.boolean() })),
  listPushDevices: op(
    ANSWER_OR_REVIEW,
    None,
    z.object({ devices: z.array(PushDevice), looking: z.array(Looker).optional() }),
  ),
  removePushDevice: op("admin", Id, z.object({ removed: z.boolean() })),
  testPush: op(
    ANSWER_OR_REVIEW,
    z.object({ endpoint: z.string().max(2000).optional() }).optional(),
    z.object({ sent: z.boolean(), devices: z.number().int().optional() }),
  ),

  pushLog: op(
    "admin",
    z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
    z.object({ entries: z.array(PushLogEntry) }),
  ),

  // Signed-in devices, pairing and passkeys (devices.ts).
  listSessions: op("admin", None, z.object({ sessions: z.array(Session) })),
  revokeSession: op(null, Id, ThrowOut.extend({ revoked: z.boolean() })),
  renameSession: op(
    null,
    z.object({ id: z.number().int().optional(), label: DeviceLabel }),
    Session,
  ),
  startPairing: op(["answer", "review"], PairingInput, Pairing),
  passkeyRegisterOptions: op(["answer", "review"], None, PasskeyCreationOptions),
  passkeyRegister: op(["answer", "review"], PasskeyRegistration, Passkey),
  listPasskeys: op("admin", None, z.object({ passkeys: z.array(Passkey) })),
  removePasskey: op("admin", Id, ThrowOut.extend({ removed: z.boolean() })),
} as const;

export type OperationName = keyof typeof OPERATIONS;
export type Input<K extends OperationName> = z.input<(typeof OPERATIONS)[K]["input"]>;
export type Output<K extends OperationName> = z.output<(typeof OPERATIONS)[K]["output"]>;

export interface Actor {
  scopes: readonly Scope[];
  project?: string;
  lane?: string;
  tokenId?: number;
  sessionId?: number;
}

export const BlobRecord = z.object({
  sha256: Sha256,
  size: z.number().int().nonnegative(),
  mime: z.string().optional(),
  /** Seconds, when the server could read it from the file. */
  duration: z.number().nonnegative().optional(),
});
export type BlobRecord = z.infer<typeof BlobRecord>;

export interface PutBlobOptions {
  /** Bytes per part. A larger body of known size goes up in parts. Default 32 MiB. */
  partSize?: number;
  onProgress?: (progress: { sent: number; total: number }) => void;
}

export type ShowbyClient = {
  [K in OperationName]: undefined extends Input<K>
    ? (input?: Input<K>) => Promise<Output<K>>
    : (input: Input<K>) => Promise<Output<K>>;
} & {
  hasBlob(sha256: string): Promise<boolean>;
  putBlob(
    sha256: string,
    body: Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    options?: PutBlobOptions,
  ): Promise<BlobRecord>;
  fileUrl(askId: number, index: number): string;
  readFile(askId: number, index: number): Promise<Response>;
  pluginUrl(pluginId: string, path: string): string;
  signIn(token: string, label?: string): Promise<Me>;
  signOut(): Promise<void>;
  pair(request: PairRequest): Promise<Me>;
  passkeyOptions(): Promise<PasskeyRequestOptions>;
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
