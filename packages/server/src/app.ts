import {
  type CoreOperationName,
  createSha256,
  type Grant,
  parentOf,
  PERSON,
  probe,
  sha256Hex,
  type SignedIn,
} from "@showby/core";
import {
  type Actor,
  type Ask,
  type BlobRecord,
  type Looker,
  type Me,
  OPERATIONS,
  type OperationName,
  permits,
  type Scope,
  SERVER_OPERATIONS,
  type ServerOperationName,
  SESSION_COOKIE,
  FILES_HEADER,
  GUEST,
  GUEST_COOKIE,
  SESSION_PREFIX,
  SHARE,
  ShowbyError,
  PATHS,
} from "@showby/protocol";
import { Hono } from "hono";
import type { App, AppDeps, News } from "./contract.ts";
import {
  clearedCookie,
  deviceLabel,
  mountDevices,
  normalizeOrigin,
  sessionCookie,
} from "./devices.ts";
import { parseType, posterFile, serveFile, type StoredFile } from "./files.ts";
import { createPages, pageAddress, type PageOf, servePageFile } from "./pages.ts";
import { disposition, isDocumentRequest, servePicture, sniffPicture } from "./pictures.ts";
import { createNotifier, ORIGIN_KEY } from "./push/notifier.ts";

const SHA256 = /^[0-9a-f]{64}$/;
const MAX_WAIT_SECONDS = 55;
/** Far past any take: 10,000 of the client's 32 MiB parts is over 300 GiB. */
const MAX_PARTS = 10_000;
/** Every JSON body is small; only blob uploads are large, and they are streamed. */
export const MAX_JSON_BYTES = 1024 * 1024;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Any of these reads any ask's files. */
const READER_SCOPES = new Set<Scope>(["answer", "review", "watch"]);
/** The replies whose files the page shows next, and how many of them a reply names. */
const LISTS_ASKS = new Set<OperationName>(["queue", "quick", "held", "getAsk", "listAsks"]);
const MAX_NAMED_FILES = 24;
const MAX_NEWS_EVENTS = 20;
const MAX_NEWS = 16 * 1024;
const WAITING_OPERATIONS = new Set<OperationName>(["inbox", "events"]);

