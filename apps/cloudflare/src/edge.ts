// What the Worker answers itself, from the data center nearest the person. Everything else travels
// to the one Durable Object, which may be a continent away.
//
// The page's own files are the same for everyone, so they never go to the object. A take's bytes
// are private: the object alone decides who may read what. Each reply that lets a caller read files
// (one file, or the queue that lists them) names them (FILES_HEADER), and the Worker keeps that as
// a short grant for that credential and address. Within it the file is sent from here: from this
// data center's cache, or else straight from R2. The bytes never change, and an upload that came
// through this data center left them here. A signed-out device can go on reading what it was shown
// for at most GRANT_SECONDS.
import {
  type BlobRecord,
  FILES_HEADER,
  GUEST_COOKIE,
  SESSION_COOKIE,
  type TakeFile,
} from "@showby/protocol";
import { serveFile, type StoredFile } from "@showby/server";

/** How long one check by the object lets a credential read one address from here. */
export const GRANT_SECONDS = 60;
/** The Cache API keeps objects up to 512 MB. */
export const MAX_CACHED_BYTES = 512 * 1024 ** 2;
/** An upload up to this size is kept here at once: it is about to be looked at. */
export const MAX_UPLOAD_KEPT: TakeFile["size"] = 40 * 1024 ** 2;

const FILE = /^\/api\/(files|answers|maps)\/\d+\/\d+(\/poster)?$/;
const UPLOAD = /^\/api\/blobs\/[0-9a-f]{64}(\/join)?$/;

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

type Range = { offset: number; length?: number };

export interface EdgeDeps {
  cache: EdgeCache;
  /** The Durable Object. */
  origin: (request: Request) => Promise<Response>;
  /** The blob's bytes, straight from R2; `size` is the whole blob's. */
  read: (
    sha256: string,
    range?: Range,
  ) => Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  sha256: (text: string) => Promise<string>;
  waitUntil: (work: Promise<unknown>) => void;
}

/** Every credential the server reads on the request: a grant is for exactly that set, so a friend's
 * guest cookie beside a session never lends one the other's reads. A bearer token is read alone, as
 * the server does (`readBearer`, `requireReader`); any other Authorization the server ignores. */
function credential(request: Request): string | null {
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (bearer) return `bearer ${bearer}`;
  const found: string[] = [];
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    const name = at > 0 ? part.slice(0, at).trim() : "";
    // A friend's browser holds one guest cookie per link (`showby_guest_<link>`).
    if (name === SESSION_COOKIE || name === GUEST_COOKIE || name.startsWith(`${GUEST_COOKIE}_`)) {
      found.push(`${name} ${part.slice(at + 1).trim()}`);
    }
  }
  return found.length > 0 ? found.sort().join("\n") : null;
}

/** One of the page's own files: not the API, and not a plugin's file, which needs a sign-in. */
export function isPageFile(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const { pathname } = new URL(request.url);
  return !/^\/(api|plugins)(\/|$)/.test(pathname);
}

/** Whether a take's file may be sent from here at all. */
export function edgeServes(request: Request): boolean {
  return request.method === "GET" && FILE.test(new URL(request.url).pathname);
}

export async function edge(request: Request, deps: EdgeDeps): Promise<Response> {
  const url = new URL(request.url);
  const who = credential(request);
  const grantKey = async (path: string) =>
    new Request(`${url.origin}/__edge/grant/${await deps.sha256(who ?? "")}${path}`);
  const serves = edgeServes(request) && who !== null;
  if (serves) {
    const grant = await deps.cache.match(await grantKey(url.pathname));
    if (grant) {
      const sent = await sendFromHere(request, (await grant.json()) as StoredFile, url, deps);
      if (sent) return sent;
    }
  }
  const started = Date.now();
  const response = await deps.origin(request);
  const out = new Response(response.body, response);
  out.headers.delete(FILES_HEADER);
  const files = readFiles(response.headers.get(FILES_HEADER));
  // A reply that sets a cookie was for a credential that is no longer the one to come.
  if (who !== null && response.ok && !response.headers.has("set-cookie") && files.length > 0) {
    const grants = async () => {
      if (serves) await keep(deps, url, files[0]![1].blob, files[0]![1].size);
      await Promise.all(
        files.map(async ([path, file]) =>
          deps.cache.put(
            await grantKey(path),
            new Response(JSON.stringify(file), {
              headers: {
                "content-type": "application/json",
                "cache-control": `public, max-age=${GRANT_SECONDS}`,
              },
            }),
          ),
        ),
      );
    };
    deps.waitUntil(grants().catch(() => {}));
  }
  if (serves) out.headers.set("server-timing", `edge;desc="miss";dur=${Date.now() - started}`);
  if (!response.ok || !isUpload(request, url)) return out;
  // Small, and read here too: the record names the file just stored.
  const record = await out.text();
  deps.waitUntil(keepUpload(deps, url, record).catch(() => {}));
  return new Response(record, out);
}

async function sendFromHere(
  request: Request,
  file: StoredFile,
  url: URL,
  deps: EdgeDeps,
): Promise<Response | null> {
  let from = "hit";
  const get = async (sha256: string, range?: Range) => {
    const headers = range
      ? {
          range: `bytes=${range.offset}-${range.offset + (range.length ?? file.size - range.offset) - 1}`,
        }
      : undefined;
    const kept = await deps.cache.match(new Request(blobUrl(url, sha256), { headers }));
    if (kept?.body && kept.status === (range ? 206 : 200)) {
      return { body: kept.body, size: file.size };
    }
    from = "near";
    deps.waitUntil(keep(deps, url, sha256, file.size).catch(() => {}));
    return deps.read(sha256, range);
  };
  // Anything that goes wrong here is the object's to answer.
  const response = await serveFile(request, file, { get }).catch(() => null);
  response?.headers.set("server-timing", `edge;desc="${from}"`);
  return response;
}

function readFiles(header: string | null): [path: string, file: StoredFile][] {
  if (!header) return [];
  try {
    return JSON.parse(decodeURIComponent(header));
  } catch {
    return [];
  }
}

const blobUrl = (url: URL, blob: string) => `${url.origin}/__edge/blob/${blob}`;

/** The whole file, if this data center lacks it. */
async function keep(deps: EdgeDeps, url: URL, sha256: string, size: number) {
  if (size > MAX_CACHED_BYTES) return;
  const key = new Request(blobUrl(url, sha256));
  const kept = await deps.cache.match(key);
  if (kept) return void (await kept.body?.cancel());
  const stored = await deps.read(sha256);
  if (!stored || stored.size !== size) return;
  await deps.cache.put(
    key,
    new Response(stored.body, {
      headers: {
        "content-length": String(size),
        "content-type": "application/octet-stream",
        "cache-control": "public, max-age=31536000, immutable",
      },
    }),
  );
}

/** A whole file stored under its SHA-256, checked by the object; a part of one is not a file. */
const isUpload = (request: Request, url: URL) =>
  UPLOAD.test(url.pathname) &&
  !url.searchParams.has("part") &&
  request.method === (url.pathname.endsWith("/join") ? "POST" : "PUT");

async function keepUpload(deps: EdgeDeps, url: URL, record: string) {
  const { sha256, size } = JSON.parse(record) as BlobRecord;
  if (size <= MAX_UPLOAD_KEPT) await keep(deps, url, sha256, size);
}
