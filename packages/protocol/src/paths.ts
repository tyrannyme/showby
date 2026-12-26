import type { BackdropScheme } from "./backdrop-schema.ts";
import type { OperationName } from "./operations.ts";

/**
 * HTTP surface. Everything is under /api, JSON unless noted.
 *
 *   POST   /api/<operation>           body: the operation's input; 200 with its output
 *   HEAD   /api/blobs/<sha256>        200 if stored, 404 if not           (scope: ask, answer or admin)
 *   PUT    /api/blobs/<sha256>        body: the bytes; 200 BlobRecord     (scope: ask, answer or admin)
 *   PUT    /api/blobs/<sha256>?part   a part of a larger upload: stored, not registered; HEAD ?part too
 *   POST   /api/blobs/<sha256>/join   { parts: [sha256, ...] } -> BlobRecord (scope: ask, answer or admin)
 *   GET    /api/files/<ask>/<index>   the file, with Range support        (scope: answer, review or watch)
 *   GET    /api/files/<ask>/<index>/page
 *                                      a page file, ready to open: a PageView   (scope: as the file)
 *   GET    /api/files/<ask>/<index>/zip
 *                                      a page of several files, all of them     (scope: as the file)
 *   GET    /api/pages/<ticket>/<path>  one file of a page, with Range support. The ticket is the only
 *                                      credential: a page's frame has no cookies. Without a path,
 *                                      the PageView again
 *   GET    /api/answers/<verdict>/<index>
 *                                      a file attached to an answer, with Range support (scope: answer,
 *                                      review or watch; or ask, for the answers of its own lanes)
 *   GET    /api/maps/<map>/<note>     a map note's picture or clip, with Range support; /poster its still
 *                                      (scope: answer, review or watch; or ask, within its projects)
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
 *   GET    /api/live                  WebSocket; {"seq":n} after each change, with the new events when they
 *                                      are few and the caller may watch; presence beats in (scope: any)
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
  /** What a page file's address becomes to open it in a frame, or to save all its files. */
  page: (fileUrl: string) => `${fileUrl}/page`,
  zip: (fileUrl: string) => `${fileUrl}/zip`,
  pages: (ticket: string) => `/api/pages/${ticket}`,
  poster: (askId: number, index: number) => `/api/files/${askId}/${index}/poster`,
  answerFile: (verdictId: number, index: number) => `/api/answers/${verdictId}/${index}`,
  mapFile: (mapId: number, noteId: number) => `/api/maps/${mapId}/${noteId}`,
  mapPoster: (mapId: number, noteId: number) => `/api/maps/${mapId}/${noteId}/poster`,
  plugin: (id: string, path: string) => `/plugins/${id}/${path}`,
  projectIcon: (project: string, version: number) =>
    `/api/projects/${encodeURIComponent(project)}/icon?v=${version}`,
  backdrop: (scheme: BackdropScheme, version: number) => `/api/backdrop/${scheme}?v=${version}`,
  session: "/api/session",
  pair: "/api/pair",
  guest: "/api/guest",
  passkeyOptions: "/api/passkey/options",
  passkeyVerify: "/api/passkey/verify",
  live: "/api/live",
} as const;

export const SESSION_COOKIE = "showby_session";

/** On a reply from the Cloudflare host's object: the files its caller may read, as URI-encoded JSON
 * `[path, { blob, mime, name, size }][]`, so the Worker may send them from near the reader. The
 * Worker reads it and never sends it on. */
export const FILES_HEADER = "Showby-Files";

/**
 * What an HTML file may do inside its sandbox: the page's frame and the file's own
 * Content-Security-Policy both say this, as the browser allows only what both do. It has an origin
 * of its own, so nothing of Showby is in its reach, and no popups or navigation of Showby itself.
 * - `allow-scripts`: a page is judged as it runs.
 * - `allow-pointer-lock`: a game that turns its camera with the mouse. The browser asks for a click
 *   in the page first, and Escape lets the pointer go.
 * - `allow-forms`: without it a form's submit event never fires. It opens nothing a script could not
 *   already do: a form sent to Showby carries no cookie and `Origin: null`, which is refused.
 */
export const PAGE_SANDBOX = "allow-scripts allow-pointer-lock allow-forms";

/** One stored file of a page. */
export interface PageFile {
  blob: string;
  mime: string;
  name: string;
  size: number;
}

/** A page ready to open: where, and every file it is made of by its path there. */
export interface PageView {
  url: string;
  /** It runs by itself, such as a game, so it waits for the person to start it. */
  runs: boolean;
  entry: string;
  files: Record<string, PageFile>;
}

/** What a page's frame tells the page around it while it loads, as `{ showbyPage: PageProgress }`. */
export interface PageProgress {
  state: "loading" | "ready" | "failed";
  /** Something of it is on screen. */
  painted: boolean;
  unit: "bytes" | "files";
  done: number;
  total: number;
}
export const TOKEN_PREFIX = "sby_";
export const DEFAULT_PORT = 4747;
