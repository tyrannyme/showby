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
  test("N1: a sent notification names the device and what the push service did", () => {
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
  });

  test("N1: a failure says what the push service said and when it tries again", () => {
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
  });

  test("N1: a last failure with no status says the error and that it stops", () => {
    const line = logLine(
      entry({ outcome: "failed", device: phone, attempt: 5, error: "no answer in 15 s" }),
      NOW,
    );
    expect(line.headline).toBe(
      "Not sent to Safari on iPhone: could not reach the push service (no answer in 15 s); not trying again",
    );
    expect(line.detail).toBe("an ask waiting, try 5");
  });

  test("N1: a retry that went through says which try it was", () => {
    const line = logLine(
      entry({ device: phone, attempt: 2, status: 201, service: "fcm.googleapis.com" }),
      NOW,
    );
    expect(line.detail).toBe("an ask waiting, try 2; fcm.googleapis.com took it");
  });

  test("N2: held back because the person was looking names the device in use", () => {
    const line = logLine(entry({ outcome: "looking", asks: 2, viewer: "Chrome on Linux" }), NOW);
    expect(line.headline).toBe("Not sent: Showby was open and in use on Chrome on Linux");
    expect(line.detail).toBe("2 asks waiting; you could see them there");
    expect(line.sent).toBe(false);
    expect(line.failed).toBe(false);
    // An older line, from before devices were named.
    expect(logLine(entry({ outcome: "looking", asks: 1 }), NOW).headline).toBe(
      "Not sent: Showby was open and in use on a signed-in device",
    );
  });

  test("N2: inside the quiet gap says how long the gap is and when it goes", () => {
    const line = logLine(entry({ outcome: "gap", asks: 1, next: at(14, 8) }), NOW, 5);
    expect(line.headline).toBe("Not sent yet: within the 5 minute quiet gap; goes at 14:08");
    expect(logLine(entry({ outcome: "gap" }), NOW).headline).toBe(
      "Not sent yet: within the quiet gap",
    );
  });

  test("N2: nothing left to say because the ask was answered before it went", () => {
    expect(logLine(entry({ outcome: "nothing", asks: 1 }), NOW).headline).toBe(
      "Not sent: the ask was answered before it went",
    );
    expect(logLine(entry({ outcome: "nothing", asks: 3 }), NOW).headline).toBe(
      "Not sent: the asks were answered before it went",
    );
  });

  test("N1: no device has notifications on, and how to turn them on", () => {
    const line = logLine(entry({ outcome: "no_devices", kind: "held", asks: 1 }), NOW);
    expect(line.headline).toBe("Not sent: no device has notifications on for this");
    expect(line.detail).toBe(
      "an ask held for a second look; turn them on with Turn on notifications on a device",
    );
  });

  test("N3: held asks turned off say so, not that everything is off", () => {
    const line = logLine(entry({ outcome: "off", kind: "held" }), NOW);
    expect(line.headline).toBe("Not sent: held asks do not notify");
  });

  test("N1: notifications are off for every device", () => {
    const line = logLine(entry({ outcome: "off" }), NOW);
    expect(line.headline).toBe("Not sent: notifications are off for every device");
    expect(line.detail).toContain("Send notifications");
  });

  test("times are local, with the date when not today and the year when not this one", () => {
    expect(localTime(at(9, 5), NOW)).toBe("09:05");
    expect(localTime(at(23, 59, 27), NOW)).toBe("Nov 27, 23:59");
    expect(localTime(new Date(2025, 11, 30, 8, 0).toISOString(), NOW)).toBe("Dec 30 2025, 08:00");
  });
});
