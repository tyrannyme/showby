import { describe, expect, test } from "bun:test";
import type { PushLogEntry } from "@showby/protocol";
import { localTime, logLine } from "./notify-log.ts";

// Local times, so the words do not depend on the machine's time zone.
const NOW = new Date(2026, 10, 29, 15, 0).getTime();
const at = (hours: number, minutes: number, day = 29) =>
  new Date(2026, 10, day, hours, minutes).toISOString();
const phone = { id: 2, label: "Safari on iPhone" };
const entry = (fields: Partial<PushLogEntry>): PushLogEntry => ({
  id: 1,
  at: at(14, 3),
  kind: "queue",
  outcome: "sent",
  ...fields,
});

describe("the notification log in plain words", () => {
  test("a sent notification names the device, the push service, and the try when it was not the first", () => {
    const line = logLine(
      entry({
        device: phone,
        attempt: 1,
        service: "web.push.apple.com",
        status: 201,
        ms: 312,
        asks: 3,
      }),
      NOW,
    );
    expect(line).toMatchObject({ when: "14:03", headline: "Sent to Safari on iPhone", sent: true });
    expect(line.detail).toBe("3 asks waiting; web.push.apple.com took it in 312 ms");
    const retry = logLine(
      entry({ device: phone, attempt: 2, status: 201, service: "fcm.googleapis.com" }),
      NOW,
    );
    expect(retry.detail).toBe("an ask waiting, try 2; fcm.googleapis.com took it");
  });

  test("a failure says what the push service said, or the error, and whether it tries again", () => {
    const line = logLine(
      entry({
        outcome: "failed",
        device: phone,
        attempt: 1,
        service: "fcm.googleapis.com",
        status: 503,
        ms: 812,
        asks: 1,
        next: at(14, 4),
      }),
      NOW,
    );
    expect(line.headline).toBe(
      "Not sent to Safari on iPhone: fcm.googleapis.com said 503; trying again at 14:04",
    );
    expect(line).toMatchObject({
      sent: false,
      failed: true,
      detail: "an ask waiting; it answered after 812 ms",
    });
    const last = logLine(
      entry({ outcome: "failed", device: phone, attempt: 5, error: "no answer in 15 s" }),
      NOW,
    );
    expect(last.headline).toBe(
      "Not sent to Safari on iPhone: could not reach the push service (no answer in 15 s); not trying again",
    );
    expect(last.detail).toBe("an ask waiting, try 5");
  });

  test("held back: the device in use, the quiet gap, or the ask answered before it went", () => {
    const line = logLine(entry({ outcome: "looking", asks: 2, viewer: "Chrome on Linux" }), NOW);
    expect(line.headline).toBe("Not sent: Showby was open and in use on Chrome on Linux");
    expect(line.detail).toBe("2 asks waiting; you could see them there");
    expect(line.sent).toBe(false);
    expect(line.failed).toBe(false);
    // An older line, from before devices were named.
    expect(logLine(entry({ outcome: "looking", asks: 1 }), NOW).headline).toBe(
      "Not sent: Showby was open and in use on a signed-in device",
    );
    const gap = logLine(entry({ outcome: "gap", asks: 1, next: at(14, 8) }), NOW, 5);
    expect(gap.headline).toBe("Not sent yet: within the 5 minute quiet gap; goes at 14:08");
    expect(logLine(entry({ outcome: "gap" }), NOW).headline).toBe(
      "Not sent yet: within the quiet gap",
    );
    expect(logLine(entry({ outcome: "nothing", asks: 1 }), NOW).headline).toBe(
      "Not sent: the ask was answered before it went",
    );
    expect(logLine(entry({ outcome: "nothing", asks: 3 }), NOW).headline).toBe(
      "Not sent: the asks were answered before it went",
    );
  });

  test("no device on, held asks off and everything off each say so", () => {
    const line = logLine(entry({ outcome: "no_devices", kind: "held", asks: 1 }), NOW);
    expect(line.headline).toBe("Not sent: no device has notifications on for this");
    expect(line.detail).toBe(
      "an ask held for a second look; turn them on with Turn on notifications on a device",
    );
    const heldOff = logLine(entry({ outcome: "off", kind: "held" }), NOW);
    expect(heldOff.headline).toBe("Not sent: held asks do not notify");
    const allOff = logLine(entry({ outcome: "off" }), NOW);
    expect(allOff.headline).toBe("Not sent: notifications are off for every device");
    expect(allOff.detail).toContain("Send notifications");
  });

  test("a friend's view says so, and why one was not sent", () => {
    const sent = logLine(entry({ kind: "opinion", device: phone, status: 201, asks: 2 }), NOW);
    expect(sent.detail).toBe("2 friends' views; the push service took it");
    const late = logLine(entry({ kind: "opinion", outcome: "nothing", asks: 1 }), NOW);
    expect(late).toMatchObject({
      headline: "Not sent: the ask was answered or the link ended before it went",
      detail: "a friend's view; or the ask was taken back",
    });
    const off = logLine(entry({ kind: "opinion", outcome: "off", asks: 1 }), NOW);
    expect(off.headline).toBe("Not sent: notifications are off for every device");
  });

  test("times are local, with the date when not today and the year when not this one", () => {
    expect(localTime(at(9, 5), NOW)).toBe("09:05");
    expect(localTime(at(23, 59, 27), NOW)).toBe("Nov 27, 23:59");
    expect(localTime(new Date(2025, 11, 30, 8, 0).toISOString(), NOW)).toBe("Dec 30 2025, 08:00");
  });
});