export function createApp(deps: AppDeps): App {
  const { core, blobs } = deps;
  const closed = !deps.open && !usablePersonToken(deps.personToken);
  const now = deps.now ?? (() => new Date());
  const publicOrigin = deps.publicOrigin ? normalizeOrigin(deps.publicOrigin) : undefined;
  const personMark = closed || deps.open ? null : sha256Hex(deps.personToken!);
  // A new person token ends the sessions and passkeys made from the old one.
  if (personMark) core.adoptPersonToken(personMark);
  const upgraded = new WeakMap<Request, Actor>();
  /** Old token cookies spent in the last minute, so a repeat before the browser stores the new one gets the same session. */
  const recentUpgrades = new Map<string, { made: SignedIn; at: number }>();
  const accessListeners = new Set<() => void>();

  const accessEnded = () => callEach(accessListeners, "An access listener failed:");

  const listeners = new Set<(news: News) => void>();
  const waiters = new Set<() => void>();
  let seen = core.lastSeq();

  const notifier = createNotifier({
    core,
    now,
    fetch: deps.pushFetch ?? ((request) => fetch(request)),
    lookers: deps.lookers ?? (() => []),
    contact: deps.pushContact,
    timeoutMs: deps.pushTimeoutMs,
    wait: deps.pushWait,
  });

  function noticeChanges(schedule = true) {
    const seq = core.lastSeq();
    if (seq <= seen) return;
    const after = seen;
    seen = seq;
    // Delivery can itself wake a snoozed ask. Decide before the host sets its next alarm.
    try {
      notifier.decide();
    } catch (error) {
      console.error("The notifier failed:", error);
    }
    if (schedule) deps.schedule?.();
    // Deciding reads the queue, which can end a "not now".
    seen = Math.max(seen, core.lastSeq());
    for (const wake of waiters) wake();
    callEach(listeners, "A change listener failed:", newsSince(after));
  }

  /** With the events themselves when they are few and short, so a page need not come back for them. */
  function newsSince(after: number): News {
    const { events } = core.events(PERSON, { after, limit: MAX_NEWS_EVENTS + 1 });
    const whole = events.length <= MAX_NEWS_EVENTS && JSON.stringify(events).length <= MAX_NEWS;
    return { seq: seen, ...(whole ? { after, events } : {}) };
  }

  function nextChange(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
      signal.addEventListener("abort", done);
    });
  }

  function actorForSecret(secret: string): Actor | null {
    if (deps.personToken && constantTimeEqual(secret, deps.personToken)) return PERSON;
    return core.authenticate(secret);
  }

  function authenticate(request: Request): Actor | null {
    if (deps.open) return isLoopbackHost(request) ? PERSON : null;
    if (closed) return null;
    // A bearer token is never a session; a cookie only ever holds a session.
    const bearer = readBearer(request);
    if (bearer) return actorForSecret(bearer);
    const cookie = readCookie(request, SESSION_COOKIE);
    if (!cookie) return null;
    const actor = upgraded.get(request);
    if (!actor) return core.authenticateSession(cookie);
    core.requireLive(actor);
    return actor;
  }

  /** A friend's page: the access of the guest cookie for the link it names, or why it has none.
   * That link's cookie and the bare one from before are read by name, however many others there are.
   * A call naming no link (a page from before) is taken only from a browser holding one link.
   * Never a session or a token. */
  function guestOf(
    request: Request,
    share?: number,
  ): { actor: Actor; askId: number } | { error: ShowbyError } | null {
    if (deps.open || closed) return null;
    if (share === undefined) {
      const cookies = guestCookies(request);
      return cookies.length === 1 ? core.guest(cookies[0]!.secret) : null;
    }
    let error: { error: ShowbyError } | null = null;
    for (const name of [`${GUEST_COOKIE}_${share}`, GUEST_COOKIE]) {
      const secret = readCookie(request, name);
      if (!secret) continue;
      const found = core.guest(secret);
      if (!("error" in found)) {
        if (found.actor.shareId === share) return found;
      } else if (name !== GUEST_COOKIE || found.shareId === share) error = found;
    }
    return error;
  }

  /** Whether a request holds a guest cookie for a real link: live, or ended and still owed its
   * reason. A stranger's made-up cookie is not one. */
  function holdsLink(request: Request): boolean {
    if (deps.open || closed) return false;
    return guestCookies(request)
      .toReversed()
      .some(({ secret }) => {
        const found = core.guest(secret);
        return "actor" in found || found.shareId !== undefined;
      });
  }

  function requireGuest(request: Request, share?: number): Actor {
    const found = guestOf(request, share) ?? {
      error: new ShowbyError("unauthorized", "This page shows a question only from its link.", {
        hint: "Open the link you were sent again.",
      }),
    };
    if ("error" in found) throw found.error;
    return found.actor;
  }

  /** A take's file: for those who read asks, or for a guest holding a link to this ask. A bearer
   * token is a person or an agent, never a guest, so beside one a guest cookie is not read; the
   * Cloudflare edge keys its grant on the token alone (apps/cloudflare/src/edge.ts). Returns what
   * gave the access, as `accessKey` names it, or "share:<link>" for a guest. */
  function requireReader(request: Request, askId: number): string {
    if (!deps.open && !closed && !readBearer(request)) {
      for (const { secret } of guestCookies(request).toReversed()) {
        const guest = core.guest(secret);
        if ("actor" in guest && guest.askId === askId) return `share:${guest.actor.shareId}`;
      }
    }
    // An ask in the hall of fame is a model for every agent, whatever its token keeps to.
    const inHall = Number.isSafeInteger(askId) && core.inHall(askId);
    return accessKey(
      requireActor(request, [...READER_SCOPES, ...(inHall ? ["ask" as const] : [])]),
    );
  }

  /** A cookie from before sessions holds a token: it is spent once on a session, and the cookie replaced. */
  function upgradeOldCookie(request: Request): string | null {
    if (deps.open || readBearer(request)) return null;
    const old = readCookie(request, SESSION_COOKIE);
    if (!old || old.startsWith(SESSION_PREFIX)) return null;
    const actor = actorForSecret(old);
    if (!actor) return null;
    const at = now().getTime();
    for (const [key, entry] of recentUpgrades) {
      if (at - entry.at > OLD_COOKIE_REUSE_MS) recentUpgrades.delete(key);
    }
    const key = sha256Hex(old);
    let made = recentUpgrades.get(key)?.made;
    if (!made || !core.sessionInfo(made.actor.sessionId!)) {
      try {
        made = core.createSession(grantOf(actor, deviceLabel(request.headers.get("user-agent"))));
      } catch (error) {
        // One that cannot be exchanged, as at a limit, is signed out and the request goes on without it.
        if (error instanceof ShowbyError) return clearedCookie(isHttps(request));
        throw error;
      }
      recentUpgrades.set(key, { made, at });
      accessEnded();
    }
    upgraded.set(request, made.actor);
    return sessionCookie(made.secret, isHttps(request));
  }

  function requireActor(request: Request, scopes: readonly Scope[] | null): Actor {
    const actor = authenticate(request);
    if (!actor) {
      throw new ShowbyError("unauthorized", "This Showby needs a token.", {
        hint: "Send it as `Authorization: Bearer <token>`, or sign in on the page.",
      });
    }
    if (scopes && !scopes.some((scope) => actor.scopes.includes(scope))) {
      throw new ShowbyError(
        "forbidden",
        `This token may not do that. It needs ${scopes.join(" or ")}.`,
        {
          hint: "Make a token with that scope: showby token new <name> --scope <scope>.",
        },
      );
    }
    return actor;
  }

  function isHttps(request: Request): boolean {
    if (new URL(request.url).protocol === "https:") return true;
    if (deps.open) return false;
    const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    return forwarded?.toLowerCase() === "https";
  }

  function me(actor: Actor): Me {
    const session = actor.sessionId === undefined ? null : core.sessionInfo(actor.sessionId);
    return {
      scopes: [...actor.scopes],
      project: actor.project,
      lane: actor.lane,
      host: deps.host,
      open: deps.open,
      version: deps.version,
      ...(session ? { session } : {}),
    };
  }

  const app = new Hono();

  app.onError((error) => errorResponse(error));

  /** Refusals every request gets before anything else, the live socket's included. */
  function refuseFirst(request: Request) {
    if (deps.open && !isLoopbackHost(request)) {
      throw new ShowbyError("forbidden", "Open mode only serves this machine.", {
        hint: "Use http://127.0.0.1 or http://localhost, or run `showby serve --remote` with SHOWBY_PERSON_TOKEN set.",
      });
    }
    if (closed) {
      throw new ShowbyError(
        "closed",
        "This Showby refuses everything until its person token is set.",
        {
          hint: "Set SHOWBY_PERSON_TOKEN to a random secret of at least 24 characters, then restart it.",
        },
      );
    }
  }

  /** The page's own origin is the Host it was sent to, or SHOWBY_ORIGIN behind a proxy that rewrites Host. */
  function isOwnOrigin(origin: string, request: Request): boolean {
    const url = URL.parse(origin);
    if (!url) return false;
    return url.host.toLowerCase() === requestHost(request) || url.origin === publicOrigin;
  }

  function isCrossOrigin(request: Request): boolean {
    const origin = request.headers.get("origin");
    if (origin === null) return request.headers.get("sec-fetch-site") === "cross-site";
    return !isOwnOrigin(origin, request);
  }

  app.use(async (c, next) => {
    const request = c.req.raw;
    if (closed && isDocumentRequest(request)) return closedPage();
    refuseFirst(request);
    if (!isSafeMethod(request.method) && !readBearer(request) && isCrossOrigin(request)) {
      throw new ShowbyError("forbidden", "Another site may not act on this Showby.", {
        hint: "Call it from its own page, or send a token as `Authorization: Bearer <token>`.",
      });
    }
    const signingIn = SIGN_IN_PATHS.has(new URL(request.url).pathname);
    const replaced = signingIn ? null : upgradeOldCookie(request);
    await next();
    if (replaced) {
      c.res = new Response(c.res.body, c.res);
      c.res.headers.append("Set-Cookie", replaced);
    }
  });

  const devices = mountDevices(app, {
    core,
    open: deps.open,
    readJson,
    isHttps,
    me,
    changed: () => noticeChanges(),
    ended: accessEnded,
    publicOrigin,
    now,
  });

  // Pasting a token. The cookie holds a new session's secret, never the token.
  app.post("/api/session", async (c) => {
    const request = c.req.raw;
    const body = await readJson(request);
    const token = isRecord(body) ? body.token : undefined;
    if (typeof token !== "string" || token === "") {
      throw new ShowbyError("invalid", "Send { token } to sign in.");
    }
    const actor = actorForSecret(token);
    if (!actor) {
      throw new ShowbyError("unauthorized", "That token is not valid here.", {
        hint: "Check it was copied whole, and that it has not been revoked.",
      });
    }
    // Open mode has no sessions: every request is already the person.
    if (deps.open) return Response.json(me(actor));
    const label = isRecord(body) && typeof body.label === "string" ? body.label : undefined;
    const made = core.createSession(
      grantOf(actor, devices.labelFor(request, label?.trim() || undefined)),
    );
    return devices.signedIn(made, request);
  });

  // Signing out ends the session, not just the cookie.
  app.delete("/api/session", (c) => {
    const request = c.req.raw;
    const secret = deps.open ? null : readCookie(request, SESSION_COOKIE);
    const actor = secret ? core.authenticateSession(secret) : null;
    if (actor?.sessionId !== undefined) {
      core.endSession(actor.sessionId);
      accessEnded();
    }
    return new Response(null, {
      status: 204,
      headers: { "Set-Cookie": clearedCookie(isHttps(request)) },
    });
  });

  // A friend opens a link: its secret buys a guest cookie that reads one ask and gives one
  // opinion. Its own cookie, sent only to /api, so a session on the same browser stays as it was.
  app.post(PATHS.guest, async (c) => {
    refuseSharingInOpenMode();
    const request = c.req.raw;
    const body = await readJson(request);
    const secret = isRecord(body) ? body.secret : undefined;
    if (typeof secret !== "string" || secret === "" || secret.length > 200) {
      throw new ShowbyError("invalid", "Send { secret } from a shared link.");
    }
    const made = core.openShare(secret);
    if ("error" in made) throw made.error;
    return Response.json(core.sharedAsk(made.actor, undefined), {
      headers: {
        "Set-Cookie": guestCookie(made.secret, made.actor.shareId!, isHttps(request)),
      },
    });
  });

  function refuseSharingInOpenMode() {
    if (!deps.open) return;
    throw new ShowbyError(
      "invalid",
      "A friend could not open a link to this Showby: it is in open mode, which serves only this machine.",
      {
        hint: "Share from a Showby others can reach: one on Cloudflare, or `showby serve --remote` with SHOWBY_PERSON_TOKEN set, on an address your friend can open.",
      },
    );
  }

  // Hono routes HEAD as GET; a real GET of a blob is not offered. A `?part` is stored and
  // checked like any blob but not probed or registered; HEAD with `?part` looks in storage.
  app.on(["GET", "PUT"], "/api/blobs/:sha256", async (c) => {
    if (c.req.method === "GET")
      throw new ShowbyError("not_found", "Blobs are read through /api/files.");
    requireActor(c.req.raw, ["ask", "answer", "admin"]);
    const sha256 = blobName(c.req.param("sha256"));
    const body = c.req.raw.body ?? new Blob([]).stream();
    const part = c.req.query("part") !== undefined;
    const stored = part ? await blobs.head(sha256) : null;
    const existing: BlobRecord | null = part
      ? stored && { sha256, size: stored.size }
      : core.getBlob(sha256);
    if (c.req.method === "HEAD") return new Response(null, { status: existing ? 200 : 404 });
    if (existing) {
      await body.cancel();
      return Response.json(existing);
    }
    const options = { register: !part, declared: declaredType(c.req.raw) };
    return Response.json(await storeBlob(sha256, body, c.req.raw, options));
  });

  // Nothing is kept between calls, so an interrupted upload resumes by sending the missing parts.
  app.post("/api/blobs/:sha256/join", async (c) => {
    requireActor(c.req.raw, ["ask", "answer", "admin"]);
    const sha256 = blobName(c.req.param("sha256"));
    const parts = readParts(await readJson(c.req.raw));
    requireActor(c.req.raw, ["ask", "answer", "admin"]);
    const existing = core.getBlob(sha256);
    if (existing) {
      await deleteParts(sha256, parts);
      return Response.json(existing);
    }
    // Another join of the same file may finish first and delete the parts: then its record is the answer.
    const joinedElsewhere = (error: ShowbyError) => {
      requireActor(c.req.raw, ["ask", "answer", "admin"]);
      const record = core.getBlob(sha256);
      if (record) return Response.json(record);
      throw error;
    };
    for (const part of parts) {
      if (!(await blobs.head(part))) return joinedElsewhere(missingPart(part));
    }
    const joined = joinParts(parts);
    let record: BlobRecord;
    try {
      record = await storeBlob(sha256, joined.body, c.req.raw, { register: true });
    } catch (error) {
      // A part that vanished while being read is the real reason.
      const failure = joined.failure();
      if (failure) return joinedElsewhere(failure);
      throw error;
    }
    await deleteParts(sha256, parts);
    return Response.json(record);
  });

  // A part can be a whole take in another request. Protect its bytes through
  // probing and registration, and let a deletion already started finish before writing.
  const writing = new Map<string, { count: number; refused: boolean; accepted: boolean }>();
  const deleting = new Map<string, Promise<void>>();

  async function deleteUnused(sha256: string) {
    if (!blobs.delete || writing.has(sha256) || core.getBlob(sha256)) return;
    const pending = deleting.get(sha256);
    if (pending) return pending;
    const removal = blobs.delete(sha256).catch((error: unknown) => {
      console.error(`Could not delete unused blob ${sha256}:`, error);
    });
    deleting.set(sha256, removal);
    await removal;
    deleting.delete(sha256);
  }

  async function deleteParts(sha256: string, parts: string[]) {
    for (const part of new Set(parts)) {
      if (part !== sha256) await deleteUnused(part);
    }
  }

  function joinParts(parts: string[]) {
    let index = 0;
    let reader: {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(reason?: unknown): Promise<void>;
    } | null = null;
    let failure: ShowbyError | undefined;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          for (;;) {
            if (!reader) {
              if (index === parts.length) return controller.close();
              const part = parts[index++]!;
              const stored = await blobs.get(part);
              if (!stored) {
                failure = missingPart(part);
                throw failure;
              }
              reader = stored.body.getReader();
            }
            const { done, value } = await reader.read();
            if (done) reader = null;
            else if (value) return controller.enqueue(value);
          }
        },
        async cancel(reason) {
          await reader?.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
    return { body, failure: () => failure };
  }

  async function storeBlob(
    sha256: string,
    body: ReadableStream<Uint8Array>,
    request: Request,
    options: { register: boolean; declared?: string },
  ): Promise<BlobRecord> {
    const uploads = writing.get(sha256) ?? { count: 0, refused: false, accepted: false };
    uploads.count++;
    writing.set(sha256, uploads);
    try {
      const pending = deleting.get(sha256);
      if (pending) await pending;
      const record = await putAndProbe(sha256, body, options);
      // The upload may have taken a long time: the caller must still be allowed, or the bytes go.
      try {
        requireActor(request, ["ask", "answer", "admin"]);
      } catch (error) {
        uploads.refused = true;
        throw error;
      }
      if (options.register) core.registerBlob(record);
      uploads.accepted = true;
      return record;
    } finally {
      if (--uploads.count === 0) {
        writing.delete(sha256);
        if (uploads.refused && !uploads.accepted) await deleteUnused(sha256);
      }
    }
  }

  async function putAndProbe(
    sha256: string,
    body: ReadableStream<Uint8Array>,
    options: { register: boolean; declared?: string },
  ): Promise<BlobRecord> {
    const hasher = (deps.sha256 ?? createSha256)();
    let size = 0;
    let mismatch = false;
    const hashing = new TransformStream<Uint8Array, Uint8Array>({
      async transform(chunk, controller) {
        await hasher.update(chunk);
        size += chunk.byteLength;
        controller.enqueue(chunk);
      },
      async flush(controller) {
        // Failing the stream makes `blobs.put` leave nothing behind.
        if ((await hasher.digest()) !== sha256) {
          mismatch = true;
          controller.error(new Error("hash mismatch"));
        }
      },
    });
    try {
      await blobs.put(sha256, body.pipeThrough(hashing));
    } catch (error) {
      if (mismatch) {
        throw new ShowbyError(
          "invalid",
          "The bytes do not match the SHA-256 they were sent under.",
          {
            hint: "Hash the file again and upload it under that name.",
          },
        );
      }
      throw error;
    }

    const record: BlobRecord = { sha256, size };
    if (options.register) {
      let found: { mime?: string; duration?: number } = {};
      try {
        found = await probe({
          size,
          read: (offset, length) => readRange(sha256, size, offset, length),
        });
      } catch {
        // An unreadable file is still stored; it just has no sniffed type or length.
      }
      const mime = found.mime ?? options.declared;
      if (mime) record.mime = mime;
      if (found.duration !== undefined) record.duration = found.duration;
    }
    return record;
  }

  async function readRange(sha256: string, size: number, offset: number, length: number) {
    const count = Math.max(0, Math.min(length, size - offset));
    if (count === 0) return new Uint8Array(0);
    const stored = await blobs.get(sha256, { offset, length: count });
    if (!stored) return new Uint8Array(0);
    return new Uint8Array(await new Response(stored.body).arrayBuffer());
  }

  // On Cloudflare, the reply names the files the caller may read, so the Worker near them can send
  // the bytes from there (FILES_HEADER).
  const named = (files: [path: string, file: StoredFile][]): Record<string, string> =>
    deps.host === "cloudflare" && files.length > 0
      ? { [FILES_HEADER]: encodeURIComponent(JSON.stringify(files)) }
      : {};

  async function sendFile(request: Request, file: StoredFile): Promise<Response> {
    const response = await serveFile(request, file, blobs);
    const { pathname } = new URL(request.url);
    for (const [name, value] of Object.entries(named([[pathname, file]]))) {
      response.headers.set(name, value);
    }
    return response;
  }

  async function sendPoster(
    request: Request,
    poster: { blob: string; mime: string; size: number } | null,
  ): Promise<Response> {
    if (!poster) throw new ShowbyError("not_found", "This file has no poster.");
    return sendFile(request, posterFile(poster));
  }

  /** What gave an actor access, and whether that still works. */
  function accessKey(actor: Actor): string {
    if (deps.open) return "open";
    if (actor.sessionId !== undefined) return `session:${actor.sessionId}`;
    if (actor.tokenId !== undefined) return `token:${actor.tokenId}`;
    return `person:${personMark ?? ""}`;
  }
  function accessValid(key: string): boolean {
    if (deps.open) return key === "open";
    if (closed) return false;
    const [kind, value = ""] = key.split(/:(.*)/s);
    if (kind === "session") return core.sessionInfo(Number(value)) !== null;
    if (kind === "token") return core.tokenLive(Number(value));
    return kind === "person" && value === personMark;
  }

  const pages = createPages({
    core,
    blobs,
    now,
    sha256: async (bytes) => {
      const hasher = (deps.sha256 ?? createSha256)();
      await hasher.update(bytes);
      return hasher.digest();
    },
    store: async (sha256, bytes) => {
      const record = await putAndProbe(
        sha256,
        new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(),
        {
          register: false,
        },
      );
      core.registerBlob(record);
    },
    find: ({ of, id, index }) => (of === "ask" ? core.fileBlob(id, index) : answerFile(id, index)),
    valid: (access, page) => {
      const share = /^share:(\d+)$/.exec(access)?.[1];
      if (!share) return accessValid(access);
      return page.of === "ask" && !deps.open && !closed && core.shareLive(Number(share));
    },
  });
  /** An answer's file for a caller already checked against it. */
  const answerFile = (verdictId: number, index: number) =>
    core.answerFileBlob(PERSON, verdictId, index);

  const numbered = (id: string, index: string): [number, number] | null => {
    const found: [number, number] = [Number(id), Number(index)];
    return found.every(Number.isSafeInteger) ? found : null;
  };
  const noFile = () => new ShowbyError("not_found", "There is no such file.");
  const noStore = { headers: { "Cache-Control": "no-store" } };

  // A page file, ready to open in a frame (pages.ts).
  app.get("/api/files/:ask/:index/page", async (c) => {
    const at = numbered(c.req.param("ask"), c.req.param("index"));
    const access = requireReader(c.req.raw, at?.[0] ?? Number.NaN);
    if (!at) throw noFile();
    const page: PageOf = { of: "ask", id: at[0], index: at[1] };
    return Response.json(await pages.open(page, access), noStore);
  });
  app.get("/api/files/:ask/:index/zip", (c) => {
    const at = numbered(c.req.param("ask"), c.req.param("index"));
    requireReader(c.req.raw, at?.[0] ?? Number.NaN);
    const file = at && core.fileBlob(...at);
    if (!file) throw noFile();
    return pages.zip({ of: "ask", id: at[0], index: at[1] }, file);
  });
  app.get("/api/answers/:verdict/:index/page", async (c) => {
    const actor = requireActor(c.req.raw, ["ask", "answer", "review", "watch"]);
    const at = numbered(c.req.param("verdict"), c.req.param("index"));
    if (!at || !core.answerFileBlob(actor, ...at)) throw noFile();
    const page: PageOf = { of: "answer", id: at[0], index: at[1] };
    return Response.json(await pages.open(page, accessKey(actor)), noStore);
  });
  app.on("GET", ["/api/pages/:ticket", "/api/pages/:ticket/*"], async (c) => {
    const { ticket, path } = pageAddress(new URL(c.req.url).pathname)!;
    const view = await pages.byTicket(ticket);
    return path === null
      ? Response.json(view, noStore)
      : servePageFile(c.req.raw, view, path, blobs);
  });

  /** The files of the asks in a reply, for a caller who may read any ask's files. */
  function filesOf(name: OperationName, actor: Actor, output: unknown) {
    const found: [string, StoredFile][] = [];
    if (deps.host !== "cloudflare" || !LISTS_ASKS.has(name) || !isRecord(output)) return found;
    if (!actor.scopes.some((scope) => READER_SCOPES.has(scope))) return found;
    const asks = [output.window ?? output.asks ?? output.ask ?? []].flat() as Ask[];
    for (const ask of asks) {
      for (const { index } of ask.files ?? []) {
        const file = core.fileBlob(ask.id, index);
        if (file) found.push([PATHS.file(ask.id, index), file]);
        const poster = core.posterBlob(ask.id, index);
        if (poster) found.push([PATHS.poster(ask.id, index), posterFile(poster)]);
        if (found.length >= MAX_NAMED_FILES) return found;
      }
    }
    return found;
  }

  app.get("/api/files/:ask/:index", async (c) => {
    const askId = Number(c.req.param("ask"));
    requireReader(c.req.raw, askId);
    const index = Number(c.req.param("index"));
    const file =
      Number.isSafeInteger(askId) && Number.isSafeInteger(index)
        ? core.fileBlob(askId, index)
        : null;
    if (!file) throw new ShowbyError("not_found", "There is no such file.");
    return sendFile(c.req.raw, file);
  });

  // What the person attached to an answer. The agent that asked reads it with its own token.
  app.get("/api/answers/:verdict/:index", async (c) => {
    const actor = requireActor(c.req.raw, ["ask", "answer", "review", "watch"]);
    const verdictId = Number(c.req.param("verdict"));
    const index = Number(c.req.param("index"));
    const file =
      Number.isSafeInteger(verdictId) && Number.isSafeInteger(index)
        ? core.answerFileBlob(actor, verdictId, index)
        : null;
    if (!file) throw new ShowbyError("not_found", "There is no such file.");
    return sendFile(c.req.raw, file);
  });

  app.get("/api/files/:ask/:index/poster", async (c) => {
    const askId = Number(c.req.param("ask"));
    requireReader(c.req.raw, askId);
    const index = Number(c.req.param("index"));
    const poster =
      Number.isSafeInteger(askId) && Number.isSafeInteger(index)
        ? core.posterBlob(askId, index)
        : null;
    return sendPoster(c.req.raw, poster);
  });

  // A map note's picture or clip, and a clip's still, under a take's protections.
  function mapFile(request: Request, map: string, note: string, poster: boolean) {
    const actor = requireActor(request, ["answer", "review", "watch", "ask"]);
    const [mapId, noteId] = [Number(map), Number(note)];
    const ok = Number.isSafeInteger(mapId) && Number.isSafeInteger(noteId);
    return ok ? core.mapFileBlob(actor, mapId, noteId, poster) : null;
  }
  app.get("/api/maps/:map/:note", async (c) => {
    const file = mapFile(c.req.raw, c.req.param("map"), c.req.param("note"), false);
    if (!file) throw new ShowbyError("not_found", "There is no such file.");
    return sendFile(c.req.raw, file);
  });
  app.get("/api/maps/:map/:note/poster", async (c) =>
    sendPoster(c.req.raw, mapFile(c.req.raw, c.req.param("map"), c.req.param("note"), true)),
  );

  app.get("/plugins/:id/:path{.+}", async (c) => {
    requireActor(c.req.raw, null);
    const file = core.pluginBlob(c.req.param("id"), c.req.param("path"));
    if (!file) throw new ShowbyError("not_found", "There is no such plugin file.");
    const etag = `"${file.blob}"`;
    // They keep their types, as the page imports them as modules and styles; the sandbox stops
    // any running as a document at Showby's origin, and a navigation to one is a download.
    const headers = new Headers({
      "Content-Type": parseType(file.mime)?.essence ?? "application/octet-stream",
      "Content-Security-Policy": "sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache",
      Vary: "Sec-Fetch-Dest, Accept",
      ETag: etag,
    });
    if (isDocumentRequest(c.req.raw)) {
      headers.set(
        "Content-Disposition",
        disposition("attachment", c.req.param("path").split("/").at(-1)!),
      );
    }
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    headers.set("Content-Length", String(file.size));
    if (c.req.method === "HEAD") return new Response(null, { headers });
    const stored = await blobs.get(file.blob);
    if (!stored)
      throw new ShowbyError("not_found", "This plugin file's bytes are missing from storage.");
    return new Response(stored.body, { headers });
  });

  app.get("/api/projects/:project/icon", async (c) => {
    const actor = requireActor(c.req.raw, null);
    const icon = core.projectIconBlob(actor, c.req.param("project"));
    return servePicture(c.req.raw, blobs, icon, "icon", c.req.query("v"));
  });

  app.get("/api/backdrop/:scheme", async (c) => {
    requireActor(c.req.raw, ["answer", "review", "watch"]);
    const picture = core.backdropBlob(c.req.param("scheme"));
    return servePicture(c.req.raw, blobs, picture, "backdrop", c.req.query("v"));
  });

  app.post("/api/:operation", async (c) => {
    const name = c.req.param("operation");
    if (!Object.hasOwn(OPERATIONS, name)) {
      throw new ShowbyError("not_found", `There is no operation called "${name}".`, {
        hint: `This Showby is version ${deps.version} and may be older than the program calling it. Update this Showby, then try again.`,
      });
    }
    const operation = name as OperationName;
    // Checked before the body is read, so a stranger cannot make the server read one, and again
    // after, so a slow body cannot outlast a sign-out. The core checks once more in its transaction.
    // A guest operation is the friend's page's alone, by its guest cookie; nothing else takes that.
    const guest = OPERATIONS[operation].scope === GUEST;
    if (guest && !holdsLink(c.req.raw)) requireGuest(c.req.raw);
    if (!guest) requireActor(c.req.raw, null);
    const input = await readJson(c.req.raw);
    const share = isRecord(input) && typeof input.share === "number" ? input.share : undefined;
    const actor = guest ? requireGuest(c.req.raw, share) : requireActor(c.req.raw, null);
    if (operation === "me") return Response.json(me(actor));
    const output = await run(operation, actor, input, c.req.raw);
    if (operation === "ask") await readyPages(output);
    return Response.json(output, { headers: named(filesOf(operation, actor, output)) });
  });

  /** While the agent sends it rather than while the person looks. One that fails is tried again then. */
  async function readyPages(output: unknown) {
    const ask = isRecord(output) ? (output.ask as Partial<Ask> | undefined) : undefined;
    const indexes = (ask?.files ?? []).flatMap((file) => (file.kind === "page" ? file.index : []));
    if (!ask?.id || indexes.length === 0) return;
    await pages.ready(ask.id, indexes).catch((error: unknown) => {
      console.error(`Could not make the pages of ask ${ask.id} ready:`, error);
    });
  }

  async function run(name: OperationName, actor: Actor, input: unknown, request: Request) {
    const signal = request.signal;
    if (isServerOperation(name)) {
      const output = await devices.serverOperation(name, actor, input, request);
      noticeChanges();
      return output;
    }
    if (name === "startPairing") devices.refuseInOpenMode();
    if (name === "shareAsk") refuseSharingInOpenMode();
    const call = core[name as CoreOperationName] as (actor: Actor, input: unknown) => unknown;
    // Making keys and sending need Web Crypto and fetch, so the server does those around the core.
    const allowed = permits(OPERATIONS[name].scope, actor.scopes);
    if (allowed && name === "pushKey") await notifier.keys();
    if (allowed && name === "setProjectIcon") await sniffPicture(core, blobs, input, "icon");
    if (allowed && name === "setBackdrop") await sniffPicture(core, blobs, input, "backdrop");
    let output = call(actor, input);
    if (name === "subscribePush") rememberOrigin(request);
    if (name === "listPushDevices" && isRecord(output))
      output = { ...output, looking: lookingNow() };
    if (
      (name === "startPairing" || name === "shareAsk") &&
      isRecord(output) &&
      typeof output.url === "string"
    ) {
      output = { ...output, url: devices.pairingUrl(output.url, request) };
    }
    if (name === "testPush" && isRecord(output) && output.sent === true) {
      const endpoint = isRecord(input) ? input.endpoint : undefined;
      if (typeof endpoint === "string") output = { sent: await notifier.test(endpoint) };
      else {
        const reached = await notifier.testAll();
        output = { sent: reached > 0, devices: reached };
      }
    }
    noticeChanges();
    if (ENDING_OPERATIONS.has(name)) accessEnded();
    const wait = isRecord(input) && typeof input.wait === "number" ? input.wait : 0;
    if (!WAITING_OPERATIONS.has(name) || !(wait > 0)) return output;
    const deadline = Date.now() + Math.min(wait, MAX_WAIT_SECONDS) * 1000;
    while (isEmpty(output) && !signal.aborted && Date.now() < deadline) {
      await nextChange(deadline - Date.now(), signal);
      output = call(actor, input);
    }
    return output;
  }

  function rememberOrigin(request: Request) {
    const origin = request.headers.get("origin") ?? new URL(request.url).origin;
    const page = !deps.open && isHttps(request) ? origin.replace(/^http:/, "https:") : origin;
    if (core.getPrivate(ORIGIN_KEY) !== page) core.setPrivate(ORIGIN_KEY, page);
  }

  app.all("/api/*", () => {
    throw new ShowbyError("not_found", "There is nothing at this address.");
  });

  app.all("*", async (c) => {
    const response = deps.assets ? await deps.assets(c.req.raw) : null;
    return (
      response ?? errorResponse(new ShowbyError("not_found", "There is nothing at this address."))
    );
  });

  function lookingChanged() {
    try {
      if (notifier.presenceEnded()) deps.schedule?.();
    } catch (error) {
      console.error("The notifier failed:", error);
    }
  }

  function lookingNow(): Looker[] {
    const byLabel = new Map<string, Set<Looker["scopes"][number]>>();
    for (const looker of deps.lookers?.() ?? []) {
      const scopes = byLabel.get(looker.label) ?? new Set();
      for (const scope of looker.scopes) scopes.add(scope);
      byLabel.set(looker.label, scopes);
    }
    return [...byLabel].map(([label, scopes]) => ({ label, scopes: [...scopes] }));
  }

  return {
    fetch: async (request) => app.fetch(request),
    authenticate,
    liveActor(request) {
      try {
        refuseFirst(request);
        // No Origin is the waker; a browser always sends one.
        const origin = request.headers.get("origin");
        if (origin !== null && !isOwnOrigin(origin, request)) {
          throw new ShowbyError("forbidden", "The live feed only opens from Showby's own page.");
        }
        const actor = authenticate(request);
        if (!actor) {
          throw new ShowbyError("unauthorized", "Sign in with a token to follow changes.", {
            hint: "Send `Authorization: Bearer <token>`, or sign in on the page first.",
          });
        }
        return actor;
      } catch (error) {
        return errorResponse(error);
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async tick() {
      await notifier.check();
      noticeChanges(false);
    },
    nextTick: () => notifier.nextTick(),
    liveLabel(request, actor) {
      const session = actor.sessionId === undefined ? null : core.sessionInfo(actor.sessionId);
      return session?.label || deviceLabel(request.headers.get("user-agent"));
    },
    heard(scopes, beat) {
      try {
        notifier.heard(scopes, new Date(now().getTime() - beat.idle), beat.ask);
        if (beat.type === "away") lookingChanged();
      } catch (error) {
        console.error("The notifier failed:", error);
      }
    },
    lookingChanged,
    accessKey,
    accessValid,
    onAccessEnded(listener) {
      accessListeners.add(listener);
      return () => accessListeners.delete(listener);
    },
  };
}

function grantOf(actor: Actor, label: string): Grant {
  return {
    scopes: actor.scopes,
    project: actor.project ?? null,
    lane: actor.lane ?? null,
    via: "token",
    label,
    parent: parentOf(actor),
  };
}

/** Sent only to /api, so it never rides along on the page itself. */
/** One cookie per link, so a second link opened in the same browser never replaces the first. */
function guestCookie(secret: string, share: number, secure: boolean): string {
  const maxAge = SHARE.days * 24 * 60 * 60;
  return `${GUEST_COOKIE}_${share}=${encodeURIComponent(secret)}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

const ENDING_OPERATIONS = new Set<OperationName>(["revokeSession", "revokeToken", "removePasskey"]);
/** How long the same old token cookie keeps getting the same new session. */
const OLD_COOKIE_REUSE_MS = 60_000;

const SIGN_IN_PATHS = new Set(["/api/session", "/api/pair", "/api/passkey/verify"]);

function isServerOperation(name: OperationName): name is ServerOperationName {
  return (SERVER_OPERATIONS as readonly string[]).includes(name);
}

function errorResponse(error: unknown): Response {
  if (error instanceof ShowbyError) {
    return Response.json(error.toBody(), { status: error.status });
  }
  if (isZodError(error)) {
    const message = error.issues
      .map((issue) => `${issue.path.length ? issue.path.join(".") : "input"}: ${issue.message}`)
      .join("; ");
    return Response.json(new ShowbyError("invalid", message).toBody(), { status: 400 });
  }
  console.error(error);
  const internal = new ShowbyError("internal", "Something went wrong inside Showby.", {
    hint: "Try again. If it keeps happening, the server's log says what failed.",
  });
  return Response.json(internal.toBody(), { status: 500 });
}

function isZodError(
  error: unknown,
): error is { issues: { path: PropertyKey[]; message: string }[] } {
  return (
    error instanceof Error &&
    error.name === "ZodError" &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}

async function readJson(request: Request): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= MAX_JSON_BYTES)) throw bodyTooLarge();
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {});
      throw bodyTooLarge();
    }
    chunks.push(value);
  }
  const text = await new Blob(chunks).text();
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ShowbyError("invalid", "The body is not JSON.");
  }
}

function bodyTooLarge(): ShowbyError {
  return new ShowbyError("invalid", `The body is larger than ${MAX_JSON_BYTES} bytes.`, {
    hint: "Send the bytes of a file to PUT /api/blobs/<sha256>, and only their names in JSON.",
  });
}

function callEach<T>(listeners: Set<(value: T) => void>, failed: string, value?: T) {
  for (const listener of listeners) {
    try {
      listener(value as T);
    } catch (error) {
      console.error(failed, error);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isEmpty(output: unknown): boolean {
  if (!isRecord(output)) return false;
  const list = output.letters ?? output.events;
  return Array.isArray(list) && list.length === 0;
}

export function usablePersonToken(token: string | undefined): boolean {
  if (!token || token.length < 24) return false;
  const lower = token.toLowerCase();
  return !lower.includes("change-me") && !lower.includes("changeme") && !lower.includes("replace");
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let difference = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    difference |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return difference === 0;
}

function readBearer(request: Request): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/** The guest cookies a request carries, the bare one from before included, oldest first as browsers
 * send them. The header's own size bounds how many there are. */
function guestCookies(request: Request): { name: string; secret: string }[] {
  const found: { name: string; secret: string }[] = [];
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    const name = part.slice(0, at).trim();
    if (at < 0 || !(name === GUEST_COOKIE || name.startsWith(`${GUEST_COOKIE}_`))) continue;
    const secret = readCookie(request, name);
    if (secret) found.push({ name, secret });
  }
  return found;
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim()) || null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function requestHost(request: Request): string {
  return (request.headers.get("host") ?? new URL(request.url).host).toLowerCase();
}

function isLoopbackHost(request: Request): boolean {
  const host = requestHost(request);
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return LOOPBACK.has(name ?? "");
}

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

function blobName(sha256: string): string {
  if (!SHA256.test(sha256)) {
    throw new ShowbyError("invalid", "A blob is named by its SHA-256 in lower-case hex.");
  }
  return sha256;
}

function readParts(body: unknown): string[] {
  const parts = isRecord(body) ? body.parts : undefined;
  if (
    !Array.isArray(parts) ||
    parts.length === 0 ||
    parts.length > MAX_PARTS ||
    !parts.every((part) => typeof part === "string" && SHA256.test(part))
  ) {
    throw new ShowbyError(
      "invalid",
      `Send { "parts": [...] } with 1 to ${MAX_PARTS} SHA-256 names in lower-case hex.`,
    );
  }
  return parts as string[];
}

function missingPart(sha256: string): ShowbyError {
  return new ShowbyError("missing_blob", `Part ${sha256} was never uploaded.`, {
    hint: "Upload the missing part (PUT /api/blobs/<sha256>?part), then join again.",
  });
}

function declaredType(request: Request): string | undefined {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return type && type !== "application/octet-stream" ? type : undefined;
}

function closedPage(): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Showby is closed</title>
<style>
body { margin: 0; padding: 48px 16px; background: #181818; color: #e6e6e6; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 36rem; margin: 0 auto; }
code, pre { font-family: ui-monospace, monospace; }
pre { background: #262626; padding: 12px 16px; border-radius: 6px; overflow-x: auto; }
</style>
</head>
<body>
<main>
<h1>This Showby has no token set</h1>
<p>It refuses everything until it has a person token, so nobody else can use it.</p>
<p>Make a random secret:</p>
<pre>openssl rand -base64 32</pre>
<p>Set it as <code>SHOWBY_PERSON_TOKEN</code> where this Showby runs, then restart it. Sign in on this page with the same secret.</p>
</main>
</body>
</html>
`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}
