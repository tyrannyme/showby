// A local host in remote mode, with real requests and real WebSockets.
import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocalHost, type LocalHost } from "../../src/host/index.ts";

export const PERSON_TOKEN = "person-secret-for-remote-0123456789";
const running: { host: LocalHost; dir: string }[] = [];

// Stop every host before removing any folder: two hosts may share one, and
// Windows will not delete a database another host still holds open.
afterEach(async () => {
  const done = running.splice(0);
  for (const { host } of done) await host.stop();
  for (const { dir } of done) rmSync(dir, { recursive: true, force: true });
});

export const asCookie = (cookie: string) => ({ cookie: `showby_session=${cookie}` });
export const bearer = (token = PERSON_TOKEN) => ({ authorization: `Bearer ${token}` });

export async function start(personToken = PERSON_TOKEN, dir = mkdtempSync(join(tmpdir(), "sb-"))) {
  const host = await startLocalHost({
    port: 0,
    hostname: "127.0.0.1",
    remote: true,
    personToken,
    dataDir: dir,
    version: "0.0.0-test",
  });
  running.push({ host, dir });
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(host.url + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: host.url, ...headers },
      body: JSON.stringify(body ?? {}),
    });
    const cookie = /showby_session=([^;]*)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
    return {
      status: response.status,
      body: (await response.json().catch(() => null)) as any,
      cookie,
    };
  };
  /** Signs out the session with this cookie, as the page does. */
  const signOut = (cookie: string) =>
    fetch(`${host.url}/api/session`, {
      method: "DELETE",
      headers: { ...asCookie(cookie), origin: host.url },
    });
  /** A live socket; `closed` resolves with its close code. */
  const socket = async (headers: Record<string, string>) => {
    const ws = new WebSocket(`${host.url.replace("http", "ws")}/api/live`, { headers } as never);
    const closed = new Promise<number>((resolve) =>
      ws.addEventListener("close", (event) => resolve(event.code)),
    );
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("the socket did not open")));
    });
    return { ws, closed };
  };
  /** A browser's live socket, opened with a session cookie and the page's Origin. */
  const browser = (cookie: string) => socket({ ...asCookie(cookie), origin: host.url });
  return { host, dir, call, signOut, socket, browser };
}

export function within<T>(promise: Promise<T>, ms = 2000): Promise<T | "still open"> {
  return Promise.race([promise, Bun.sleep(ms).then(() => "still open" as const)]);
}
