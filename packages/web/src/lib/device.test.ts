import { describe, expect, test } from "bun:test";
import {
  BADGE,
  ICON,
  base64UrlToBytes,
  deviceLabel,
  installState,
  isIos,
  neverCached,
  notificationFor,
  precacheList,
  pushState,
  sameBytes,
  subscriptionInput,
  type PushFacts,
} from "./device.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36";
const WINDOWS_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0";
const LINUX_FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0";

const READY: PushFacts = {
  secure: true,
  serviceWorker: true,
  pushManager: true,
  notification: true,
  ios: false,
  standalone: false,
  permission: "default",
  subscribed: false,
};

test("where notifications stand, checked in order: insecure, install first, unsupported, blocked", () => {
  // Plain http on a LAN address lacks the APIs too, but says why.
  const none = { serviceWorker: false, pushManager: false, notification: false };
  expect(pushState({ ...READY, ...none, secure: false })).toBe("insecure");
  // An iPhone in a Safari tab must install first, whatever else it lacks.
  expect(pushState({ ...READY, ios: true, pushManager: false, notification: false })).toBe(
    "install-first",
  );
  expect(pushState({ ...READY, ios: true, standalone: true })).toBe("off");
  expect(pushState({ ...READY, ios: true, standalone: true, pushManager: false })).toBe(
    "unsupported",
  );
  for (const missing of Object.keys(none)) {
    expect(pushState({ ...READY, [missing]: false })).toBe("unsupported");
  }
  // Denied is blocked, even with a subscription left over.
  expect(pushState({ ...READY, permission: "denied", subscribed: true })).toBe("blocked");
  // On needs both the permission and a subscription.
  expect(pushState({ ...READY, permission: "granted", subscribed: true })).toBe("on");
  expect(pushState({ ...READY, permission: "granted" })).toBe("off");
  expect(pushState({ ...READY, permission: "default", subscribed: true })).toBe("off");
});

test("installing: nothing in the app, a button with a prompt, steps on iOS, an iPad as a Mac is iOS", () => {
  expect(installState({ standalone: true, prompt: true, ios: true })).toBe("installed");
  expect(installState({ standalone: false, prompt: true, ios: false })).toBe("prompt");
  expect(installState({ standalone: false, prompt: false, ios: true })).toBe("ios-steps");
  expect(installState({ standalone: false, prompt: false, ios: false })).toBe("none");
  expect(isIos(IPHONE)).toBe(true);
  expect(isIos(IPAD_AS_MAC, 5)).toBe(true);
  expect(isIos(IPAD_AS_MAC, 0)).toBe(false);
});

test("a device is labelled by its browser and platform", () => {
  expect(deviceLabel(IPHONE)).toBe("Safari on iPhone");
  expect(deviceLabel(IPAD_AS_MAC, 5)).toBe("Safari on iPad");
  expect(deviceLabel(IPAD_AS_MAC)).toBe("Safari on Mac");
  expect(deviceLabel(ANDROID_CHROME)).toBe("Chrome on Android");
  expect(deviceLabel(WINDOWS_EDGE)).toBe("Edge on Windows");
  expect(deviceLabel(LINUX_FIREFOX)).toBe("Firefox on Linux");
  expect(deviceLabel("")).toBe("A browser");
});

test("the VAPID key: base64url of any padding length becomes its bytes", () => {
  const bytes = new Uint8Array(65).map((_, i) => (i * 37 + 250) % 256);
  const base64url = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  expect(base64url).toMatch(/[-_]/);
  const decoded = base64UrlToBytes(base64url);
  expect([...decoded]).toEqual([...bytes]);
  expect(sameBytes(decoded.buffer, bytes)).toBe(true);
  expect(sameBytes(decoded, bytes.slice(1))).toBe(false);
  expect([...base64UrlToBytes("AQ")]).toEqual([1]);
  expect([...base64UrlToBytes("AQI")]).toEqual([1, 2]);
  expect([...base64UrlToBytes("AQID")]).toEqual([1, 2, 3]);
});

