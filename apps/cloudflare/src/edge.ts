// A take's bytes from the data center nearest the person. Every request otherwise travels to the
// one Durable Object and reads R2 from there, which a phone's video pays on every ranged read.
// The object still decides who may read what: when it serves a picture, clip or sound it names
// the blob, and the Worker keeps a short grant for that credential and address and the bytes,
// which never change, in this data center's cache. A repeat read within the grant, ranged or
// not, is answered here. A signed-out device keeps reading what it was already reading for at
// most GRANT_SECONDS.
import { BLOB_HEADER, GUEST_COOKIE, SESSION_COOKIE } from "@showby/protocol";

/** How long one check by the object lets a credential read one address from the cache. */
export const GRANT_SECONDS = 60;
/** The Cache API keeps objects up to 512 MB. */
export const MAX_CACHED_BYTES = 512 * 1024 ** 2;

const FILE = /^\/api\/(files|answers|maps)\/\d+\/\d+(\/poster)?$/;
/** Only inert types go through here, whose headers do not depend on how they are asked for. */
const CACHED = /^(image|video|audio)\//;
/** The object's headers a cached reply repeats. Length and range come from the cache. */
const KEPT = [
  "content-type",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "cache-control",
  "accept-ranges",
  "vary",
];

export interface EdgeCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface EdgeDeps {
  cache: EdgeCache;
  /** The Durable Object. */
  origin: (request: Request) => Promise<Response>;
  /** The blob's bytes, straight from R2. */
  read: (sha256: string) => Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  sha256: (text: string) => Promise<string>;
  waitUntil: (work: Promise<unknown>) => void;
}

interface Grant {
  blob: string;
  headers: [string, string][];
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

/** Whether this request may be answered here at all. */
export function edgeServes(request: Request): boolean {
  if (request.method !== "GET") return false;
  if (!FILE.test(new URL(request.url).pathname)) return false;
  // Opened as a page, a file is a download; the object says so.
  return request.headers.get("sec-fetch-dest") !== "document";
}

export async function edgeFile(request: Request, deps: EdgeDeps): Promise<Response> {
  const url = new URL(request.url);
  const who = credential(request);
  if (!edgeServes(request) || !who) return passOn(await deps.origin(request));
  const grantKey = new Request(
    `${url.origin}/__edge/grant/${await deps.sha256(who)}${url.pathname}`,
  );
  const grant = await deps.cache.match(grantKey);
  if (grant) {
    const { blob, headers } = (await grant.json()) as Grant;
    const range = request.headers.get("range");
    const hit = await deps.cache.match(
      new Request(blobUrl(url, blob), range ? { headers: { range } } : undefined),
    );
    if (hit && (hit.status === 200 || hit.status === 206)) {
      const out = new Headers(headers);
      for (const name of ["content-length", "content-range"]) {
        const value = hit.headers.get(name);
        if (value) out.set(name, value);
      }
      out.set("server-timing", 'edge;desc="hit"');
      return new Response(hit.body, { status: hit.status, headers: out });
    }
  }
  const started = Date.now();
  const response = await deps.origin(request);
  const blob = response.headers.get(BLOB_HEADER);
  const type = response.headers.get("content-type") ?? "";
  const size = totalSize(response);
  if (
    blob &&
    (response.status === 200 || response.status === 206) &&
    CACHED.test(type) &&
    !response.headers.has("set-cookie") &&
    size !== null &&
    size <= MAX_CACHED_BYTES
  ) {
    const headers = KEPT.flatMap((name) => {
      const value = response.headers.get(name);
      return value === null ? [] : [[name, value] as [string, string]];
    });
    deps.waitUntil(keep(deps, url, grantKey, { blob, headers }, size).catch(() => {}));
  }
  const out = passOn(response);
  out.headers.set("server-timing", `edge;desc="miss";dur=${Date.now() - started}`);
  return out;
}

function blobUrl(url: URL, blob: string): string {
  return `${url.origin}/__edge/blob/${blob}`;
}

/** The whole file's size, from a full reply's length or a ranged reply's total. */
function totalSize(response: Response): number | null {
  const total = response.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
  const value = total ?? (response.status === 200 ? response.headers.get("content-length") : null);
  const size = value === null || value === undefined ? NaN : Number(value);
  return Number.isSafeInteger(size) ? size : null;
}

/** The bytes first, if this data center lacks them; then the grant, so a grant always finds them. */
async function keep(deps: EdgeDeps, url: URL, grantKey: Request, grant: Grant, size: number) {
  const key = new Request(blobUrl(url, grant.blob));
  if (!(await deps.cache.match(key))) {
    const stored = await deps.read(grant.blob);
    if (!stored || stored.size !== size) return;
    await deps.cache.put(
      key,
      new Response(stored.body, {
        headers: {
          "content-length": String(stored.size),
          "content-type": "application/octet-stream",
          "cache-control": "public, max-age=31536000, immutable",
        },
      }),
    );
  }
  await deps.cache.put(
    grantKey,
    new Response(JSON.stringify(grant), {
      headers: {
        "content-type": "application/json",
        "cache-control": `public, max-age=${GRANT_SECONDS}`,
      },
    }),
  );
}

/** The object's reply without the blob's name, with headers that may be changed. */
function passOn(response: Response): Response {
  const out = new Response(response.body, response);
  out.headers.delete(BLOB_HEADER);
  return out;
}
