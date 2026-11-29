// The empty queue's backdrop over HTTP (T3). Setting one sniffs the uploaded
// bytes here, because the core never sees bytes; serving one uses the same
// protections as every other uploaded file.
import { backdropType, type Blobs, type Core } from "@showby/core";
import { BACKDROP_LIMITS, BACKDROP_MAX_BYTES, ShowbyError } from "@showby/protocol";
import type { Hono } from "hono";
import { type IconDeps, servePicture } from "./icons.ts";

const SHA256 = /^[0-9a-f]{64}$/;

export interface BackdropDeps extends Pick<IconDeps, "isDocumentRequest" | "disposition"> {
  core: Core;
  blobs: Blobs;
  /** A caller who may see the page: answer, review or watch. */
  requireReader(request: Request): void;
}

export function mountBackdrops(app: Hono, deps: BackdropDeps) {
  const { core, blobs } = deps;

  app.get("/api/backdrop/:scheme", async (c) => {
    deps.requireReader(c.req.raw);
    const picture = core.backdropBlob(c.req.param("scheme"));
    if (!picture) throw new ShowbyError("not_found", "There is no backdrop for this scheme.");
    return servePicture(c.req.raw, deps, blobs, picture, "backdrop", c.req.query("v"));
  });

  return {
    /**
     * Before the core sets a backdrop: sniff the blob's bytes, refuse anything
     * that is not a PNG, JPEG, WebP, AVIF or GIF whatever it was declared as,
     * and make the record's type the sniffed one, which is all the core
     * trusts. A missing or oversized blob is left for the core to refuse.
     */
    async sniff(input: unknown) {
      const sha256 =
        typeof input === "object" && input !== null && "blob" in input ? input.blob : undefined;
      if (typeof sha256 !== "string" || !SHA256.test(sha256)) return;
      const record = core.getBlob(sha256);
      if (!record || record.size > BACKDROP_MAX_BYTES) return;
      const stored = await blobs.get(sha256);
      if (!stored) return;
      // The first bytes say what it is; the rest need not be read.
      const reader = stored.body.getReader();
      let head = new Uint8Array();
      while (head.length < 64) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const joined = new Uint8Array(head.length + value.length);
        joined.set(head);
        joined.set(value, head.length);
        head = joined;
      }
      await reader.cancel().catch(() => {});
      const type = backdropType(head);
      if (!type) {
        throw new ShowbyError(
          "invalid",
          `That file is not a picture Showby takes as a backdrop. ${BACKDROP_LIMITS}`,
          { hint: "Export it as a PNG, JPEG or WebP and try again. SVG is not taken here." },
        );
      }
      if (record.mime !== type) core.registerBlob({ ...record, mime: type });
    },
  };
}
