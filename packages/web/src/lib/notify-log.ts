// The notification log in plain words, as `showby notify log` means it.
import type { PushLogEntry } from "@showby/protocol";

export type LogLine = {
  /** When, in local time, with the date when it is not today. */
  when: string;
  /** What happened and why, such as "Not sent: Showby was open and in use on Chrome on Linux". */
  headline: string;
  /** What the message was about, and what the push service said. */
  detail: string;
  /** Sent, or not: a line that was not sent is as plain as one that was. */
  sent: boolean;
  /** A failure, shown in the danger colour. */
  failed: boolean;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "14:03", or "Nov 27, 14:03" when not today, or "Dec 30 2025, 14:03" in another year. */
export function localTime(iso: string, now: number = Date.now()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date(now);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (at.toDateString() === today.toDateString()) return time;
  const year = at.getFullYear() === today.getFullYear() ? "" : ` ${at.getFullYear()}`;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}${year}, ${time}`;
}

/** What the message was about, such as "3 asks waiting". */
function about(entry: PushLogEntry): string {
  const n = entry.asks;
  if (entry.kind === "test") return "a test";
  if (entry.kind === "opinion") return n && n > 1 ? `${n} friends' views` : "a friend's view";
  if (entry.kind === "held") {
    return n && n > 1 ? `${n} asks held for a second look` : "an ask held for a second look";
  }
  return n && n > 1 ? `${n} asks waiting` : "an ask waiting";
}

/** What the push service said, such as "fcm.googleapis.com said 503". */
function said(entry: PushLogEntry): string {
  const who = entry.service || "the push service";
  if (entry.status) {
    const gone = entry.status === 404 || entry.status === 410;
    return `${who} said ${entry.status}${gone ? ", this device's notifications have ended" : ""}`;
  }
  if (entry.error) return `could not reach ${who} (${entry.error})`;
  return `could not reach ${who}`;
}

/** One entry as the page shows it. `gapMinutes` is the quiet gap, when known. */
export function logLine(
  entry: PushLogEntry,
  now: number = Date.now(),
  gapMinutes?: number,
): LogLine {
  const when = localTime(entry.at, now);
  const what = about(entry);
  const to = entry.device ? ` to ${entry.device.label || "a device"}` : "";
  const tried = entry.attempt && entry.attempt > 1 ? `, try ${entry.attempt}` : "";
  const next = entry.next ? localTime(entry.next, now) : "";
  const took = entry.ms !== undefined ? ` in ${entry.ms} ms` : "";
  const line = (headline: string, detail: string, sent = false, failed = false): LogLine => ({
    when,
    headline,
    detail,
    sent,
    failed,
  });
  switch (entry.outcome) {
    case "sent": {
      const service = entry.service || "the push service";
      return line(`Sent${to}`, `${what}${tried}; ${service} took it${took}`, true);
    }
    case "failed": {
      const again = next
        ? `; trying again at ${next}`
        : entry.kind === "test"
          ? ""
          : "; not trying again";
      return line(
        `Not sent${to}: ${said(entry)}${again}`,
        `${what}${tried}${entry.ms !== undefined ? `; it answered after ${entry.ms} ms` : ""}`,
        false,
        true,
      );
    }
    case "looking":
      return line(
        `Not sent: Showby was open and in use on ${entry.viewer || "a signed-in device"}`,
        `${what}${tried}; you could see ${entry.asks && entry.asks > 1 ? "them" : "it"} there`,
      );
    case "gap": {
      const gap = gapMinutes !== undefined ? `the ${gapMinutes} minute quiet gap` : "the quiet gap";
      return line(
        `Not sent yet: within ${gap}${next ? `; goes at ${next}` : ""}`,
        `${what}; unless it is answered first`,
      );
    }
    case "nothing": {
      if (entry.kind === "opinion") {
        return line(
          "Not sent: the ask was answered or the link ended before it went",
          `${what}${tried}; or the ask was taken back`,
        );
      }
      const which = entry.asks && entry.asks > 1 ? "the asks were" : "the ask was";
      return line(
        `Not sent: ${which} answered before it went`,
        `${what}${tried}; or it left the queue another way`,
      );
    }
    case "no_devices":
      return line(
        "Not sent: no device has notifications on for this",
        `${what}; turn them on with Turn on notifications on a device`,
      );
    case "off":
      if (entry.kind === "held") {
        return line(
          "Not sent: held asks do not notify",
          `${what}; turn on Notify about held asks under For every device`,
        );
      }
      return line(
        "Not sent: notifications are off for every device",
        `${what}; turn on Send notifications under For every device`,
      );
  }
}
