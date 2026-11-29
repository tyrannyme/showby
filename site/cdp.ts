// A small driver for headless Chrome over the DevTools protocol, enough to open
// a page at a given size and capture it. It needs nothing but Bun and Chrome.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Viewport = {
  width: number;
  height: number;
  scale: number;
  mobile?: boolean;
  /** "light" or "dark", for prefers-color-scheme. */
  scheme?: "light" | "dark";
};

const PHONE_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

export type Clip = { x: number; y: number; width: number; height: number };

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

export type Page = {
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  goto: (url: string) => Promise<void>;
  eval: <T = unknown>(expression: string) => Promise<T>;
  /** Waits until the expression is truthy in the page, or throws after `ms`. */
  until: (expression: string, ms?: number) => Promise<void>;
  /** A PNG of the viewport, of the whole page with `full`, or of one region. */
  shot: (options?: { full?: boolean; clip?: Clip }) => Promise<Uint8Array>;
  /** Calls `handler` with the params of each event of this name from the page. */
  on: (method: string, handler: (params: any) => void) => void;
  close: () => Promise<void>;
};

export type Browser = {
  open: (viewport: Viewport) => Promise<Page>;
  close: () => Promise<void>;
};

function findChrome(): string {
  for (const name of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]) {
    const path = Bun.which(name);
    if (path) return path;
  }
  throw new Error("No Chrome or Chromium found. Install one, or put it on PATH.");
}

/** Starts headless Chrome with a fresh profile; `args` are added to its command line. */
export async function launch(args: string[] = []): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), "showby-chrome-"));
  const chrome = Bun.spawn(
    [
      findChrome(),
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--font-render-hinting=none",
      ...args,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );

  let endpoint = "";
  const decoder = new TextDecoder();
  let log = "";
  for await (const chunk of chrome.stderr) {
    log += decoder.decode(chunk);
    const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
    if (match) {
      endpoint = match[1]!;
      break;
    }
  }
  if (!endpoint) throw new Error(`Chrome did not start:\n${log}`);

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () =>
      reject(new Error("Could not reach Chrome's DevTools socket.")),
    );
  });

  let next = 0;
  const pending = new Map<number, Pending>();
  const listeners = new Map<string, (params: any) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method) listeners.get(`${message.sessionId}:${message.method}`)?.(message.params);
    const waiter = message.id === undefined ? undefined : pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message));
    else waiter.resolve(message.result);
  });

  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    async open(viewport) {
      const { targetId } = await call("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
      const send = (method: string, params?: Record<string, unknown>) =>
        call(method, params, sessionId);
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.scale,
        mobile: viewport.mobile ?? false,
      });
      if (viewport.mobile) {
        await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await send("Emulation.setUserAgentOverride", { userAgent: PHONE_AGENT });
      }
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: viewport.scheme ?? "dark" }],
      });

      const evaluate = async <T>(expression: string): Promise<T> => {
        const result = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (result.exceptionDetails) {
          throw new Error(result.exceptionDetails.exception?.description ?? expression);
        }
        return result.result.value as T;
      };

      return {
        send,
        eval: evaluate,
        async goto(url) {
          await send("Page.navigate", { url });
          const started = Date.now();
          while (Date.now() - started < 15000) {
            if ((await evaluate<string>("document.readyState")) === "complete") return;
            await Bun.sleep(100);
          }
          throw new Error(`${url} did not finish loading.`);
        },
        async until(expression, ms = 10000) {
          const started = Date.now();
          while (Date.now() - started < ms) {
            if (await evaluate<boolean>(`Boolean(${expression})`)) return;
            await Bun.sleep(100);
          }
          throw new Error(`Timed out waiting for: ${expression}`);
        },
        async shot({ full = false, clip }: { full?: boolean; clip?: Clip } = {}) {
          const params: Record<string, unknown> = { format: "png" };
          if (clip) params.clip = { ...clip, scale: 1 };
          else if (full) {
            const { cssContentSize } = await send("Page.getLayoutMetrics");
            params.captureBeyondViewport = true;
            params.clip = {
              x: 0,
              y: 0,
              width: viewport.width,
              height: Math.ceil(cssContentSize.height),
              scale: 1,
            };
          }
          const { data } = await send("Page.captureScreenshot", params);
          return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        },
        on(method, handler) {
          listeners.set(`${sessionId}:${method}`, handler);
        },
        async close() {
          await call("Target.closeTarget", { targetId });
        },
      };
    },
    async close() {
      socket.close();
      chrome.kill();
      await chrome.exited;
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
