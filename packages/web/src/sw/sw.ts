// The service worker, built to /sw.js by vite.config.ts: the app shell for
// offline use, push notifications and the app badge. It never answers /api or
// /plugins: the queue must be live, and takes can be private and large.
// A new build's worker takes over at once; index.html comes from the network
// first and every other kept file is hashed, so an open page keeps its files
// until the person reloads (lib/pwa.ts).
/// <reference lib="webworker" />
import {
  base64UrlToBytes,
  deviceLabel,
  neverCached,
  notificationFor,
  subscriptionInput,
} from "../lib/device.ts";
import { hashedAsset } from "../lib/shell.ts";
import { verifiedIndex } from "./verify.ts";

declare const self: ServiceWorkerGlobalScope;
/** The app shell, written in by the build. */
declare const SHOWBY_PRECACHE: string[];
declare const SHOWBY_INDEX_SHA256: string;
/** Changes whenever the app shell does. */
declare const SHOWBY_BUILD: string;

const PREFIX = "showby-shell-";
const CACHE = `${PREFIX}${SHOWBY_BUILD}`;
const SHELL = new Set(SHOWBY_PRECACHE);
/** How long a navigation waits for the network before opening the kept page. */
const NAVIGATION_TIMEOUT_MS = 1000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      // Check before touching any cache, including one still in use.
      const index = await verifiedIndex(
        await fetch("/index.html", { cache: "reload" }),
        SHOWBY_INDEX_SHA256,
      );
      const cache = await caches.open(CACHE);
      const earlier = (await caches.keys()).filter(
        (name) => name.startsWith(PREFIX) && name !== CACHE,
      );
      try {
        await Promise.all(
          SHOWBY_PRECACHE.map(async (path) => {
            if (path === "/index.html") return cache.put(path, index);
            const hashed = hashedAsset(path);
            if (hashed && (await copied(path, cache, earlier))) return;
            // The page has usually fetched the entry script and styles already.
            // Only unversioned names need to bypass the HTTP cache.
            await cache.add(new Request(path, { cache: hashed ? "default" : "reload" }));
          }),
        );
      } catch (error) {
        // Half a shell is no shell: the next install starts again.
        await caches.delete(CACHE);
        throw error;
      }
      await self.skipWaiting();
    })(),
  );
});

/** A hashed file the last build already holds is the same bytes: copy it rather than download it. */
async function copied(path: string, cache: Cache, earlier: string[]): Promise<boolean> {
  for (const name of earlier) {
    try {
      const kept = await caches.match(path, { cacheName: name });
      if (!kept?.ok) continue;
      await cache.put(path, kept);
      return true;
    } catch {
      // Fetched instead.
    }
  }
  return false;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // A tab still on the last build can ask for its own hashed scripts.
      const earlier = (await caches.keys()).filter(
        (name) => name.startsWith(PREFIX) && name !== CACHE,
      );
      for (const name of earlier.slice(0, -1)) await caches.delete(name);
      await self.clients.claim();
      // Dismiss alerts left by the previous worker without reloading a reply.
      if (await inFront()) await closeTagged();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || neverCached(url.pathname)) return;
  if (request.mode === "navigate" && request.destination === "document") {
    event.respondWith(navigate(request));
    return;
  }
  if (request.destination === "script" && hashedAsset(url.pathname)) {
    event.respondWith(
      (async () => {
        const kept = await caches.match(url.pathname);
        if (kept) return kept;
        const response = await fetch(request);
        // Keep lazy chunks when opened or warmed, clear of startup.
        if (response.ok && response.headers.get("content-type")?.includes("javascript")) {
          const copy = response.clone();
          event.waitUntil(
            caches
              .open(CACHE)
              .then((cache) => cache.put(url.pathname, copy))
              .catch(() => {}),
          );
        }
        return response;
      })(),
    );
  } else if (SHELL.has(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname, { cacheName: CACHE }).then((hit) => hit ?? fetch(request)),
    );
  }
});

/** The network's page when it answers in time, else the kept one, which then says it cannot reach Showby. */
async function navigate(request: Request): Promise<Response> {
  const network = fetch(request);
  const timeout = new Promise<undefined>((resolve) =>
    setTimeout(() => resolve(undefined), NAVIGATION_TIMEOUT_MS),
  );
  try {
    const response = await Promise.race([network, timeout]);
    if (response) return response;
  } catch {
    // Offline, or the server is down.
  }
  const kept = await caches.match("/index.html", { cacheName: CACHE });
  return kept ?? network;
}

