// The Worker: every request, the page's files included, goes to the one queue.
// The server inside it refuses everything while the person token is unusable
// (W6) and serves the page through the assets binding otherwise.
import type { ShowbyEnv } from "./queue.ts";

export { Queue } from "./queue.ts";

/** The name of the single Durable Object that holds the queue. */
const QUEUE_NAME = "queue";

export default {
  async fetch(request, env): Promise<Response> {
    return env.QUEUE.getByName(QUEUE_NAME).fetch(request);
  },
} satisfies ExportedHandler<ShowbyEnv>;
