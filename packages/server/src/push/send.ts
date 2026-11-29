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
 * retry   try again later (429, 5xx, or no answer), not before `after` seconds
 * refused anything else: a fault in this message or key; not retried
 */
export type PushOutcome =
  | { kind: "sent" }
  | { kind: "gone" }
  | { kind: "retry"; after?: number; status?: number }
  | { kind: "refused"; status: number };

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
  options: { keys: VapidKeys; sub?: string; now: Date },
): Promise<PushOutcome> {
  let request: Request;
  try {
    const body = await encryptPayload(utf8(JSON.stringify(payload)), target);
    request = new Request(target.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuthorization(target.endpoint, options.keys, options),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(PUSH_TTL_SECONDS),
        Urgency: "normal",
        Topic: topicOf(payload.tag),
      },
      body,
    });
  } catch {
    // Keys a browser would never send: nothing will make this one work.
    return { kind: "refused", status: 0 };
  }
  let response: Response;
  try {
    response = await fetch(request);
  } catch {
    return { kind: "retry" };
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
