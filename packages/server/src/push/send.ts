// One push message to one device, and what the push service said about it.
import type { PushTarget } from "@showby/core";
import type { PushPayload } from "@showby/protocol";
import { utf8 } from "./bytes.ts";
import { encryptPayload } from "./encrypt.ts";
import { vapidAuthorization, type VapidKeys } from "./vapid.ts";

export type PushFetch = (request: Request) => Promise<Response>;

/**
 * sent    the push service took it (201, or another 2xx)
 * gone    the subscription no longer exists (404, 410): stop using it
 * retry   try again later (429, 5xx, or no answer in time), not before `after` seconds
 * refused anything else: a fault in this message or key; not retried
 */
export type PushOutcome =
  | { kind: "sent" }
  | { kind: "gone" }
  | { kind: "retry"; after?: number; status?: number; error?: string }
  | { kind: "refused"; status: number };

/**
 * How long to wait for a push service to answer. One that holds the request
 * open must not hold back every notification after it, nor make a message
 * look sent long after it was due.
 */
export const PUSH_TIMEOUT_MS = 15_000;

/** How long a push service keeps a message for a device that is offline. */
export const PUSH_TTL_SECONDS = 12 * 60 * 60;

/** A Topic header from a tag: at most 32 characters of the base64url alphabet. */
export function topicOf(tag: string): string {
  return tag.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
}

export async function sendPush(
  fetch: PushFetch,
  target: PushTarget,
  payload: PushPayload,
  options: { keys: VapidKeys; sub?: string; now: Date; timeoutMs?: number },
): Promise<PushOutcome> {
  let request: Request;
  const abort = new AbortController();
  try {
    const body = await encryptPayload(utf8(JSON.stringify(payload)), target);
    request = new Request(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuthorization(target.endpoint, options.keys, options),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(PUSH_TTL_SECONDS),
        // High, so a sleeping phone is woken for it at once instead of at its next wake.
        Urgency: "high",
        Topic: topicOf(payload.tag),
      },
      body,
      signal: abort.signal,
    });
  } catch {
    // Keys a browser would never send: nothing will make this one work.
    return { kind: "refused", status: 0 };
  }
  let response: Response;
  const timeout = options.timeoutMs ?? PUSH_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    response = await Promise.race([
      fetch(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new TimedOut());
          abort.abort();
        }, timeout);
      }),
    ]);
  } catch (error) {
    if (error instanceof TimedOut) {
      return { kind: "retry", error: `no answer in ${timeout / 1000} s` };
    }
    return { kind: "retry", error: `could not connect: ${words(error)}` };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  await response.body?.cancel().catch(() => {});
  const status = response.status;
  if (status >= 200 && status < 300) return { kind: "sent" };
  if (status === 404 || status === 410) return { kind: "gone" };
  if (status === 429 || status >= 500) {
    const after = Number(response.headers.get("retry-after"));
    return Number.isFinite(after) && after > 0
      ? { kind: "retry", after, status }
      : { kind: "retry", status };
  }
  return { kind: "refused", status };
}

class TimedOut extends Error {}

/** An error in a few words, with nothing from the request in it. */
function words(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (
    text
      .replace(/https?:\/\/\S+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "no reason given"
  );
}

/**
 * For testing on one machine only: every push goes to `base` (such as
 * http://127.0.0.1:8790) with the device's path, instead of to its push
 * service. Hosts read it from SHOWBY_PUSH_TEST_TARGET; no operation can set it.
 */
export function redirectedPush(base: string, send: PushFetch = (r) => fetch(r)): PushFetch {
  const target = new URL(base);
  return async (request) => {
    const url = new URL(request.url);
    const moved = new URL(url.pathname + url.search, target);
    return send(new Request(moved.href, request));
  };
}
