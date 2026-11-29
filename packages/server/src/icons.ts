// Project icons over HTTP (J9). Setting one sniffs the uploaded bytes here,
// because the core never sees bytes; serving one uses the same protections as
// a take's file, so an SVG icon can never run script or be a page at
// Showby's address.
import { type Blobs, type Core, ICON_LIMITS, iconType } from "@showby/core";
import { type Actor, ICON_MAX_BYTES, ShowbyError } from "@showby/protocol";
import type { Hono } from "hono";

const SHA256 = /^[0-9a-f]{64}$/;
const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/gif": "gif",
};

export interface IconDeps {
  core: Core;
  blobs: Blobs;
  /** Any signed-in caller; the core decides who may read which project's icon. */
  requireActor(request: Request): Actor;
  isDocumentRequest(request: Request): boolean;
  disposition(kind: "inline" | "attachment", name: string): string;
}

export function mountIcons(app: Hono, deps: IconDeps) {
  const { core, blobs } = deps;

  app.get("/api/projects/:project/icon", async (c) => {
    const actor = deps.requireActor(c.req.raw);
    const icon = core.projectIconBlob(actor, c.req.param("project"));
    if (!icon) throw new ShowbyError("not_found", "This project has no icon.");
    return servePicture(c.req.raw, deps, blobs, icon, "icon", c.req.query("v"));
  });

  return {
    /**
     * Before the core sets an icon: sniff the blob's bytes, refuse anything
     * that is not a PNG, JPEG, WebP or SVG whatever it was declared as, and
     * make the record's type the sniffed one, which is all the core trusts.
     * A missing or oversized blob is left for the core to refuse.
     */
    async sniff(input: unknown) {
      const sha256 =
        typeof input === "object" && input !== null && "blob" in input ? input.blob : undefined;
      if (typeof sha256 !== "string" || !SHA256.test(sha256)) return;
      const record = core.getBlob(sha256);
      if (!record || record.size > ICON_MAX_BYTES) return;
      const stored = await blobs.get(sha256);
      if (!stored) return;
      const type = iconType(new Uint8Array(await new Response(stored.body).arrayBuffer()));
      if (!type) {
        throw new ShowbyError(
          "invalid",
          `That file is not a picture Showby takes as an icon. ${ICON_LIMITS}`,
          {
            hint: "Use the project's own icon, logo or favicon if it fits, or draw a simple square SVG.",
          },
        );
      }
      if (record.mime !== type) core.registerBlob({ ...record, mime: type });
    },
  };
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
  deps: Pick<IconDeps, "isDocumentRequest" | "disposition">,
  blobs: Blobs,
  picture: { blob: string; mime: string; size: number; version: number },
  name: string,
  version: string | undefined,
): Promise<Response> {
  const etag = `"${picture.blob}"`;
  const current = version === String(picture.version);
  const headers = new Headers({
    "Content-Type": picture.mime,
    "Content-Disposition": deps.disposition(
      deps.isDocumentRequest(request) ? "attachment" : "inline",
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
