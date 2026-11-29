// The page's one way to the data: the same client every program uses, plus the
// feed of events, woken by the /api/live socket. With `?mock` in the address
// the page runs on sample data instead (for demos and screenshots).
import { createClient, PATHS, type ShowbyClient, type ShowbyEvent } from "@showby/protocol";
import type { MockShowby } from "./mock.ts";

function wantsMock(): boolean {
  try {
    const param = new URLSearchParams(location.search).get("mock");
    if (param === "0") sessionStorage.removeItem("showby.mock");
    else if (param !== null) sessionStorage.setItem("showby.mock", "1");
    return sessionStorage.getItem("showby.mock") === "1";
  } catch {
    return new URLSearchParams(location.search).has("mock");
  }
}

export const mock: MockShowby | undefined = wantsMock()
  ? (await import("./mock.ts")).createMockClient()
  : undefined;

// Lets a demo or a test stage events, such as a replacement (R7).
if (mock) Object.assign(globalThis, { showbyMock: mock });

export const client: ShowbyClient = mock?.client ?? createClient({ baseUrl: "" });

const listeners = new Set<(event: ShowbyEvent) => void>();
let socket: WebSocket | undefined;
let lastSeq: number | undefined;
let fetching = false;
let pending = false;
let retry = 0;

/** Read every event after the last one seen and hand each to the listeners. */
async function catchUp(hint?: number) {
  if (lastSeq === undefined) {
    // Start from the event that woke us: earlier ones happened before we looked.
    if (hint === undefined) return;
    lastSeq = hint - 1;
  }
  if (fetching) {
    pending = true;
    return;
  }
  fetching = true;
  try {
    for (;;) {
      const { events, next } = await client.events({ after: lastSeq, limit: 500 });
      lastSeq = Math.max(lastSeq, next);
      for (const event of events) listeners.forEach((listener) => listener(event));
      if (events.length < 500) break;
    }
  } catch {
    // The next message or reconnect tries again.
  } finally {
    fetching = false;
    if (pending) {
      pending = false;
      void catchUp();
    }
  }
}

function connect() {
  if (socket || listeners.size === 0) return;
  const url = new URL(PATHS.live, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url);
  socket = ws;
  ws.addEventListener("open", () => {
    retry = 0;
    void catchUp();
  });
  ws.addEventListener("message", (message) => {
    let seq: number | undefined;
    try {
      const data = JSON.parse(String(message.data)) as { seq?: unknown };
      if (typeof data.seq === "number") seq = data.seq;
    } catch {
      // Not ours to read; still a sign that something changed.
    }
    void catchUp(seq);
  });
  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    socket = undefined;
    if (listeners.size === 0) return;
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 500 * 2 ** retry);
  });
}

/** Every new event from the feed. Returns unsubscribe. */
export function onEvent(listener: (event: ShowbyEvent) => void): () => void {
  if (mock) return mock.onEvent(listener);
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      socket?.close();
      socket = undefined;
    }
  };
}
