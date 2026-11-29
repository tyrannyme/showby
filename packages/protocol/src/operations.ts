// Every operation Showby offers, as data. The core implements each one, the
// server exposes each one at POST /api/<name>, and the client calls each one.
import { z } from "zod";
import {
  Ask,
  AskDetail,
  AskInput,
  AskResult,
  AskState,
  InstalledPlugin,
  Letter,
  Line,
  Me,
  PluginInput,
  QueueView,
  Scope,
  Settings,
  Sha256,
  ShowbyEvent,
  Theme,
  Token,
  TokenInput,
  VerdictInput,
} from "./model.ts";

const Id = z.object({ id: z.number().int() });
const None = z.object({}).optional();

function op<I extends z.ZodType, O extends z.ZodType>(scope: Scope | null, input: I, output: O) {
  return { scope, input, output };
}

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
      lane: z.string(),
      /** Only letters about this ask. */
      ask: z.number().int().optional(),
      wait: z.number().min(0).max(55).optional(),
    }),
    z.object({ letters: z.array(Letter) }),
  ),
  /** Mark letters delivered. Until acked, a letter is returned again (B2). */
  ack: op(
    "ask",
    z.object({ ids: z.array(z.number().int()) }),
    z.object({ acked: z.number().int() }),
  ),

  // The queue and answering
  queue: op("answer", None, QueueView),
  answer: op("answer", z.object({ id: z.number().int(), verdict: VerdictInput }), Ask),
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
        lane: z.string().optional(),
        state: AskState.optional(),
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
  revokeToken: op("admin", Id, z.object({ revoked: z.boolean() })),
} as const;

export type OperationName = keyof typeof OPERATIONS;
export type Input<K extends OperationName> = z.input<(typeof OPERATIONS)[K]["input"]>;
export type Output<K extends OperationName> = z.output<(typeof OPERATIONS)[K]["output"]>;

/** Who is calling. The server builds this from a token, or grants every scope in open mode. */
export interface Actor {
  scopes: readonly Scope[];
  /** Lane pattern an "ask" token is restricted to. */
  lane?: string;
  tokenId?: number;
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
  /** URL of a file inside an installed plugin. */
  pluginUrl(pluginId: string, path: string): string;
  /** Exchange a token for a browser session cookie. */
  signIn(token: string): Promise<Me>;
  signOut(): Promise<void>;
};

/**
 * HTTP surface. Everything is under /api, JSON unless noted.
 *
 *   POST   /api/<operation>           body: the operation's input; 200 with its output
 *   HEAD   /api/blobs/<sha256>        200 if stored, 404 if not           (scope: ask or admin)
 *   PUT    /api/blobs/<sha256>        body: the bytes; 200 BlobRecord     (scope: ask or admin)
 *   PUT    /api/blobs/<sha256>?part   a part of a larger upload: stored, not registered; HEAD ?part too
 *   POST   /api/blobs/<sha256>/join   { parts: [sha256, ...] } -> BlobRecord (scope: ask or admin)
 *   GET    /api/files/<ask>/<index>   the file, with Range support        (scope: answer, review or watch)
 *   GET    /plugins/<id>/<path>       a plugin's file                     (scope: any)
 *   POST   /api/session               { token } -> Me, sets the cookie
 *   DELETE /api/session               clears the cookie
 *   GET    /api/live                  WebSocket; the server sends {"seq":n} after each change (scope: any)
 *
 * A body too large for one request (Cloudflare refuses over 100 MB) is cut into
 * parts, each PUT with `?part` under its own SHA-256, then joined in order. The
 * join checks the whole against its name and registers it as a PUT would; a
 * missing part is `missing_blob`. The server keeps no upload state.
 *
 * A token travels as `Authorization: Bearer <secret>` or as the session cookie.
 * Errors are an ErrorBody with the status from ERROR_CODES.
 */
export const PATHS = {
  operation: (name: OperationName) => `/api/${name}`,
  blob: (sha256: string) => `/api/blobs/${sha256}`,
  blobJoin: (sha256: string) => `/api/blobs/${sha256}/join`,
  file: (askId: number, index: number) => `/api/files/${askId}/${index}`,
  plugin: (id: string, path: string) => `/plugins/${id}/${path}`,
  session: "/api/session",
  live: "/api/live",
} as const;

export const SESSION_COOKIE = "showby_session";
export const TOKEN_PREFIX = "sby_";
export const DEFAULT_PORT = 4747;