async function inFront() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => client.focused || client.visibilityState === "visible");
}

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data: unknown;
      try {
        data = event.data?.json();
      } catch {
        // Unreadable: the notification still shows (notificationFor).
      }
      const visible = await inFront();
      const { title, options, waiting, quiet, count } = notificationFor(data, visible);
      if (visible) {
        // A push may already be in flight when the person opens Showby.
        // Only Safari requires displaying one even then. Dismiss it immediately.
        const ua = self.navigator.userAgent;
        if (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Android/.test(ua))
          await self.registration.showNotification(title, options);
        await closeTagged(options.tag);
        if (waiting !== undefined) await setBadge(waiting);
        return;
      }
      if (quiet) {
        // A lower count replaces what is shown, with no sound. A count of 0 is never shown: the
        // server does not send one, and one from an older server only closes what is there.
        if (count && count > 0) await self.registration.showNotification(title, options);
        else await closeTagged(options.tag);
        if (waiting !== undefined) await setBadge(waiting);
        return;
      }
      await self.registration.showNotification(title, options);
      if (waiting !== undefined) await setBadge(waiting);
    })(),
  );
});

async function closeTagged(tag?: string) {
  const shown = await self.registration.getNotifications?.(tag ? { tag } : {}).catch(() => []);
  for (const notification of shown ?? []) notification.close();
}

async function setBadge(count: number) {
  // Refused here, the page sets it when it opens.
  await (count > 0 ? self.navigator.setAppBadge?.(count) : self.navigator.clearAppBadge?.())?.catch(
    () => {},
  );
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as { url?: unknown } | null;
  const path = typeof data?.url === "string" ? data.url : "/";
  const target = new URL(path, self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => client.focused) ?? windows[0];
      if (!open) {
        await self.clients.openWindow(target.href);
        return;
      }
      const focused = await open.focus().catch(() => open);
      const at = new URL(focused.url);
      if (at.pathname + at.search === target.pathname + target.search) return;
      // The page moves itself (lib/pwa.ts) rather than reloading, so a
      // half-typed answer on another screen is not lost.
      // A Client takes no target origin: it is always this one.
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      focused.postMessage({ type: "showby.open", url: target.pathname + target.search });
    })(),
  );
});

/** The subscription changed under us, as when the push service rotates it: subscribe again. */
interface SubscriptionChange extends ExtendableEvent {
  oldSubscription?: PushSubscription | null;
  newSubscription?: PushSubscription | null;
}

self.addEventListener("pushsubscriptionchange", (raw) => {
  const event = raw as SubscriptionChange;
  // One try, and a failure is swallowed: with the cookie expired or the server
  // away, retrying from here would only repeat the refusal. Turning
  // notifications off and on in Settings subscribes this device again.
  event.waitUntil(resubscribe(event).catch(() => undefined));
});

async function resubscribe(event: SubscriptionChange) {
  const old = event.oldSubscription ?? null;
  let next = event.newSubscription ?? null;
  if (!next) {
    const key =
      old?.options.applicationServerKey ??
      base64UrlToBytes((await call<{ publicKey: string }>("pushKey")).publicKey);
    next = await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
  }
  // A worker cannot tell an iPad from a Mac; the label is only a name.
  const label = deviceLabel(self.navigator.userAgent);
  await call("subscribePush", subscriptionInput(next.toJSON(), label));
  if (old && old.endpoint !== next.endpoint) {
    await call("unsubscribePush", { endpoint: old.endpoint }).catch(() => undefined);
  }
}

/** An operation, as the page's client calls it: the cookie signs it in. */
async function call<T>(name: string, input?: unknown): Promise<T> {
  const response = await fetch(`/api/${name}`, {
    method: "POST",
    credentials: "same-origin",
    headers: input === undefined ? {} : { "Content-Type": "application/json" },
    body: input === undefined ? undefined : JSON.stringify(input),
  });
  if (!response.ok) throw new Error(`Showby refused ${name} (status ${response.status}).`);
  return (await response.json()) as T;
}
