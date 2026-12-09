import { afterEach, expect, test } from "bun:test";
import { follow } from "./notify.ts";

const servers: { stop(force?: boolean): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

test("notify follows the feed with a watch token, posts when an ask enters the queue, and stops in plain words when the token is refused", async () => {
  {
    // notify follows the feed with a watch token and posts when an ask enters the queue
    const feed = [
      { seq: 1, at: "", type: "ask.created", askId: 1, project: "default", lane: "old" },
      { seq: 2, at: "", type: "ask.created", askId: 2, project: "site", lane: "main" },
      { seq: 3, at: "", type: "ask.created", askId: 3, project: "held", lane: "one" },
      { seq: 4, at: "", type: "ask.answered", askId: 2, project: "site", lane: "main" },
      { seq: 5, at: "", type: "ask.released", askId: 3, project: "held", lane: "one" },
    ];
    const asks: Record<number, object> = {
      2: {
        id: 2,
        project: "site",
        lane: "main",
        question: "Does the header fit?",
        state: "open",
        price: 5,
      },
      3: {
        id: 3,
        project: "held",
        lane: "one",
        question: "Is the logo right?",
        state: "open",
        price: 12.4,
      },
    };
    // Ask 3 is held when its creation is looked up, and open by its release.
    let lookups3 = 0;
    const tokens: (string | null)[] = [];
    const posted: { text: string }[] = [];
    const stop = new AbortController();

    const showby = Bun.serve({
      port: 0,
      async fetch(request) {
        tokens.push(request.headers.get("authorization"));
        const path = new URL(request.url).pathname;
        const input = (await request.json()) as { after?: number; wait?: number; id?: number };
        if (path === "/api/events") {
          // At start the program pages to the end without waiting: hand it event 1 only.
          if (input.after === undefined) return Response.json({ events: [feed[0]], next: 1 });
          const events = feed.filter((e) => e.seq > (input.after ?? 0));
          if (events.length === 0) {
            stop.abort();
            return Response.json({ events: [], next: input.after });
          }
          return Response.json({ events, next: events.at(-1)!.seq });
        }
        if (path === "/api/getAsk") {
          const ask = asks[input.id!] as { state: string };
          const state = input.id === 3 && lookups3++ === 0 ? "held" : ask.state;
          return Response.json({ ask: { ...ask, state }, verdicts: [], history: [], takes: [] });
        }
        return Response.json(
          { error: { code: "not_found", message: "No such operation." } },
          { status: 404 },
        );
      },
    });
    const hook = Bun.serve({
      port: 0,
      async fetch(request) {
        posted.push((await request.json()) as { text: string });
        return new Response("ok");
      },
    });
    servers.push(showby, hook);

    await follow({
      showby: `http://127.0.0.1:${showby.port}/`,
      token: "sby_watch",
      webhook: `http://127.0.0.1:${hook.port}/hook`,
      wait: 0,
      signal: stop.signal,
      log: () => {},
    });

    expect(tokens.every((t) => t === "Bearer sby_watch")).toBe(true);
    expect(posted.map((p) => p.text)).toEqual([
      'Showby #2 · site/main asks: "Does the header fit?" (5 s)',
      'Showby #3 · held/one was released into the queue: "Is the logo right?" (12 s)',
    ]);
  }
  {
    // notify stops with a plain message when the token is refused
    const showby = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({ error: { code: "unauthorized", message: "No token." } }, { status: 401 }),
    });
    servers.push(showby);
    await expect(
      follow({
        showby: `http://127.0.0.1:${showby.port}`,
        webhook: "http://127.0.0.1:1",
        after: 0,
        log: () => {},
      }),
    ).rejects.toThrow(/watch/);
  }
});
