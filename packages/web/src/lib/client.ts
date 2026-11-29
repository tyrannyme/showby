// The page's one way to the data: the same client every program uses, plus the
// feed of events, woken by the /api/live socket, which is held only while the
// page is shown (live.ts). With `?mock` in the address
// the page runs on sample data instead (for demos and screenshots).
import { createClient, PATHS, type ShowbyClient, type ShowbyEvent } from "@showby/protocol";
import {
  HIDDEN_GRACE_MS,
  initialPhase,
  type LivePhase,
  type LiveSignal,
  stepLive,
} from "./live.ts";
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
const returns = new Set<() => void>();
let socket: WebSocket | undefined;
let lastSeq: number | undefined;
let fetching = false;
let pending = false;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let graceTimer: ReturnType<typeof setTimeout> | undefined;
let phase: LivePhase | undefined;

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
  clearTimeout(retryTimer);
  retryTimer = undefined;
  // A page that is put away holds no socket, so the person counts as away (N2).
  if (socket || listeners.size === 0 || phase === "closed") return;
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
    if (listeners.size === 0 || phase === "closed") return;
    retry = Math.min(retry + 1, 6);
    retryTimer = setTimeout(connect, 500 * 2 ** retry);
  });
}

function disconnect() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  const ws = socket;
  socket = undefined;
  ws?.close();
}

/** Follow the page being shown, hidden, frozen or left (live.ts decides). */
function signal(next: LiveSignal) {
  if (phase === undefined) return;
  const step = stepLive(phase, next);
  phase = step.phase;
  if (step.cancelGrace) {
    clearTimeout(graceTimer);
    graceTimer = undefined;
  }
  if (step.startGrace) graceTimer = setTimeout(() => signal("grace-over"), HIDDEN_GRACE_MS);
  if (step.disconnect) disconnect();
  if (step.reconnect) {
    retry = 0;
    // Opening catches up on the feed; the listeners refetch everything else.
    connect();
    for (const listener of returns) listener();
  }
}

function shown() {
  signal(document.visibilityState === "hidden" ? "hidden" : "visible");
}

function followVisibility() {
  if (phase !== undefined) return;
  phase = initialPhase(document.visibilityState);
  document.addEventListener("visibilitychange", shown);
  // Back from the back-forward cache, or thawed: as shown or hidden as it now is.
  addEventListener("pageshow", shown);
  document.addEventListener("resume", shown);
  addEventListener("pagehide", () => signal("put-away"));
  document.addEventListener("freeze", () => signal("put-away"));
}

/** Every new event from the feed. Returns unsubscribe. */
export function onEvent(listener: (event: ShowbyEvent) => void): () => void {
  if (mock) return mock.onEvent(listener);
  followVisibility();
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) disconnect();
  };
}

/** Called when the page comes back after its socket was closed: events were missed. */
export function onReturn(listener: () => void): () => void {
  returns.add(listener);
  return () => returns.delete(listener);
}
