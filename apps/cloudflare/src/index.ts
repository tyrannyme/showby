import type { ShowbyEnv } from "./queue.ts";

export { Queue } from "./queue.ts";

const QUEUE_NAME = "queue";

export default {
  async fetch(request, env): Promise<Response> {
    return env.QUEUE.getByName(QUEUE_NAME).fetch(request);
  },
} satisfies ExportedHandler<ShowbyEnv>;
