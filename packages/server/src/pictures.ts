// Project icons and the empty queue's backdrops. Setting one sniffs the
// uploaded bytes here, because the core never sees bytes; serving one uses
// the same protections as a take's file, so an SVG icon can never run script
// or be a page at Showby's address.
import { backdropType, type Blobs, type Core, ICON_LIMITS, iconType } from "@showby/core";
import { BACKDROP_LIMITS, BACKDROP_MAX_BYTES, ICON_MAX_BYTES, ShowbyError } from "@showby/protocol";

const SHA256 = /^[0-9a-f]{64}$/;
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/gif": "gif",
};

const KINDS = {
  // An icon may be an SVG, so all of it is read.
  icon: {
    max: ICON_MAX_BYTES,
    head: Infinity,
    type: iconType,
    limits: ICON_LIMITS,
    hint: "Use the project's own icon, logo or favicon if it fits, or draw a simple square SVG.",
  },
  // A backdrop's first bytes (an AVIF's whole ftyp box) say what it is; the rest need not be read.
  backdrop: {
    max: BACKDROP_MAX_BYTES,
    head: 64 * 1024,
    type: backdropType,
    limits: BACKDROP_LIMITS,
    hint: "Export it as a PNG, JPEG or WebP and try again. SVG is not taken here.",
  },
};

/**
 * Before the core sets an icon or a backdrop: sniff the blob's bytes, refuse
 * anything that is not a picture of that kind whatever it was declared as,
 * and make the record's type the sniffed one, which is all the core trusts.
 * A missing or oversized blob is left for the core to refuse.
 */
export async function sniffPicture(
  core: Core,
  blobs: Blobs,
  input: unknown,
  kind: keyof typeof KINDS,
) {
  const rules = KINDS[kind];
  const sha256 =
    typeof input === "object" && input !== null && "blob" in input ? input.blob : undefined;
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) return;
  const record = core.getBlob(sha256);
  if (!record || record.size > rules.max) return;
  const head = rules.head < record.size ? { offset: 0, length: rules.head } : undefined;
  const stored = await blobs.get(sha256, head);
  if (!stored) return;
  const type = rules.type(new Uint8Array(await new Response(stored.body).arrayBuffer()));
  if (!type) {
    throw new ShowbyError(
      "invalid",
      `That file is not a picture Showby takes as ${kind === "icon" ? "an icon" : "a backdrop"}. ${rules.limits}`,
      { hint: rules.hint },
    );
  }
  if (record.mime !== type) core.registerBlob({ ...record, mime: type });
}

/**
 * An uploaded picture, served only as a picture: its sniffed type, never
 * sniffed again by the browser, sandboxed, and a download when opened as a
 * page. The address names its version, so the current one may be kept for
 * good; an old address still answers, with the current picture, but is checked
 * again.
 */
export async function servePicture(
  request: Request,
  blobs: Blobs,
  picture: { blob: string; mime: string; size: number; version: number } | null,
  name: keyof typeof KINDS,
  version: string | undefined,
): Promise<Response> {
  if (!picture) {
    throw new ShowbyError(
      "not_found",
      name === "icon" ? "This project has no icon." : "There is no backdrop for this scheme.",
    );
  }
  const etag = `"${picture.blob}"`;
  const current = version === String(picture.version);
  const headers = new Headers({
    "Content-Type": picture.mime,
    "Content-Disposition": disposition(
      isDocumentRequest(request) ? "attachment" : "inline",
      `${name}.${EXTENSIONS[picture.mime] ?? "bin"}`,
    ),
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": current ? "private, max-age=31536000, immutable" : "private, no-cache",
    Vary: "Sec-Fetch-Dest, Accept",
    ETag: etag,
  });
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Length", String(picture.size));
  if (request.method === "HEAD") return new Response(null, { headers });
  const stored = await blobs.get(picture.blob);
  if (!stored) throw new ShowbyError("not_found", `This ${name}'s bytes are missing from storage.`);
  return new Response(stored.body, { headers });
}

/**
 * A browser opening the address as a page, rather than a page embedding or
 * fetching it. Without Fetch Metadata, a request that asks for HTML.
 */
export function isDocumentRequest(request: Request): boolean {
  const dest = request.headers.get("sec-fetch-dest");
  if (dest !== null) return dest.toLowerCase() === "document";
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/html");
}

export function disposition(kind: "inline" | "attachment", name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${kind}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
