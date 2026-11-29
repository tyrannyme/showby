import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SETTINGS,
  ShowbyError,
  type PushDevice,
  type PushLogEntry,
  type Settings,
} from "@showby/protocol";
import { fakeClient, harness } from "./helpers.ts";

function notifyClient(devices: PushDevice[] = [], tested = { sent: true, devices: 2 }) {
  let settings: Settings = { ...DEFAULT_SETTINGS };
  const client = fakeClient({
    getSettings: () => settings,
    putSettings: (change: Partial<Settings>) => {
      settings = { ...settings, ...change };
      return settings;
    },
    listPushDevices: () => ({ devices }),
    testPush: () => tested,
  });
  return { client, settings: () => settings };
}

describe("showby notify", () => {
  test("N1: prints the settings and each device, with the ones that are gone", async () => {
    const s = notifyClient([
      { id: 1, label: "Phone", scopes: ["answer", "review"], createdAt: "2026-11-28T09:00:00Z" },
      { id: 2, label: "Old laptop", scopes: ["answer"], createdAt: "x", failed: true },
    ]);
    const h = harness(s.client);
    expect(await h.run(["notify"])).toBe(0);
    expect(h.out()).toContain("notifications are on, at most one of each kind every 5 min");
    expect(h.out()).toContain("Phone  (told about answer, review)");
    expect(h.out()).toContain("Old laptop  (gone: subscribe again from that device)");
  });

  test("N2: on, off and gap change only the notify settings", async () => {
    const s = notifyClient();
    expect(await harness(s.client).run(["notify", "off"])).toBe(0);
    expect(s.settings().notify).toEqual({ enabled: false, minGapMinutes: 5 });
    expect(await harness(s.client).run(["notify", "gap", "15"])).toBe(0);
    expect(s.settings().notify).toEqual({ enabled: false, minGapMinutes: 15 });
    expect(await harness(s.client).run(["notify", "on"])).toBe(0);
    expect(s.settings().notify.enabled).toBe(true);
    const bad = harness(s.client);
    expect(await bad.run(["notify", "gap", "2000"])).toBe(1);
    expect(bad.err()).toContain("0 to 1440");
  });

  test("N1: test sends to every device and says how many took it", async () => {
    const s = notifyClient();
    const h = harness(s.client);
    expect(await h.run(["notify", "test"])).toBe(0);
    expect(h.out()).toContain("a test went to 2 devices");
    expect(s.client.calls.find((c) => c.method === "testPush")?.args).toEqual([{}]);
    const none = harness(notifyClient([], { sent: false, devices: 0 }).client);
    expect(await none.run(["notify", "test"])).toBe(1);
  });

  test("turning notifications off without admin is refused in plain words", async () => {
    const client = fakeClient({
      getSettings: () => {
        throw new ShowbyError("forbidden", "needs admin");
      },
    });
    const h = harness(client);
    expect(await h.run(["notify", "off"])).toBe(2);
    expect(h.err()).toContain('needs a token with the "admin" scope');
  });
});

describe("showby notify log", () => {
  test("N1: prints the log newest first, one plain line each, saying why any was not sent", async () => {
    const entries: PushLogEntry[] = [
      {
        id: 6,
        at: "2026-11-29T04:16:04.120Z",
        kind: "queue",
        outcome: "sent",
        device: { id: 1, label: "Phone" },
        attempt: 1,
        service: "fcm.googleapis.com",
        status: 201,
        ms: 312,
        asks: 1,
      },
      {
        id: 5,
        at: "2026-11-29T04:13:37.000Z",
        kind: "queue",
        outcome: "nothing",
        attempt: 3,
        asks: 0,
      },
      {
        id: 4,
        at: "2026-11-29T04:11:37.000Z",
        kind: "queue",
        outcome: "failed",
        device: { id: 1, label: "Phone" },
        attempt: 2,
        service: "fcm.googleapis.com",
        error: "no answer in 15 s",
        ms: 15000,
        next: "2026-11-29T04:13:37.000Z",
      },
      {
        id: 3,
        at: "2026-11-29T04:09:00.000Z",
        kind: "queue",
        outcome: "gap",
        asks: 2,
        next: "2026-11-29T04:10:00.000Z",
      },
      { id: 2, at: "2026-11-29T04:08:00.000Z", kind: "held", outcome: "looking", asks: 1 },
      { id: 1, at: "2026-11-29T04:07:00.000Z", kind: "queue", outcome: "no_devices", asks: 1 },
    ];
    const h = harness(fakeClient({ pushLog: () => ({ entries }) }));
    expect(await h.run(["notify", "log"])).toBe(0);
    expect(h.out().trim().split("\n")).toEqual([
      "2026-11-29 04:16:04Z  sent asks waiting to Phone (#1): fcm.googleapis.com said 201 in 312 ms",
      "2026-11-29 04:13:37Z  not sent asks waiting, try 3: the asks it was about were answered or left before it went",
      "2026-11-29 04:11:37Z  NOT sent asks waiting to Phone (#1), try 2: fcm.googleapis.com: no answer in 15 s; trying again at 04:13:37Z",
      "2026-11-29 04:09:00Z  not yet asks waiting: inside the gap since the last one; goes at 04:10:00Z",
      "2026-11-29 04:08:00Z  not sent held asks: the page was open, so the person could see them",
      "2026-11-29 04:07:00Z  not sent asks waiting: no device is told about these; turn notifications on from the page",
    ]);
  });

  test("N1: without admin it is refused in plain words", async () => {
    const client = fakeClient({
      pushLog: () => {
        throw new ShowbyError("forbidden", "needs admin");
      },
    });
    const h = harness(client);
    expect(await h.run(["notify", "log"])).not.toBe(0);
    expect(h.err()).toContain("showby notify log reads the notification log");
  });
});
