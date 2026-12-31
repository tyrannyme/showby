// The page's side of the installed app: the service worker, new builds, the
// install prompt, the app badge, and the facts device.ts decides from.
import { useEffect, useSyncExternalStore } from "react";
import { navigate } from "wouter/use-browser-location";
import { showAsk } from "./client.ts";
import { isIos } from "./device.ts";

/** A tiny store that React can follow. */
function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    use: () =>
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        () => value,
      ),
  };
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const installPrompt = store<InstallPromptEvent | null>(null);
const updateReady = store(false);

/** The browser's offer to install, while it stands. */
export const useInstallPrompt = installPrompt.use;
/** A new build has taken over; the menu offers to reload. */
export const useUpdateReady = updateReady.use;

/** Show the browser's install dialog. True when the person accepted. */
export async function install(): Promise<boolean> {
  const event = installPrompt.get();
  if (!event) return false;
  installPrompt.set(null);
  await event.prompt();
  return (await event.userChoice).outcome === "accepted";
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

export function isIosDevice(): boolean {
  return isIos(navigator.userAgent, navigator.maxTouchPoints);
}

/** Start everything the installed app needs. Called once, before the page renders. */
export function startPwa() {
  addEventListener("beforeinstallprompt", (event) => {
    // Keep it for the Install button instead of the browser's own banner.
    event.preventDefault();
    installPrompt.set(event as InstallPromptEvent);
  });
  addEventListener("appinstalled", () => installPrompt.set(null));
  syncThemeColor();

  // Vite's dev server has no /sw.js; a worker there would only get in the way.
  if (import.meta.env.DEV || !("serviceWorker" in navigator) || !isSecureContext) return;
  const container = navigator.serviceWorker;

  // A notification asks the open page to show another screen.
  container.addEventListener("message", (event) => {
    const data = event.data as { type?: unknown; url?: unknown } | null;
    if (data?.type !== "showby.open" || typeof data.url !== "string") return;
    if (data.url.startsWith("/") && !data.url.startsWith("//")) navigate(data.url);
  });

  // The first install claims the page too; only a change from one worker to
  // another means a new build.
  let controlled = !!container.controller;
  container.addEventListener("controllerchange", () => {
    // A hidden tab can come back in the middle of a reload. Keep the open
    // page, including its scroll and any unsent edits, until Reload is chosen.
    if (controlled) updateReady.set(true);
    controlled = true;
  });
  let registration: ServiceWorkerRegistration | undefined;
  const back = () => {
    if (document.visibilityState === "visible") {
      void registration?.update().catch(() => {});
      closeNotifications(registration);
    }
  };
  addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  void container
    .register("/sw.js", { scope: "/", updateViaCache: "none" })
    .then((made) => {
      registration = made;
      if (document.visibilityState === "visible") closeNotifications(made);
    })
    .catch(() => {
      // Refused (a private window, or the server is closed): the page still works.
    });
}

/** An ask actually on screen is seen even if the person never touches a key. */
export function useShownAsk(id?: number) {
  useEffect(() => {
    if (id === undefined) return;
    showAsk(id);
    if (document.visibilityState === "visible") closeShownNotifications();
    return () => showAsk();
  }, [id]);
}

/** After an answer made here: what the notifications said is out of date, and the person is here. */
export function closeShownNotifications() {
  void navigator.serviceWorker
    ?.getRegistration()
    .then(closeNotifications)
    .catch(() => {});
}

/** The person is looking at Showby now: what the notifications said is in front of them. */
function closeNotifications(registration: ServiceWorkerRegistration | undefined) {
  void registration
    ?.getNotifications()
    .then((shown) => {
      for (const notification of shown) notification.close();
    })
    .catch(() => {});
}

/** The app icon's count of waiting asks. Zero clears it. */
export function setBadge(count: number) {
  void (count > 0 ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.())?.catch(() => {});
}

/** Keep the browser's bar on the active theme's surface colour. */
export function syncThemeColor() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const surface = getComputedStyle(document.documentElement).getPropertyValue("--surface").trim();
  if (meta && surface) meta.content = surface;
}
