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

describe("N1: where notifications stand on a device", () => {
  test("N4: plain http on a LAN address is insecure, even though the APIs are missing too", () => {
    expect(
      pushState({
        ...READY,
        secure: false,
        serviceWorker: false,
        pushManager: false,
        notification: false,
      }),
    ).toBe("insecure");
  });

  test("an iPhone in a Safari tab must install first, whatever else it lacks", () => {
    expect(pushState({ ...READY, ios: true, pushManager: false, notification: false })).toBe(
      "install-first",
    );
    expect(pushState({ ...READY, ios: true, standalone: true })).toBe("off");
  });

  test("an installed iPhone on an iOS without web push is unsupported", () => {
    expect(pushState({ ...READY, ios: true, standalone: true, pushManager: false })).toBe(
      "unsupported",
    );
  });

  test("a browser without push is unsupported", () => {
    expect(pushState({ ...READY, pushManager: false })).toBe("unsupported");
    expect(pushState({ ...READY, serviceWorker: false })).toBe("unsupported");
    expect(pushState({ ...READY, notification: false })).toBe("unsupported");
  });

  test("a denied permission is blocked, even with a subscription left over", () => {
    expect(pushState({ ...READY, permission: "denied", subscribed: true })).toBe("blocked");
  });

  test("on needs both the permission and a subscription", () => {
    expect(pushState({ ...READY, permission: "granted", subscribed: true })).toBe("on");
    expect(pushState({ ...READY, permission: "granted" })).toBe("off");
    expect(pushState({ ...READY, permission: "default", subscribed: true })).toBe("off");
    expect(pushState(READY)).toBe("off");
  });
});

describe("M2: offering to install", () => {
  test("says nothing in the installed app", () => {
    expect(installState({ standalone: true, prompt: true, ios: true })).toBe("installed");
  });
  test("a button where the browser offers a prompt, steps on iOS, else nothing", () => {
    expect(installState({ standalone: false, prompt: true, ios: false })).toBe("prompt");
    expect(installState({ standalone: false, prompt: false, ios: true })).toBe("ios-steps");
    expect(installState({ standalone: false, prompt: false, ios: false })).toBe("none");
  });
  test("an iPad that says it is a Mac is still iOS", () => {
    expect(isIos(IPHONE)).toBe(true);
    expect(isIos(IPAD_AS_MAC, 5)).toBe(true);
    expect(isIos(IPAD_AS_MAC, 0)).toBe(false);
  });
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

describe("the VAPID key", () => {
  test("base64url without padding becomes its bytes", () => {
    const bytes = new Uint8Array(65).map((_, i) => (i * 37 + 250) % 256);
    const base64url = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(base64url).toMatch(/[-_]/);
    const decoded = base64UrlToBytes(base64url);
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect([...decoded]).toEqual([...bytes]);
    expect(sameBytes(decoded.buffer, bytes)).toBe(true);
    expect(sameBytes(decoded, bytes.slice(1))).toBe(false);
  });

  test("every padding length decodes", () => {
    expect([...base64UrlToBytes("AQ")]).toEqual([1]);
    expect([...base64UrlToBytes("AQI")]).toEqual([1, 2]);
    expect([...base64UrlToBytes("AQID")]).toEqual([1, 2, 3]);
  });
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

describe("N1: a push message becomes one notification", () => {
  const payload = {
    kind: "queue",
    title: "3 asks wait",
    body: "game/ui-polish: Which intro reads best?",
    url: "/",
    waiting: 3,
    tag: "queue",
  };

  test("its title, body, tag, icons and address", () => {
    const shown = notificationFor(payload, false);
    expect(shown.title).toBe("3 asks wait");
    expect(shown.options).toMatchObject({
      body: payload.body,
      tag: "queue",
      badge: BADGE,
      silent: false,
      renotify: true,
      data: { url: "/" },
    });
    expect(shown.waiting).toBe(3);
  });

  test("J9: a message about one project with an icon shows that icon; otherwise the app's", () => {
    const icon = "/api/projects/game/icon?v=3";
    expect(notificationFor({ ...payload, icon }, false).options.icon).toBe(icon);
    expect(notificationFor(payload, false).options.icon).toBe(ICON);
    expect(
      notificationFor({ ...payload, icon: "https://elsewhere.example/x.png" }, false).options.icon,
    ).toBe(ICON);
    expect(
      notificationFor({ ...payload, icon: "/api/projects/../session" }, false).options.icon,
    ).toBe(ICON);
  });

  test("N3: a held message opens the second look", () => {
    expect(
      notificationFor({ ...payload, kind: "held", url: "/review" }, false).options.data,
    ).toEqual({ url: "/review" });
  });

  test("it is silent when the app is already in front", () => {
    expect(notificationFor(payload, true).options).toMatchObject({ silent: true, renotify: false });
  });

  test("an unreadable message still shows something, and opens the queue", () => {
    const shown = notificationFor(undefined, false);
    expect(shown.title).toBe("Showby");
    expect(shown.options.body).not.toBe("");
    expect(shown.options.data.url).toBe("/");
    expect(shown.waiting).toBeUndefined();
  });

  test("it never opens another site", () => {
    for (const url of ["https://evil.example/", "//evil.example/", "javascript:alert(1)", 5]) {
      expect(notificationFor({ ...payload, url }, false).options.data.url).toBe("/");
    }
  });

  test("N5: a bad count leaves the badge alone", () => {
    expect(notificationFor({ ...payload, waiting: -1 }, false).waiting).toBeUndefined();
    expect(notificationFor({ ...payload, waiting: 1.5 }, false).waiting).toBeUndefined();
    expect(notificationFor({ ...payload, waiting: 0 }, false).waiting).toBe(0);
  });
});

describe("M3: the kept app shell", () => {
  const built = [
    "index.html",
    "assets/index-BSa2-Fau.js",
    "assets/index-g7PVviBi.css",
    "assets/index-BSa2-Fau.js.map",
    "manifest.webmanifest",
    "icons/icon-192.png",
    "mock/clip-a.webm",
    "api/queue",
    "/api/files/3/0",
    "plugins/gltf/index.js",
    "/plugins",
    "api",
  ];

  test("holds the page and its built files", () => {
    expect(precacheList(built)).toEqual([
      "/assets/index-BSa2-Fau.js",
      "/assets/index-g7PVviBi.css",
      "/icons/icon-192.png",
      "/index.html",
      "/manifest.webmanifest",
    ]);
  });

  test("never holds the API, plugins, takes or the sample media", () => {
    for (const path of precacheList(built)) {
      expect(neverCached(path)).toBe(false);
      expect(path.startsWith("/api")).toBe(false);
      expect(path.startsWith("/plugins")).toBe(false);
      expect(path.startsWith("/mock/")).toBe(false);
    }
    expect(precacheList([])).toEqual(["/index.html"]);
  });

  test("the API and plugins are never answered from the cache", () => {
    expect(neverCached("/api/live")).toBe(true);
    expect(neverCached("/api")).toBe(true);
    expect(neverCached("/plugins/x/y.js")).toBe(true);
    expect(neverCached("/apiary")).toBe(false);
    expect(neverCached("/assets/index.js")).toBe(false);
  });
});
