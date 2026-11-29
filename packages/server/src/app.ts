// The HTTP app over the core. Web-standard APIs only, so the same app runs on
// Bun and inside a Cloudflare Durable Object.
import { createSha256, PERSON, probe } from "@showby/core";
import {
  type Actor,
  type BlobRecord,
  type Me,
  OPERATIONS,
  type OperationName,
  type Scope,
  SESSION_COOKIE,
  ShowbyError,
} from "@showby/protocol";
import { Hono } from "hono";
import type { App, AppDeps } from "./contract.ts";

const SHA256 = /^[0-9a-f]{64}$/;
const MAX_WAIT_SECONDS = 55;
/** Far past any take: 10,000 of the client's 32 MiB parts is over 300 GiB. */
const MAX_PARTS = 10_000;
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const WAITING_OPERATIONS = new Set<OperationName>(["inbox", "events"]);

export function createApp(deps: AppDeps): App {
  const { core, blobs } = deps;
  const closed = !deps.open && !usablePersonToken(deps.personToken);

  // The change bus: listeners from the host, and requests held open by `wait`.
  const listeners = new Set<(seq: number) => void>();
  const waiters = new Set<() => void>();
  let seen = safeLastSeq();

  function safeLastSeq(): number {
    try {
      return core.lastSeq();
    } catch {
      return 0;
    }
  }

  function noticeChanges() {
    const seq = core.lastSeq();
    if (seq <= seen) return;
    seen = seq;
    for (const wake of waiters) wake();
    for (const listener of listeners) {
      try {
        listener(seq);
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
    const secret = readBearer(request) ?? readCookie(request, SESSION_COOKIE);
    return secret ? actorForSecret(secret) : null;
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

  function me(actor: Actor): Me {
    return {
      scopes: [...actor.scopes],
      lane: actor.lane,
      host: deps.host,
      open: deps.open,
      version: deps.version,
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
    await next();
  });

  app.post("/api/session", async (c) => {
    const body = await readJson(c.req.raw);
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
    const secure = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}${secure}`;
    return Response.json(me(actor), { headers: { "Set-Cookie": cookie } });
  });

  app.delete("/api/session", (c) => {
    const secure = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
    const cookie = `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
    return new Response(null, { status: 204, headers: { "Set-Cookie": cookie } });
  });

  // Hono routes HEAD as GET; a real GET of a blob is not offered.
  // `?part` marks a piece of a larger upload: it is stored and checked against
  // its name like any blob, but not probed or registered, because nobody asks
  // about a part. HEAD with `?part` looks in storage instead of the record.
  app.on(["GET", "PUT"], "/api/blobs/:sha256", async (c) => {
    if (c.req.method === "GET")
      throw new ShowbyError("not_found", "Blobs are read through /api/files.");
    requireActor(c.req.raw, ["ask", "admin"]);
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
      await storeBlob(sha256, body, { register: true, declared: declaredType(c.req.raw) }),
    );
  });

  // Join parts uploaded with `?part` into one blob, in order. Nothing is kept
  // between calls, so an interrupted upload resumes by uploading the parts
  // that are missing and joining again.
  app.post("/api/blobs/:sha256/join", async (c) => {
    requireActor(c.req.raw, ["ask", "admin"]);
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
      record = await storeBlob(sha256, joined.body, { register: true });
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
    options: { register: boolean; declared?: string },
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
    const headers = new Headers({
      "Content-Type": file.mime,
      "Content-Disposition": inlineDisposition(file.name),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Accept-Ranges": "bytes",
    });
    if (isActiveContent(file.mime)) {
      // Someone's HTML: it runs, but never as the Showby origin.
      headers.set("Content-Security-Policy", "sandbox allow-scripts");
    }
    const range = parseRange(c.req.header("range"), file.size);
    if (range === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    const { offset, length } = range ?? { offset: 0, length: file.size };
    headers.set("Content-Length", String(length));
    if (range) headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
    const status = range ? 206 : 200;
    if (c.req.method === "HEAD") return new Response(null, { status, headers });
    const stored = await blobs.get(file.blob, range ? { offset, length } : undefined);
    if (!stored) throw new ShowbyError("not_found", "This file's bytes are missing from storage.");
    return new Response(stored.body, { status, headers });
  });

  app.get("/plugins/:id/:path{.+}", async (c) => {
    requireActor(c.req.raw, null);
    const file = core.pluginBlob(c.req.param("id"), c.req.param("path"));
    if (!file) throw new ShowbyError("not_found", "There is no such plugin file.");
    const etag = `"${file.blob}"`;
    const headers = new Headers({
      "Content-Type": file.mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-cache",
      ETag: etag,
    });
    if (c.req.header("if-none-match") === etag) return new Response(null, { status: 304, headers });
    headers.set("Content-Length", String(file.size));
    if (c.req.method === "HEAD") return new Response(null, { headers });
    const stored = await blobs.get(file.blob);
    if (!stored)
      throw new ShowbyError("not_found", "This plugin file's bytes are missing from storage.");
    return new Response(stored.body, { headers });
  });

  app.post("/api/:operation", async (c) => {
    const name = c.req.param("operation");
    if (!Object.hasOwn(OPERATIONS, name)) {
      throw new ShowbyError("not_found", `There is no operation called "${name}".`);
    }
    const operation = name as OperationName;
    const actor = requireActor(c.req.raw, null);
    const input = await readJson(c.req.raw);
    if (operation === "me") return Response.json(me(actor));
    return Response.json(await run(operation, actor, input, c.req.raw.signal));
  });

  async function run(name: OperationName, actor: Actor, input: unknown, signal: AbortSignal) {
    const call = core[name] as (actor: Actor, input: unknown) => unknown;
    let output = call(actor, input);
    noticeChanges();
    const wait = isRecord(input) && typeof input.wait === "number" ? input.wait : 0;
    if (!WAITING_OPERATIONS.has(name) || !(wait > 0)) return output;
    const deadline = Date.now() + Math.min(wait, MAX_WAIT_SECONDS) * 1000;
    while (isEmpty(output) && !signal.aborted && Date.now() < deadline) {
      await nextChange(deadline - Date.now(), signal);
      output = call(actor, input);
    }
    return output;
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

  return {
    fetch: async (request) => app.fetch(request),
    authenticate,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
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
  const text = await request.text();
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new ShowbyError("invalid", "The body is not JSON.");
  }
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

function isActiveContent(mime: string): boolean {
  return /html|xml|svg/i.test(mime);
}

function inlineDisposition(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `inline; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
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
