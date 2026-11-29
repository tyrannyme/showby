// An outside program (X4): follows Showby's feed and posts a short message to
// a webhook whenever an ask enters the queue. Web-standard APIs only, so it
// runs on Bun as it is and ports to any runtime with fetch.
//
//   SHOWBY_URL=http://127.0.0.1:4747 SHOWBY_TOKEN=sby_... \
//   NOTIFY_WEBHOOK=https://hooks.example.com/... bun plugins/examples/notify/notify.ts

export interface NotifyOptions {
  /** Where Showby is, such as "http://127.0.0.1:4747". */
  showby: string;
  /** A token with the "watch" scope. Not needed on the person's own machine. */
  token?: string;
  /** Receives a JSON POST: { "text": "...", "content": "..." }. */
  webhook: string;
  /** Start after this event. Without it, only events from now on count. */
  after?: number;
  /** Seconds each request waits for the next event, up to 55. */
  wait?: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

interface FeedEvent {
  seq: number;
  type: string;
  askId?: number;
  project?: string;
  lane?: string;
}

interface AskSummary {
  id: number;
  project: string;
  lane: string;
  question: string;
  state: string;
  price: number;
}

/** The message for an ask that has just entered the queue. */
export function message(ask: AskSummary, released: boolean): string {
  const how = released ? "was released into the queue" : "asks";
  return `Showby #${ask.id} · ${ask.project}/${ask.lane} ${how}: "${ask.question}" (${Math.round(ask.price)} s)`;
}

export async function follow(options: NotifyOptions): Promise<void> {
  const send = options.fetch ?? fetch;
  const log = options.log ?? ((line) => console.log(line));
  const base = options.showby.replace(/\/+$/, "");
  const wait = options.wait ?? 50;

  async function call<T>(operation: string, input: unknown): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const response = await send(`${base}/api/${operation}`, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
      signal: options.signal,
    });
    const body = (await response.json().catch(() => undefined)) as
      | { error?: { code: string; message: string } }
      | undefined;
    if (!response.ok) {
      const error = new Error(body?.error?.message ?? `Showby answered ${response.status}.`);
      (error as Error & { status?: number }).status = response.status;
      throw error;
    }
    return body as T;
  }

  const events = (after: number | undefined, seconds: number, limit = 500) =>
    call<{ events: FeedEvent[]; next: number }>("events", { after, wait: seconds, limit });

  // Skip the history: page to the end of the feed without waiting.
  let after = options.after;
  if (after === undefined) {
    for (;;) {
      const page = await events(after, 0);
      after = page.next;
      if (page.events.length < 500) break;
    }
  }
  log(`Following Showby at ${base} from event ${after}.`);

  while (!options.signal?.aborted) {
    let page: { events: FeedEvent[]; next: number };
    try {
      page = await events(after, wait);
    } catch (error) {
      if (options.signal?.aborted) return;
      const status = (error as { status?: number }).status;
      if (status === 401 || status === 403) {
        throw new Error(
          `Showby refused the token: ${(error as Error).message} Use a token with the "watch" scope.`,
          { cause: error },
        );
      }
      log(`Could not read the feed (${(error as Error).message}). Trying again in 5 s.`);
      await sleep(5000, options.signal);
      continue;
    }
    for (const event of page.events) {
      if (event.askId === undefined) continue;
      if (event.type !== "ask.created" && event.type !== "ask.released") continue;
      try {
        // A held ask is created but not queued; ask for its state to tell.
        const { ask } = await call<{ ask: AskSummary }>("getAsk", { id: event.askId });
        if (ask.state !== "open") continue;
        const text = message(ask, event.type === "ask.released");
        const posted = await send(options.webhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // "text" suits Slack and most chat hooks; "content" suits Discord.
          body: JSON.stringify({ text, content: text }),
          signal: options.signal,
        });
        log(posted.ok ? text : `The webhook answered ${posted.status} for #${ask.id}.`);
      } catch (error) {
        if (options.signal?.aborted) return;
        log(`Could not notify about #${event.askId}: ${(error as Error).message}`);
      }
    }
    after = page.next;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

if (import.meta.main) {
  const env = process.env;
  const webhook = env.NOTIFY_WEBHOOK;
  if (!webhook) {
    console.error("Set NOTIFY_WEBHOOK to the URL that should receive a message for each new ask.");
    process.exit(1);
  }
  follow({
    showby: env.SHOWBY_URL ?? "http://127.0.0.1:4747",
    token: env.SHOWBY_TOKEN,
    webhook,
    after: env.NOTIFY_AFTER ? Number(env.NOTIFY_AFTER) : undefined,
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
