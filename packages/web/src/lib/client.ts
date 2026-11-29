// The page's one way to the data: the same client every program uses, plus the
// feed of events, woken by the /api/live socket, which is held while the page
// is open, shown or hidden (live.ts), and which carries this page's "here" beats while
// the person is actually at it (presence.ts). With `?mock` in the address
// the page runs on sample data instead (for demos and screenshots):
// `?mock` on the person's own machine, `?mock=remote` signed in on a remote
// Showby, `?mock=signed-out` at the sign-in screen, `?mock=empty` with
// nothing in front, to show the empty queue and its backdrop (T3).
import { createClient, PATHS, type ShowbyClient, type ShowbyEvent } from "@showby/protocol";
import { createAccessWatch } from "./access.ts";
import { type LivePhase, type LiveSignal, stepLive } from "./live.ts";
import type { MockMode, MockShowby } from "./mock.ts";
import {
  initialPresence,
  PRESENCE_LIMITS,
  type PresenceLimits,
  type PresenceSignal,
  type PresenceState,
  stepPresence,
} from "./presence.ts";

/** The beat and idle limit; a test build shortens them with VITE_SHOWBY_BEAT_MS and VITE_SHOWBY_IDLE_MS. */
const presenceLimits: PresenceLimits = {
  beatMs: Number(import.meta.env.VITE_SHOWBY_BEAT_MS) || PRESENCE_LIMITS.beatMs,
  idleMs: Number(import.meta.env.VITE_SHOWBY_IDLE_MS) || PRESENCE_LIMITS.idleMs,
};

const MOCK_MODES: readonly MockMode[] = ["open", "remote", "signed-out", "empty"];

function mockMode(value: string | null): MockMode | null {
  if (value === null) return null;
  return MOCK_MODES.find((mode) => mode === value) ?? "open";
}

function wantsMock(): MockMode | null {
  const param = new URLSearchParams(location.search).get("mock");
  try {
    if (param === "0") sessionStorage.removeItem("showby.mock");
    else if (param !== null) sessionStorage.setItem("showby.mock", mockMode(param)!);
    return mockMode(sessionStorage.getItem("showby.mock"));
  } catch {
    return mockMode(param);
  }
}

const mode = wantsMock();
export const mock: MockShowby | undefined = mode
  ? (await import("./mock.ts")).createMockClient(Date.now(), mode)
  : undefined;

// Lets a demo or a test stage events, such as a replacement (R7).
if (mock) Object.assign(globalThis, { showbyMock: mock });

const signedOutListeners = new Set<() => void>();
let signedOut = false;

/** Watches every answer and the live socket for this device being signed out elsewhere. */
export const access = createAccessWatch(() => {
  signedOut = true;
  endLive();
  for (const listener of signedOutListeners) listener();
});

/** True once this device was signed out from elsewhere, until it signs in again. */
export function wasSignedOut(): boolean {
  return signedOut;
}

export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

/** Signed in again: the live socket may open, and the signed-out line goes. */
export function signedInAgain() {
  access.signedIn();
  ended = false;
  if (signedOut) {
    signedOut = false;
    for (const listener of signedOutListeners) listener();
  }
  connect();
}

/** fetch, with every answer shown to the access watch. */
const watched = async (input: RequestInfo | URL, init?: RequestInit) => {
  const response = await globalThis.fetch(input, init);
  access.response(typeof input === "string" ? input : String(input), response.status);
  return response;
};

export const client: ShowbyClient =
  mock?.client ??
  createClient({
    baseUrl: "",
    fetch: watched as typeof fetch,
  });

const listeners = new Set<(event: ShowbyEvent) => void>();
const returns = new Set<() => void>();
let socket: WebSocket | undefined;
let lastSeq: number | undefined;
let fetching = false;
let pending = false;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let phase: LivePhase | undefined;
let presence: PresenceState | undefined;
let presenceTimer: ReturnType<typeof setTimeout> | undefined;
let presenceWake: number | null = null;
/** This device was signed out: no socket until it signs in again. */
let ended = false;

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
  // A page that is put away holds no socket: the browser is about to stop it.
  if (socket || listeners.size === 0 || phase === "closed" || ended) return;
  const url = new URL(PATHS.live, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url);
  socket = ws;
  ws.addEventListener("open", () => {
    retry = 0;
    void catchUp();
    // The server knows nothing of this socket yet: say "here" if it is so.
    sense({ kind: "connected" });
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
  ws.addEventListener("close", (event) => {
    if (socket !== ws) return;
    socket = undefined;
    // The server ended this device's access: never reconnect on its own.
    if (access.socketClosed(event.code)) ended = true;
    if (listeners.size === 0 || phase === "closed" || ended) return;
    retry = Math.min(retry + 1, 6);
    retryTimer = setTimeout(connect, 500 * 2 ** retry);
  });
}

/** Signed out: close the socket and open no other until signing in again. */
function endLive() {
  ended = true;
  disconnect();
}

function disconnect() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  const ws = socket;
  socket = undefined;
  ws?.close();
}

/** Follow the page being frozen or left, and coming back (live.ts decides). */
function signal(next: LiveSignal) {
  if (phase === undefined) return;
  const step = stepLive(phase, next);
  phase = step.phase;
  if (step.disconnect) disconnect();
  // Back while the socket was lost (a background tab's retries are throttled): try now.
  if (next === "back" && phase === "open" && !socket && !step.reconnect) {
    retry = 0;
    connect();
  }
  if (step.reconnect) {
    retry = 0;
    // Opening catches up on the feed; the listeners refetch everything else.
    connect();
    for (const listener of returns) listener();
  }
}

/** Follow whether the person is at the page, and tell the server (presence.ts decides). */
function sense(change: PresenceSignal) {
  if (presence === undefined) return;
  const step = stepPresence(presence, change, Date.now(), presenceLimits);
  presence = step.state;
  if (step.send && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(step.send));
  if (step.wakeAt === presenceWake) return;
  clearTimeout(presenceTimer);
  presenceWake = step.wakeAt;
  if (step.wakeAt === null) return;
  presenceTimer = setTimeout(
    () => {
      presenceWake = null;
      sense({ kind: "timer" });
    },
    Math.max(0, step.wakeAt - Date.now()),
  );
}

const used = () => sense({ kind: "input" });

function followPresence() {
  presence = initialPresence(document.visibilityState === "visible", document.hasFocus());
  addEventListener("focus", () => sense({ kind: "focus", value: true }));
  addEventListener("blur", () => sense({ kind: "focus", value: false }));
  document.addEventListener("visibilitychange", () =>
    sense({ kind: "visible", value: document.visibilityState === "visible" }),
  );
  const options = { capture: true, passive: true };
  for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"]) {
    document.addEventListener(type, used, options);
  }
}

function followVisibility() {
  if (phase !== undefined) return;
  // Open whether shown or hidden: a background tab keeps its badge true.
  phase = "open";
  followPresence();
  const back = () => signal("back");
  document.addEventListener("visibilitychange", back);
  // Back from the back-forward cache, or thawed.
  addEventListener("pageshow", back);
  document.addEventListener("resume", back);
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