test("a subscription is sent as its endpoint, keys and label only", () => {
  expect(
    subscriptionInput(
      {
        endpoint: "https://push.example/abc",
        keys: { p256dh: "p", auth: "a" },
        expirationTime: null,
      } as { endpoint: string; keys: Record<string, string> },
      "Chrome on Android",
    ),
  ).toEqual({
    endpoint: "https://push.example/abc",
    keys: { p256dh: "p", auth: "a" },
    label: "Chrome on Android",
  });
  expect(() => subscriptionInput({ endpoint: "https://push.example/abc" }, "x")).toThrow();
});

describe("a push message becomes one notification", () => {
  const payload = {
    kind: "queue",
    title: "3 asks wait",
    body: "game/ui-polish: Which intro reads best?",
    url: "/",
    waiting: 3,
    tag: "queue",
  };

  test("with its words, tag and address, silent when the app is already in front", () => {
    const shown = notificationFor(payload, false);
    expect(shown.title).toBe("3 asks wait");
    expect(shown.options).toMatchObject({
      body: payload.body,
      tag: "queue",
      icon: ICON,
      badge: BADGE,
      silent: false,
      renotify: true,
      data: { url: "/" },
    });
    expect(shown.waiting).toBe(3);
    expect(notificationFor({ ...payload, url: "/review" }, false).options.data.url).toBe("/review");
    expect(notificationFor(payload, true).options).toMatchObject({ silent: true, renotify: false });
  });

  test("an update after answers is quiet, never buzzes again, and carries the count left", () => {
    const update = notificationFor({ ...payload, quiet: true, count: 2 }, false);
    expect(update.quiet).toBe(true);
    expect(update.count).toBe(2);
    expect(update.options).toMatchObject({ silent: true, renotify: false, tag: "queue" });
    expect(notificationFor({ ...payload, quiet: true, count: 0 }, false).count).toBe(0);
    expect(notificationFor({ ...payload, quiet: true, count: -1 }, false).count).toBeUndefined();
    expect(notificationFor(payload, false).quiet).toBe(false);
  });

  test("it never opens another site or shows an icon from one", () => {
    for (const url of ["https://evil.example/", "//evil.example/", "javascript:alert(1)", 5]) {
      expect(notificationFor({ ...payload, url }, false).options.data.url).toBe("/");
    }
    const cases = [
      ["/api/projects/game/icon?v=3", "/api/projects/game/icon?v=3"],
      ["https://elsewhere.example/x.png", ICON],
      ["/api/projects/../session", ICON],
    ] as const;
    for (const [icon, shown] of cases) {
      expect(notificationFor({ ...payload, icon }, false).options.icon).toBe(shown);
    }
  });

  test("an unreadable message still shows, and a bad count leaves the badge alone", () => {
    const shown = notificationFor(undefined, false);
    expect(shown.title).toBe("Showby");
    expect(shown.options.body).not.toBe("");
    expect(shown.options.data.url).toBe("/");
    expect(shown.waiting).toBeUndefined();
    expect(notificationFor({ ...payload, waiting: -1 }, false).waiting).toBeUndefined();
    expect(notificationFor({ ...payload, waiting: 1.5 }, false).waiting).toBeUndefined();
    expect(notificationFor({ ...payload, waiting: 0 }, false).waiting).toBe(0);
  });
});

test("the kept app shell holds the page and its built files, never the API or plugins", () => {
  const built = [
    "index.html",
    "assets/index-BSa2-Fau.js",
    "assets/index-g7PVviBi.css",
    "assets/index-BSa2-Fau.js.map",
    "manifest.webmanifest",
    "icons/icon-192.png",
    "api/queue",
    "/api/files/3/0",
    "plugins/gltf/index.js",
    "/plugins",
    "api",
  ];
  expect(precacheList(built)).toEqual([
    "/assets/index-BSa2-Fau.js",
    "/assets/index-g7PVviBi.css",
    "/icons/icon-192.png",
    "/index.html",
    "/manifest.webmanifest",
  ]);
  expect(precacheList([])).toEqual(["/index.html"]);
  expect(neverCached("/api/live")).toBe(true);
  expect(neverCached("/api")).toBe(true);
  expect(neverCached("/plugins/x/y.js")).toBe(true);
  expect(neverCached("/apiary")).toBe(false);
  expect(neverCached("/assets/index.js")).toBe(false);
});
