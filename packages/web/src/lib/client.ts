// The page's one way to the data: the client every program uses, plus the feed
// of events, woken by the /api/live socket (live.ts), which also carries this
// page's "here" beats (presence.ts).
import {
  createClient,
  PATHS,
  type Scope,
  type ShowbyClient,
  type ShowbyEvent,
} from "@showby/protocol";
import { createAccessWatch } from "./access.ts";
import { early } from "./early.ts";
import {
  type LivePhase,
  type LiveSignal,
  type SocketChange,
  stepLive,
  stepSocket,
} from "./live.ts";
import {
  initialPresence,
  PRESENCE_LIMITS,
  type PresenceLimits,
  type PresenceSignal,
  type PresenceState,
  stepPresence,
} from "./presence.ts";

/** A test build shortens these with VITE_SHOWBY_BEAT_MS and VITE_SHOWBY_IDLE_MS. */
const presenceLimits: PresenceLimits = {
  beatMs: Number(import.meta.env.VITE_SHOWBY_BEAT_MS) || PRESENCE_LIMITS.beatMs,
  idleMs: Number(import.meta.env.VITE_SHOWBY_IDLE_MS) || PRESENCE_LIMITS.idleMs,
};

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
  const url = typeof input === "string" ? input : String(input);
  const sent = init?.method === "POST" && init.body === undefined ? await early(url) : undefined;
  const response = sent ?? (await globalThis.fetch(input, init));
  access.response(url, response.status);
  return response;
};

export const client: ShowbyClient = createClient({ baseUrl: "", fetch: watched as typeof fetch });

// A map's picture or clip is shown as a one-file ask, served from the map's own address.
const fileUrls = new WeakMap<object, (index: number) => string>();

/** Where an ask's file is served: its own address, or the one `servedFrom` gave it. */
export function fileUrl(ask: { id: number }, index: number): string {
  return fileUrls.get(ask)?.(index) ?? client.fileUrl(ask.id, index);
}

export function servedFrom<T extends object>(ask: T, url: (index: number) => string): T {
  fileUrls.set(ask, url);
  return ask;
}

/** What the live socket says: the newest event's number, and the events after `after` themselves when
 * they are few and this device may watch. */
interface News {
  seq: number;
  after?: number;
  events?: ShowbyEvent[];
}

const listeners = new Set<(event: ShowbyEvent) => void>();
let feed:
  | {
      catchUp: (hint?: number) => Promise<void>;
      take: (news: News) => boolean;
      refresh: () => void;
    }
  | undefined;
let socket: WebSocket | undefined;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let phase: LivePhase | undefined;
let presence: PresenceState | undefined;
let presenceTimer: ReturnType<typeof setTimeout> | undefined;
let presenceWake: number | null = null;
/** This device was signed out: no socket until it signs in again. */
let ended = false;
/** A socket was lost since the last open: the next open refetches (live.ts). */
let missed = false;

function socketChanged(change: SocketChange) {
  const step = stepSocket(missed, change);
  missed = step.missed;
  // A hidden page refetches only the badge's counts; the listeners decide (data.ts).
  if (step.refetch) feed?.refresh();
}

/** One cursor per sign-in. Devices without watch hear sequence numbers too. */
export function followFeed(scopes: readonly Scope[], refresh: () => void) {
  const watch = scopes.includes("watch");
  let lastSeq: number | undefined;
  let fetching = false;
  let pending: number | undefined;

  async function catchUp(hint?: number) {
    if (!watch) {
      if (hint !== undefined) refresh();
      return;
    }
    // An empty feed has no event to read. Subsequent hints can already be
    // covered by a page fetched for an earlier one.
    if (hint === 0 && lastSeq === undefined) lastSeq = 0;
    if (hint !== undefined && lastSeq !== undefined && hint <= lastSeq) return;
    if (lastSeq === undefined) {
      // Start from the event that woke us: earlier ones happened before we looked.
      if (hint === undefined) return;
      lastSeq = hint - 1;
    }
    if (fetching) {
      // An unnumbered wake always needs another check.
      pending = Math.max(pending ?? 0, hint ?? Infinity);
      return;
    }
    fetching = true;
    try {
      for (;;) {
        const { events, next } = await client.events({ after: lastSeq, limit: 500 });
        if (feed !== current) return;
        lastSeq = Math.max(lastSeq, next);
        for (const event of events) listeners.forEach((listener) => listener(event));
        if (events.length < 500) break;
      }
    } catch {
      // Keep the cursor for the next try, but update the page even if there is no next message.
      if (feed === current) refresh();
    } finally {
      fetching = false;
      if (pending !== undefined && feed === current) {
        const next = pending;
        pending = undefined;
        void catchUp(next);
      }
    }
  }
  /** Events that came with the wake, and follow on from the last one heard, need no request. */
  function take({ seq, after, events }: News): boolean {
    if (!watch || fetching || !events || after === undefined) return false;
    if (lastSeq === undefined || after > lastSeq) return false;
    const fresh = events.filter((event) => event.seq > lastSeq!);
    lastSeq = Math.max(lastSeq, seq);
    for (const event of fresh) listeners.forEach((listener) => listener(event));
    return true;
  }
  const current = { catchUp, take, refresh };
  feed = current;
  return () => {
    if (feed === current) feed = undefined;
  };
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
    // After a drop the feed has no place to resume from, so refetch what the page shows.
    socketChanged("opened");
    void feed?.catchUp();
    // The server knows nothing of this socket yet: say "here" if it is so.
    sense({ kind: "connected" });
  });
  ws.addEventListener("message", (message) => {
    let news: News | undefined;
    try {
      const data = JSON.parse(String(message.data)) as News;
      if (typeof data.seq === "number") news = data;
    } catch {
      // Not ours to read; still a sign that something changed.
    }
    if (news && feed?.take(news)) return;
    void feed?.catchUp(news?.seq);
  });
  ws.addEventListener("close", (event) => {
    if (socket !== ws) return;
    socket = undefined;
    socketChanged("lost");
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
  if (ws) socketChanged("lost");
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
    // The socket was closed when put away, so opening it again refetches.
    connect();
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

const back = () => signal("back");

function followVisibility() {
  if (phase !== undefined) return;
  // Open whether shown or hidden: a background tab keeps its badge true.
  phase = "open";
  followPresence();
  document.addEventListener("visibilitychange", back);
  // Back from the back-forward cache, or thawed.
  addEventListener("pageshow", back);
  document.addEventListener("resume", back);
  addEventListener("pagehide", () => signal("put-away"));
  document.addEventListener("freeze", () => signal("put-away"));
  // Back on the network: try at once rather than wait out the backoff.
  addEventListener("online", () => {
    if (socket || phase !== "open") return;
    retry = 0;
    connect();
  });
}

/** Every new event from the feed. Returns unsubscribe. */
export function onEvent(listener: (event: ShowbyEvent) => void): () => void {
  followVisibility();
  listeners.add(listener);
  connect();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) disconnect();
  };
}
