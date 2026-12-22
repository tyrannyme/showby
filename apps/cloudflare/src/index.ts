import { usablePersonToken } from "@showby/server";
import { cacheAsset } from "./assets.ts";
import { createBlobs } from "./blobs.ts";
import { edge, isPageFile } from "./edge.ts";
import type { ShowbyEnv } from "./queue.ts";

export { Queue } from "./queue.ts";

const QUEUE_NAME = "queue";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const origin = (each: Request) => env.QUEUE.getByName(QUEUE_NAME).fetch(each);
    // Without a person token everything is refused, the page too, and the object says how to set one.
    if (!usablePersonToken(env.SHOWBY_PERSON_TOKEN)) return origin(request);
    if (isPageFile(request)) {
      return cacheAsset(new URL(request.url).pathname, await env.ASSETS.fetch(request));
    }
    // The live socket is the object's own.
    if (request.headers.has("upgrade")) return origin(request);
    return edge(request, {
      cache: caches.default,
      origin,
      read: createBlobs(env.BLOBS).get,
      sha256: async (text) => {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      },
      waitUntil: (work) => ctx.waitUntil(work),
    });
  },
} satisfies ExportedHandler<ShowbyEnv>;
