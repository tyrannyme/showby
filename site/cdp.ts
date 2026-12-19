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

export type Page = Awaited<ReturnType<Awaited<ReturnType<typeof launch>>["open"]>>;

/** Android's, since an iPhone takes notifications only once Showby is installed. */
const PHONE_AGENT =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/** Starts headless Chrome with a fresh profile; with `scrollbars`, they take room as on a desk. */
export async function launch({ scrollbars = false } = {}) {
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
      ...(scrollbars ? [] : ["--hide-scrollbars"]),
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
    async open(viewport: Viewport) {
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
      /** Waits until the expression is truthy in the page, or throws after `ms`. */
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
        async goto(url: string) {
          await send("Page.navigate", { url });
          await until(`document.readyState === "complete"`, 15000);
        },
        /** A PNG of the viewport, or of one region of it. */
        async shot(clip?: Clip) {
          const { data } = await send("Page.captureScreenshot", {
            format: "png",
            clip: clip && { ...clip, scale: 1 },
          });
          return Buffer.from(data, "base64");
        },
        /** Calls `handler` with the params of each event of this name from the page. */
        on(method: string, handler: (params: any) => void) {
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
