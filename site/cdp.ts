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
  /** For prefers-color-scheme; dark when not given. */
  scheme?: "light" | "dark";
};

export type Clip = { x: number; y: number; width: number; height: number };

export type Page = {
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  goto: (url: string) => Promise<void>;
  eval: <T = unknown>(expression: string) => Promise<T>;
  /** Waits until the expression is truthy in the page, or throws after `ms`. */
  until: (expression: string, ms?: number) => Promise<void>;
  /** A PNG of the viewport, or of one region of it. */
  shot: (clip?: Clip) => Promise<Uint8Array>;
  /** Calls `handler` with the params of each event of this name from the page. */
  on: (method: string, handler: (params: any) => void) => void;
  close: () => Promise<void>;
};

export type Browser = { open: (viewport: Viewport) => Promise<Page>; close: () => Promise<void> };

const PHONE_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/** Starts headless Chrome with a fresh profile. */
export async function launch(): Promise<Browser> {
  const path = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]
    .map((name) => Bun.which(name))
    .find(Boolean);
  if (!path) throw new Error("No Chrome or Chromium found. Install one, or put it on PATH.");
  const profile = mkdtempSync(join(tmpdir(), "showby-chrome-"));
  const chrome = Bun.spawn(
    [
      path,
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--font-render-hinting=none",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );

  let log = "";
  let endpoint: string | undefined;
  for await (const chunk of chrome.stderr.pipeThrough(new TextDecoderStream())) {
    log += chunk;
    endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(log)?.[1];
    if (endpoint) break;
  }
  if (!endpoint) throw new Error(`Chrome did not start:\n${log}`);

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", () => reject(new Error("Could not reach Chrome's DevTools.")));
  });

  let next = 0;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (e: Error) => void }>();
  const listeners = new Map<string, (params: any) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method) listeners.get(`${message.sessionId}:${message.method}`)?.(message.params);
    const waiter = pending.get(message.id);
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
        const { result, exceptionDetails } = await send("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (exceptionDetails)
          throw new Error(exceptionDetails.exception?.description ?? expression);
        return result.value as T;
      };
      const until = async (expression: string, ms = 10000) => {
        const started = Date.now();
        while (Date.now() - started < ms) {
          if (await evaluate<boolean>(`Boolean(${expression})`)) return;
          await Bun.sleep(100);
        }
        throw new Error(`Timed out waiting for: ${expression}`);
      };

      return {
        send,
        eval: evaluate,
        until,
        async goto(url) {
          await send("Page.navigate", { url });
          await until(`document.readyState === "complete"`, 15000);
        },
        async shot(clip) {
          const { data } = await send("Page.captureScreenshot", {
            format: "png",
            clip: clip && { ...clip, scale: 1 },
          });
          return Buffer.from(data, "base64");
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
