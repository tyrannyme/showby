// The HTTP app over the core. Web-standard APIs only, so the same app runs on
// Bun and inside a Cloudflare Durable Object.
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
  SESSION_PREFIX,
  ShowbyError,
} from "@showby/protocol";
import { Hono } from "hono";
import type { App, AppDeps } from "./contract.ts";
import {
  clearedCookie,
  deviceLabel,
  mountDevices,
  normalizeOrigin,
  sessionCookie,
} from "./devices.ts";
import { mountIcons } from "./icons.ts";
import { mountBackdrops } from "./backdrops.ts";
import { createNotifier, ORIGIN_KEY } from "./push/notifier.ts";

const SHA256 = /^[0-9a-f]{64}$/;
const MAX_WAIT_SECONDS = 55;
/** Far past any take: 10,000 of the client's 32 MiB parts is over 300 GiB. */
const MAX_PARTS = 10_000;
/** Every JSON body is small; only blob uploads are large, and they are streamed. */
export const MAX_JSON_BYTES = 1024 * 1024;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const WAITING_OPERATIONS = new Set<OperationName>(["inbox", "events"]);

export function createApp(deps: AppDeps): App {
  const { core, blobs } = deps;
  const closed = !deps.open && !usablePersonToken(deps.personToken);
  const now = deps.now ?? (() => new Date());
  const publicOrigin = deps.publicOrigin ? normalizeOrigin(deps.publicOrigin) : undefined;
  const personMark = closed || deps.open ? null : sha256Hex(deps.personToken!);
  // A new person token ends the sessions and passkeys made from the old one.
  if (personMark) core.adoptPersonToken(personMark);
  /** Requests whose old token cookie was just turned into a session. */
  const upgraded = new WeakMap<Request, Actor>();
  /**
   * Old token cookies spent in the last minute, by a hash of the token, so the
   * same cookie arriving again before the browser stores the new one gets the
   * same session, not another.
   */
  const recentUpgrades = new Map<string, { made: SignedIn; at: number }>();
  const accessListeners = new Set<() => void>();

  /** Some access may have ended: the host checks its live sockets. */
  function accessEnded() {
    for (const listener of accessListeners) {
      try {
        listener();
      } catch (error) {
        console.error("An access listener failed:", error);
      }
    }
  }

  // The change bus: listeners from the host, and requests held open by `wait`.
  const listeners = new Set<(seq: number) => void>();
  const waiters = new Set<() => void>();
  let seen = safeLastSeq();

  const notifier = createNotifier({
    core,
    now: deps.now ?? (() => new Date()),
    fetch: deps.pushFetch ?? ((request) => fetch(request)),
    lookers: deps.lookers ?? (() => []),
    contact: deps.pushContact,
    timeoutMs: deps.pushTimeoutMs,
    wait: deps.pushWait,
  });

  function safeLastSeq(): number {
    try {
      return core.lastSeq();
    } catch {
      return 0;
    }
  }

  /** Tell waiters and listeners about a change; unless told not to, the notifier looks too. */
  function noticeChanges(notify = true) {
    const seq = core.lastSeq();
    if (seq <= seen) return;
    seen = seq;
    if (notify) {
      // Decided here, inside the request, and sent from the host's tick: the
      // send never depends on work the runtime may drop after the response.
      try {
        notifier.decide();
      } catch (error) {
        console.error("The notifier failed:", error);
      }
      deps.schedule?.();
      // Deciding reads the queue, which can end a "not now".
      seen = Math.max(seen, core.lastSeq());
    }
    for (const wake of waiters) wake();
    for (const listener of listeners) {
      try {
        listener(seen);
      } catch (error) {
        console.error("A change listener failed:", error);
      }
    }
  }

  /** Resolves on the next change, after `ms`, or when `signal` aborts. */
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
    return upgraded.get(request) ?? core.authenticateSession(cookie);
  }

  /**
   * A cookie from before sessions holds a token. It works once more: it is
   * spent on a session, and the response replaces the cookie.
   */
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
        // An old cookie that cannot be exchanged, as at a limit, is signed
        // out: the request goes on without it and the cookie is cleared.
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

  /** Over https, directly or (in remote mode) behind a proxy that says so. */
  function isHttps(request: Request): boolean {
    if (urlOf(request)?.protocol === "https:") return true;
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

  app.use(async (c, next) => {
    const request = c.req.raw;
    if (deps.open && !isLoopbackHost(request)) {
      throw new ShowbyError("forbidden", "Open mode only serves this machine.", {
        hint: "Use http://127.0.0.1 or http://localhost, or run `showby serve --remote` with SHOWBY_PERSON_TOKEN set.",
      });
    }
    if (closed) {
      if (isDocumentRequest(request)) return closedPage();
      throw new ShowbyError(
        "closed",
        "This Showby refuses everything until its person token is set.",
        {
          hint: "Set SHOWBY_PERSON_TOKEN to a random secret of at least 24 characters, then restart it.",
        },
      );
    }
    if (!isSafeMethod(request.method) && !readBearer(request) && isCrossOrigin(request)) {
      throw new ShowbyError("forbidden", "Another site may not act on this Showby.", {
        hint: "Call it from its own page, or send a token as `Authorization: Bearer <token>`.",
      });
    }
    const signingIn = SIGN_IN_PATHS.has(urlOf(request)?.pathname ?? "");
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

  // Pasting a token: the first sign-in, and the fallback. The cookie
  // holds a new session's secret, never the token.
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

  // Hono routes HEAD as GET; a real GET of a blob is not offered.
  // `?part` marks a piece of a larger upload: it is stored and checked against
  // its name like any blob, but not probed or registered, because nobody asks
  // about a part. HEAD with `?part` looks in storage instead of the record.
  app.on(["GET", "PUT"], "/api/blobs/:sha256", async (c) => {
    if (c.req.method === "GET")
      throw new ShowbyError("not_found", "Blobs are read through /api/files.");
    requireActor(c.req.raw, ["ask", "answer", "admin"]);
    const sha256 = blobName(c.req.param("sha256"));
    const body = c.req.raw.body ?? new Blob([]).stream();
    if (c.req.query("part") !== undefined) {
      const stored = await blobs.head(sha256);
      if (c.req.method === "HEAD") return new Response(null, { status: stored ? 200 : 404 });
      if (stored) {
        await body.cancel();
        return Response.json({ sha256, size: stored.size } satisfies BlobRecord);
      }
      return Response.json(await storeBlob(sha256, body, { register: false }));
    }
    const existing = core.getBlob(sha256);
    if (c.req.method === "HEAD") return new Response(null, { status: existing ? 200 : 404 });
    if (existing) {
      await body.cancel();
      return Response.json(existing);
    }
    return Response.json(
      await storeBlob(sha256, body, {
        register: true,
        declared: declaredType(c.req.raw),
        request: c.req.raw,
      }),
    );
  });

  // Join parts uploaded with `?part` into one blob, in order. Nothing is kept
  // between calls, so an interrupted upload resumes by uploading the parts
  // that are missing and joining again.
  app.post("/api/blobs/:sha256/join", async (c) => {
    requireActor(c.req.raw, ["ask", "answer", "admin"]);
    const sha256 = blobName(c.req.param("sha256"));
    const parts = readParts(await readJson(c.req.raw));
    const existing = core.getBlob(sha256);
    if (existing) return Response.json(existing);
    for (const part of parts) {
      if (!(await blobs.head(part))) throw missingPart(part);
    }
    const joined = joinParts(parts);
    let record: BlobRecord;
    try {
      record = await storeBlob(sha256, joined.body, { register: true, request: c.req.raw });
    } catch (error) {
      // A part that vanished while being read is the real reason.
      throw joined.failure() ?? error;
    }
    if (blobs.delete) {
      for (const part of new Set(parts)) {
        // A part that is also a registered blob, or is the result, stays.
        if (part === sha256 || core.getBlob(part)) continue;
        await blobs.delete(part).catch((error: unknown) => {
          console.error(`Could not delete part ${part} after joining:`, error);
        });
      }
    }
    return Response.json(record);
  });

  /** The parts' bytes one after another, read only as fast as they are consumed. */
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

  /** Store a stream under its SHA-256; refuse it if the bytes do not match. */
  async function storeBlob(
    sha256: string,
    body: ReadableStream<Uint8Array>,
    options: { register: boolean; declared?: string; request?: Request },
  ): Promise<BlobRecord> {
    const hasher = (deps.sha256 ?? createSha256)();
    let size = 0;
    let mismatch = false;
    const hashing = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hasher.update(chunk);
        size += chunk.byteLength;
        controller.enqueue(chunk);
      },
      flush(controller) {
        // Failing the stream makes `blobs.put` leave nothing behind.
        if (hasher.digest() !== sha256) {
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
    if (!options.register) return record;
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
    // The upload may have taken a long time: the caller must still be allowed.
    if (options.request) requireActor(options.request, ["ask", "answer", "admin"]);
    core.registerBlob(record);
    return record;
  }

  async function readRange(sha256: string, size: number, offset: number, length: number) {
    const count = Math.max(0, Math.min(length, size - offset));
    if (count === 0) return new Uint8Array(0);
    const stored = await blobs.get(sha256, { offset, length: count });
    if (!stored) return new Uint8Array(0);
    return new Uint8Array(await new Response(stored.body).arrayBuffer());
  }

  app.get("/api/files/:ask/:index", async (c) => {
    requireActor(c.req.raw, ["answer", "review", "watch"]);
    const askId = Number(c.req.param("ask"));
    const index = Number(c.req.param("index"));
    const file =
      Number.isSafeInteger(askId) && Number.isSafeInteger(index)
        ? core.fileBlob(askId, index)
        : null;
    if (!file) throw new ShowbyError("not_found", "There is no such file.");
    // A take is someone else's bytes. Only inert types are served as
    // themselves; every response is sandboxed, only HTML may run script (in
    // its own opaque origin, as the page's iframe expects), and a take is
    // never shown as a whole page at Showby's address.
    const served = fileType(file.mime);
    const headers = new Headers({
      "Content-Type": served.type,
      "Content-Disposition": disposition(
        isDocumentRequest(c.req.raw) ? "attachment" : "inline",
        file.name,
      ),
      "Content-Security-Policy": served.scripts ? "sandbox allow-scripts" : "sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Accept-Ranges": "bytes",
      Vary: "Sec-Fetch-Dest, Accept",
    });
    const range = parseRange(c.req.header("range"), file.size);
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    const { offset, length } = range ?? { offset: 0, length: file.size };
    // A page shown in the page's frame gets quiet scrollbars; a download, a
    // range and the stored bytes stay exactly as they were sent.
    const framed = !range && served.type === "text/html" && isFrameRequest(c.req.raw, file.mime);
    headers.set("Content-Length", String(framed ? length + FRAME_STYLE.length : length));
    if (range) headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
    const status = range ? 206 : 200;
    if (c.req.method === "HEAD") return new Response(null, { status, headers });
    const stored = await blobs.get(file.blob, range ? { offset, length } : undefined);
    if (!stored) throw new ShowbyError("not_found", "This file's bytes are missing from storage.");
    const body = framed ? stored.body.pipeThrough(appending(FRAME_STYLE)) : stored.body;
    return new Response(body, { status, headers });
  });

  app.get("/plugins/:id/:path{.+}", async (c) => {
    requireActor(c.req.raw, null);
    const file = core.pluginBlob(c.req.param("id"), c.req.param("path"));
    if (!file) throw new ShowbyError("not_found", "There is no such plugin file.");
    const etag = `"${file.blob}"`;
    // An admin installed these, and the page imports them as modules and
    // styles, so they keep their types. The sandbox header does nothing to a
    // module or a style, but stops any of them running as a document in the
    // Showby origin, and a navigation to one is a download.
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

  const icons = mountIcons(app, {
    core,
    blobs,
    requireActor: (request) => requireActor(request, null),
    isDocumentRequest,
    disposition,
  });

  const backdrops = mountBackdrops(app, {
    core,
    blobs,
    requireReader: (request) => void requireActor(request, ["answer", "review", "watch"]),
    isDocumentRequest,
    disposition,
  });

  app.post("/api/:operation", async (c) => {
    const name = c.req.param("operation");
    if (!Object.hasOwn(OPERATIONS, name)) {
      throw new ShowbyError("not_found", `There is no operation called "${name}".`);
    }
    const operation = name as OperationName;
    // Checked before the body is read, so a stranger cannot make the server
    // read one, and again after it has arrived, so a body sent slowly cannot
    // outlast a sign-out. The core checks once more inside its transaction.
    requireActor(c.req.raw, null);
    const input = await readJson(c.req.raw);
    const actor = requireActor(c.req.raw, null);
    if (operation === "me") return Response.json(me(actor));
    return Response.json(await run(operation, actor, input, c.req.raw));
  });

  async function run(name: OperationName, actor: Actor, input: unknown, request: Request) {
    const signal = request.signal;
    if (isServerOperation(name)) {
      const output = await devices.serverOperation(name, actor, input, request);
      noticeChanges();
      return output;
    }
    if (name === "startPairing") devices.refuseInOpenMode();
    const call = core[name as CoreOperationName] as (actor: Actor, input: unknown) => unknown;
    // The core stores and lists; making keys and sending need Web Crypto and
    // fetch, so the server does those around the core's call.
    if (name === "pushKey" && permits(OPERATIONS.pushKey.scope, actor.scopes)) {
      await notifier.keys();
    }
    if (name === "setProjectIcon" && permits(OPERATIONS.setProjectIcon.scope, actor.scopes)) {
      await icons.sniff(input);
    }
    if (name === "setBackdrop" && permits(OPERATIONS.setBackdrop.scope, actor.scopes)) {
      await backdrops.sniff(input);
    }
    let output = call(actor, input);
    if (name === "subscribePush") rememberOrigin(request);
    if (name === "listPushDevices" && isRecord(output))
      output = { ...output, looking: lookingNow() };
    if (name === "startPairing" && isRecord(output) && typeof output.url === "string") {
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

  /** The page's address as its browser sees it, for VAPID's `sub` when no contact is set. */
  function rememberOrigin(request: Request) {
    const origin = request.headers.get("origin") ?? urlOf(request)?.origin;
    if (!origin) return;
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

  /** The devices in use now, one line per device name, for `listPushDevices`. */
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
        const at = (deps.now ?? (() => new Date()))().getTime();
        notifier.heard(scopes, new Date(at - beat.idle));
        if (beat.type === "away") lookingChanged();
      } catch (error) {
        console.error("The notifier failed:", error);
      }
    },
    lookingChanged,
    accessKey(actor) {
      if (deps.open) return "open";
      if (actor.sessionId !== undefined) return `session:${actor.sessionId}`;
      if (actor.tokenId !== undefined) return `token:${actor.tokenId}`;
      return `person:${personMark ?? ""}`;
    },
    accessValid(key) {
      if (deps.open) return key === "open";
      if (closed) return false;
      const [kind, value = ""] = splitKey(key);
      if (kind === "session") return core.sessionInfo(Number(value)) !== null;
      if (kind === "token") return core.tokenLive(Number(value));
      return kind === "person" && value === personMark;
    },
    onAccessEnded(listener) {
      accessListeners.add(listener);
      return () => accessListeners.delete(listener);
    },
  };
}

/** What a session made from this actor's token may do, and what ends it. */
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

/** "session:12" as ["session", "12"]. */
function splitKey(key: string): [string, string] {
  const at = key.indexOf(":");
  return at < 0 ? [key, ""] : [key.slice(0, at), key.slice(at + 1)];
}

/** Operations that can end someone's access. */
const ENDING_OPERATIONS = new Set<OperationName>(["revokeSession", "revokeToken", "removePasskey"]);
/** How long the same old token cookie keeps getting the same new session. */
const OLD_COOKIE_REUSE_MS = 60_000;

/** Routes that set the cookie themselves, so an old cookie is not replaced there. */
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

/** The body as JSON, refused past MAX_JSON_BYTES without reading the rest. */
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
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  const text = new TextDecoder().decode(whole);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** An answer from `inbox` or `events` with nothing in it yet. */
function isEmpty(output: unknown): boolean {
  if (!isRecord(output)) return false;
  const list = output.letters ?? output.events;
  return Array.isArray(list) && list.length === 0;
}

function usablePersonToken(token: string | undefined): boolean {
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

function urlOf(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function requestHost(request: Request): string {
  return (request.headers.get("host") ?? urlOf(request)?.host ?? "").toLowerCase();
}

function isLoopbackHost(request: Request): boolean {
  const host = requestHost(request);
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return LOOPBACK.has(name ?? "");
}

function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

/** A browser request sent by a page from another origin. */
function isCrossOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") === "cross-site";
  try {
    return new URL(origin).host.toLowerCase() !== requestHost(request);
  } catch {
    return true;
  }
}

function blobName(sha256: string): string {
  if (!SHA256.test(sha256)) {
    throw new ShowbyError("invalid", "A blob is named by its SHA-256 in lower-case hex.");
  }
  return sha256;
}

/** `{ parts: [sha256, …] }`, in the order their bytes are joined. */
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

const TYPE_TOKEN = /^[a-z0-9!#$&^_.+-]+$/;

/**
 * A stored type, read strictly: one type, lower-cased, with only a charset
 * kept from its parameters. Null for anything else, a list included.
 */
function parseType(stored: string): { essence: string; charset?: string } | null {
  const value = stored.trim().toLowerCase();
  if (value.includes(",")) return null;
  const [essence = "", ...params] = value.split(";").map((part) => part.trim());
  const [top = "", sub = "", ...rest] = essence.split("/");
  if (rest.length > 0 || !TYPE_TOKEN.test(top) || !TYPE_TOKEN.test(sub)) return null;
  let charset: string | undefined;
  for (const param of params) {
    const match = /^charset=("?)([a-z0-9_.:-]+)\1$/.exec(param);
    if (match) charset = match[2];
  }
  return { essence, charset };
}

/**
 * How a take is served. Pictures (but not SVG, which is a document), clips,
 * sounds and plain text go as themselves; HTML and SVG go as themselves only
 * because every file response is sandboxed and never a top-level page;
 * everything else is bytes to download.
 */
export function fileType(stored: string): { type: string; scripts: boolean } {
  const parsed = parseType(stored);
  if (!parsed) return { type: "application/octet-stream", scripts: false };
  const { essence, charset } = parsed;
  if (essence === "text/html") return { type: essence, scripts: true };
  if (essence === "image/svg+xml") return { type: essence, scripts: false };
  if (essence === "text/plain") {
    return { type: charset ? `text/plain; charset=${charset}` : essence, scripts: false };
  }
  const [top, sub = ""] = essence.split("/");
  const media = top === "image" || top === "video" || top === "audio";
  if (media && !/xml|svg|html/.test(sub)) return { type: essence, scripts: false };
  return { type: "application/octet-stream", scripts: false };
}

/**
 * What a page take shown in the page's frame gets after its own bytes: thin
 * scrollbars in a grey that sits on a light page or a dark one, over no track,
 * so the frame's chrome matches the page around it instead of the browser's
 * default. At zero specificity, so any scrollbar the page styles itself wins.
 * Appended rather than put first, so it can never come before a doctype.
 */
export const FRAME_STYLE = new TextEncoder().encode(
  "\n<style data-showby-frame>:where(*){scrollbar-width:thin}" +
    ":where(:root){scrollbar-color:rgb(128 128 128 / 0.5) transparent}</style>\n",
);

/** A page's frame asking for a take whose text an ASCII style can follow (not UTF-16). */
function isFrameRequest(request: Request, mime: string): boolean {
  if (request.headers.get("sec-fetch-dest")?.toLowerCase() !== "iframe") return false;
  return !/utf-?16/i.test(parseType(mime)?.charset ?? "");
}

/** A stream that passes every chunk through, then adds `tail`. */
function appending(tail: Uint8Array): TransformStream<Uint8Array, Uint8Array> {
  return new TransformStream({
    flush(controller) {
      controller.enqueue(tail);
    },
  });
}

/**
 * A browser opening the address as a page, rather than a page embedding or
 * fetching it. Without Fetch Metadata, a request that asks for HTML.
 */
function isDocumentRequest(request: Request): boolean {
  const dest = request.headers.get("sec-fetch-dest");
  if (dest !== null) return dest.toLowerCase() === "document";
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/html");
}

function disposition(kind: "inline" | "attachment", name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** A closed Showby, for a person's browser: a page that says what to do, with nothing to load. */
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

/** A single `bytes=` range, null for none (or several), or unsatisfiable. */
function parseRange(
  header: string | undefined,
  size: number,
): { offset: number; length: number } | null | "unsatisfiable" {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!match) return null;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return null;
  let start: number;
  let end: number;
  if (from === "") {
    start = Math.max(0, size - Number(to));
    end = size - 1;
  } else {
    start = Number(from);
    end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { offset: start, length: end - start + 1 };
}
