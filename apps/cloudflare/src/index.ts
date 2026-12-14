import { edgeFile, edgeServes } from "./edge.ts";
import type { ShowbyEnv } from "./queue.ts";

export { Queue } from "./queue.ts";

const QUEUE_NAME = "queue";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const origin = (each: Request) => env.QUEUE.getByName(QUEUE_NAME).fetch(each);
    if (!edgeServes(request)) return origin(request);
    // Anything the edge cannot do is the object's to answer, as before it existed.
    return edgeFile(request, {
      cache: caches.default,
      origin,
      read: async (sha256) => {
        const object = await env.BLOBS.get(`blobs/${sha256}`);
        return object ? { body: object.body, size: object.size } : null;
      },
      sha256: async (text) => {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      },
      waitUntil: (work) => ctx.waitUntil(work),
    }).catch(() => origin(request));
  },
} satisfies ExportedHandler<ShowbyEnv>;
