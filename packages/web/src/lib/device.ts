// What this device can do as an installed app, decided from plain facts about
// the browser, so the rules can be tested without one. The service worker
// imports this file too: keep it free of DOM and worker globals.
import type { PushPayload, PushSubscriptionInput } from "@showby/protocol";

/** Where notifications stand on this device, in the order they are checked. */
export type PushState =
  /** Plain http on an address other than localhost: push and service workers are off. */
  | "insecure"
  /** iPhone or iPad in a browser tab: push works only in the installed app. */
  | "install-first"
  /** The browser has no service worker, push or notifications. */
  | "unsupported"
  /** The person, or the browser, said no; only its settings can undo that. */
  | "blocked"
  | "off"
  | "on";

export interface PushFacts {
  /** window.isSecureContext: HTTPS, or localhost. */
  secure: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
  ios: boolean;
  /** Opened as the installed app. */
  standalone: boolean;
  permission: "default" | "granted" | "denied";
  /** This browser holds a push subscription. */
  subscribed: boolean;
}

export function pushState(facts: PushFacts): PushState {
  // Insecure first: on plain http the APIs below are missing too, and saying
  // "unsupported" would send the person looking for another browser.
  if (!facts.secure) return "insecure";
  // Safari on iOS hides PushManager outside the installed app.
  if (facts.ios && !facts.standalone) return "install-first";
  if (!facts.serviceWorker || !facts.pushManager || !facts.notification) return "unsupported";
  if (facts.permission === "denied") return "blocked";
  return facts.subscribed && facts.permission === "granted" ? "on" : "off";
}

export type InstallState =
  /** Opened as the installed app: say nothing. */
  | "installed"
  /** The browser offered `beforeinstallprompt`: show a button. */
  | "prompt"
  /** iPhone or iPad: no prompt exists, so say how. */
  | "ios-steps"
  /** Nothing to offer here. */
  | "none";

export function installState(facts: {
  standalone: boolean;
  prompt: boolean;
  ios: boolean;
}): InstallState {
  if (facts.standalone) return "installed";
  if (facts.prompt) return "prompt";
  if (facts.ios) return "ios-steps";
  return "none";
}

/** iPhone, iPod or iPad, including an iPad that says it is a Mac. */
export function isIos(userAgent: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/** A name for this device that the person will recognise, such as "Chrome on Android". */
export function deviceLabel(userAgent: string, maxTouchPoints = 0): string {
  const browser = /Edg(e|A|iOS)?\//.test(userAgent)
    ? "Edge"
    : /OPR\/|Opera/.test(userAgent)
      ? "Opera"
      : /SamsungBrowser\//.test(userAgent)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(userAgent)
          ? "Firefox"
          : /Chrome\/|CriOS\/|Chromium\//.test(userAgent)
            ? "Chrome"
            : /Safari\//.test(userAgent)
              ? "Safari"
              : "A browser";
  const platform = /iPhone|iPod/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : /CrOS/.test(userAgent)
          ? "ChromeOS"
          : /Windows/.test(userAgent)
            ? "Windows"
            : /Macintosh|Mac OS X/.test(userAgent)
              ? "Mac"
              : /Linux/.test(userAgent)
                ? "Linux"
                : "";
  return platform ? `${browser} on ${platform}` : browser;
}

/** How to undo a "block" on this platform, in one sentence. */
export function unblockHint(userAgent: string, standalone: boolean, maxTouchPoints = 0): string {
  if (isIos(userAgent, maxTouchPoints)) {
    return "Open the Settings app, then Notifications, then Showby, and allow notifications.";
  }
  if (/Android/.test(userAgent) && standalone) {
    return "Press and hold the Showby icon, open App info, then Notifications, and allow them.";
  }
  return "Open this site's settings from the icon at the left of the address bar, allow notifications, then reload.";
}

/** A VAPID key as base64url, as the server gives it, to the bytes pushManager.subscribe wants. */
export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** True when two keys hold the same bytes. */
export function sameBytes(a: ArrayBuffer | Uint8Array, b: ArrayBuffer | Uint8Array): boolean {
  const x = a instanceof Uint8Array ? a : new Uint8Array(a);
  const y = b instanceof Uint8Array ? b : new Uint8Array(b);
  return x.length === y.length && x.every((byte, i) => byte === y[i]);
}

/** What the server is sent for a subscription: PushSubscription.toJSON() without the rest. */
export function subscriptionInput(
  json: { endpoint?: string; keys?: Record<string, string> },
  label: string,
): PushSubscriptionInput {
  const { endpoint, keys } = json;
  if (!endpoint || !keys?.p256dh || !keys.auth) {
    throw new Error("The browser gave a push subscription without its endpoint or keys.");
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, label };
}

export const ICON = "/icons/icon-192.png";
export const BADGE = "/icons/badge-96.png";

export interface ShownNotification {
  title: string;
  options: {
    body: string;
    tag: string;
    icon: string;
    badge: string;
    silent: boolean;
    /** Buzz again when it replaces one still in the tray with the same tag. */
    renotify: boolean;
    data: { url: string };
  };
  /** For the app icon's badge, when the payload says. */
  waiting?: number;
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

/** Only a path on this site may be opened from a notification. */
function safePath(url: unknown): string {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/";
}

/** A project's icon on this site (J9), or the app's own. */
function iconOf(url: unknown): string {
  return typeof url === "string" && url.startsWith("/api/projects/") && !url.includes("..")
    ? url
    : ICON;
}

/**
 * The notification a push message becomes, with the project's icon when the
 * message carries one. A message that cannot be read
 * still shows one: some browsers drop the subscription of a site that pushes
 * without showing anything. Each one buzzes, even when it replaces one still in
 * the tray. When a window of the app is focused it is shown silently, since the
 * person is already looking.
 */
export function notificationFor(data: unknown, focused: boolean): ShownNotification {
  const payload = (data && typeof data === "object" ? data : {}) as Partial<
    Record<keyof PushPayload, unknown>
  >;
  const waiting =
    typeof payload.waiting === "number" && Number.isInteger(payload.waiting) && payload.waiting >= 0
      ? payload.waiting
      : undefined;
  return {
    title: textOr(payload.title, "Showby"),
    options: {
      body: textOr(payload.body, "Something is waiting for you."),
      tag: textOr(payload.tag, "showby"),
      icon: iconOf(payload.icon),
      badge: BADGE,
      silent: focused,
      // A browser refuses renotify together with silent.
      renotify: !focused,
      data: { url: safePath(payload.url) },
    },
    waiting,
  };
}

/** Paths a service worker must never answer from its cache: the live API, plugins, takes. */
export function neverCached(path: string): boolean {
  return (
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/plugins" ||
    path.startsWith("/plugins/")
  );
}

/**
 * The app shell to keep for offline use: the page and the built files it
 * needs, without the sample media of `?mock` or anything live.
 */
export function precacheList(files: readonly string[]): string[] {
  const paths = new Set<string>(["/index.html"]);
  for (const file of files) {
    const path = `/${file.replace(/^\/+/, "")}`;
    if (neverCached(path) || path.startsWith("/mock/") || path.endsWith(".map")) continue;
    paths.add(path);
  }
  return [...paths].toSorted();
}
