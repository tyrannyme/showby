import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SETTINGS,
  ShowbyError,
  type Looker,
  type PushDevice,
  type PushLogEntry,
  type Settings,
  type SettingsChange,
} from "@showby/protocol";
import { fakeClient, harness } from "./helpers.ts";

function notifyClient(
  devices: PushDevice[] = [],
  tested = { sent: true, devices: 2 },
  looking?: Looker[],
) {
  let settings: Settings = { ...DEFAULT_SETTINGS };
  const client = fakeClient({
    getSettings: () => settings,
    putSettings: (change: SettingsChange) => {
      settings = { ...settings, notify: { ...settings.notify, ...change.notify } };
      return settings;
    },
    listPushDevices: () => ({ devices, looking }),
    testPush: () => tested,
  });
  return { client, settings: () => settings };
}

describe("showby notify", () => {
  test("prints the settings and each device, the ones that are gone, and the ones in use now", async () => {
    const s = notifyClient([
      { id: 1, label: "Phone", scopes: ["answer", "review"], createdAt: "2026-11-28T09:00:00Z" },
      { id: 2, label: "Old laptop", scopes: ["answer"], createdAt: "x", failed: true },
    ]);
    const h = harness(s.client);
    expect(await h.run(["notify"])).toBe(0);
    expect(h.out()).toContain("notifications are on, at most one of each kind every 5 min");
    expect(h.out()).toContain("Phone  (told about answer, review)");
    expect(h.out()).toContain("Old laptop  (gone: subscribe again from that device)");

    // Which devices are in use right now, holding notifications back.
    const quiet = harness(notifyClient([], undefined, []).client);
    expect(await quiet.run(["notify"])).toBe(0);
    expect(quiet.out()).toContain("nobody is using Showby right now, so arrivals notify");

    const busy = harness(
      notifyClient([], undefined, [{ label: "Chrome on Linux", scopes: ["answer", "review"] }])
        .client,
    );
    expect(await busy.run(["notify"])).toBe(0);
    expect(busy.out()).toContain(
      "in use now on Chrome on Linux, looking at answer, review: nothing of that kind is sent",
    );
    const json = harness(
      notifyClient([], undefined, [{ label: "Chrome on Linux", scopes: ["answer"] }]).client,
    );
    expect(await json.run(["notify", "--json"])).toBe(0);
    expect(JSON.parse(json.out()).looking).toEqual([
      { label: "Chrome on Linux", scopes: ["answer"] },
    ]);
  });

  test("on, off, gap and held change only the notify settings", async () => {
    const s = notifyClient();
    expect(await harness(s.client).run(["notify", "off"])).toBe(0);
    expect(s.settings().notify).toEqual({ enabled: false, minGapMinutes: 5, held: true });
    expect(await harness(s.client).run(["notify", "gap", "15"])).toBe(0);
    expect(s.settings().notify).toEqual({ enabled: false, minGapMinutes: 15, held: true });
    expect(await harness(s.client).run(["notify", "on"])).toBe(0);
    expect(s.settings().notify.enabled).toBe(true);
    const bad = harness(s.client);
    expect(await bad.run(["notify", "gap", "2000"])).toBe(1);
    expect(bad.err()).toContain("0 to 1440");

    const off = harness(s.client);
    expect(await off.run(["notify", "held", "off"])).toBe(0);
    expect(off.out()).toContain("no longer notify");
    expect(s.settings().notify).toEqual({ enabled: true, minGapMinutes: 15, held: false });
    const shown = harness(s.client);
    expect(await shown.run(["notify"])).toBe(0);
    expect(shown.out()).toContain("held asks do not notify");
    expect(await harness(s.client).run(["notify", "held", "on"])).toBe(0);
    expect(s.settings().notify.held).toBe(true);
    expect(await harness(s.client).run(["notify", "held", "maybe"])).toBe(1);
    // Only the notify keys that changed are sent.
    expect(s.client.calls.filter((c) => c.method === "putSettings").map((c) => c.args[0])).toEqual([
      { notify: { enabled: false } },
      { notify: { minGapMinutes: 15 } },
      { notify: { enabled: true } },
      { notify: { held: false } },
      { notify: { held: true } },
    ]);
  });

  test("test sends to every device and says how many took it", async () => {
    const s = notifyClient();
    const h = harness(s.client);
    expect(await h.run(["notify", "test"])).toBe(0);
    expect(h.out()).toContain("a test went to 2 devices");
    expect(s.client.calls.find((c) => c.method === "testPush")?.args).toEqual([{}]);
    const none = harness(notifyClient([], { sent: false, devices: 0 }).client);
    expect(await none.run(["notify", "test"])).toBe(1);
  });
});

describe("showby notify log", () => {
  test("prints the log newest first, one plain line each, saying why any was not sent", async () => {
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
        id: 7,
        at: "2026-11-29T04:15:00.000Z",
        kind: "opinion",
        outcome: "nothing",
        attempt: 2,
        asks: 1,
      },
      {
        id: 6,
        at: "2026-11-29T04:14:00.000Z",
        kind: "opinion",
        outcome: "sent",
        device: { id: 1, label: "Phone" },
        attempt: 1,
        service: "fcm.googleapis.com",
        status: 201,
        ms: 80,
        asks: 2,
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
      {
        id: 2,
        at: "2026-11-29T04:08:00.000Z",
        kind: "held",
        outcome: "looking",
        asks: 1,
        viewer: "Chrome on Linux",
      },
      { id: 1, at: "2026-11-29T04:07:00.000Z", kind: "queue", outcome: "no_devices", asks: 1 },
    ];
    const h = harness(fakeClient({ pushLog: () => ({ entries }) }));
    expect(await h.run(["notify", "log"])).toBe(0);
    expect(h.out().trim().split("\n")).toEqual([
      "2026-11-29 04:16:04Z  sent asks waiting to Phone (#1): fcm.googleapis.com said 201 in 312 ms",
      "2026-11-29 04:15:00Z  not sent friends' views, try 2: the asks were answered or the links ended before it went",
      "2026-11-29 04:14:00Z  sent friends' views to Phone (#1): fcm.googleapis.com said 201 in 80 ms",
      "2026-11-29 04:13:37Z  not sent asks waiting, try 3: the asks it was about were answered or left before it went",
      "2026-11-29 04:11:37Z  NOT sent asks waiting to Phone (#1), try 2: fcm.googleapis.com: no answer in 15 s; trying again at 04:13:37Z",
      "2026-11-29 04:09:00Z  not yet asks waiting: inside the gap since the last one; goes at 04:10:00Z",
      "2026-11-29 04:08:00Z  not sent held asks: Showby was open and in use on Chrome on Linux",
      "2026-11-29 04:07:00Z  not sent asks waiting: no device is told about these; turn notifications on from the page",
    ]);
  });

  test("a kind from a newer server reads as the server named it", async () => {
    const entry = { id: 1, at: "2026-11-29T04:07:00.000Z", outcome: "no_devices", asks: 1 };
    const entries = [
      { ...entry, kind: "digest" },
      { ...entry, kind: "constructor" },
    ] as unknown as PushLogEntry[];
    const h = harness(fakeClient({ pushLog: () => ({ entries }) }));
    expect(await h.run(["notify", "log"])).toBe(0);
    expect(h.out().trim().split("\n")).toEqual([
      "2026-11-29 04:07:00Z  not sent digest: no device is told about these; turn notifications on from the page",
      "2026-11-29 04:07:00Z  not sent constructor: no device is told about these; turn notifications on from the page",
    ]);
  });

  test("changing notifications or reading the log without admin is refused in plain words", async () => {
    const forbidden = () => {
      throw new ShowbyError("forbidden", "needs admin");
    };
    const client = fakeClient({ getSettings: forbidden, pushLog: forbidden });
    const h = harness(client);
    expect(await h.run(["notify", "off"])).toBe(2);
    expect(h.err()).toContain(
      'showby notify off changes the settings, so it needs a token with the "admin" scope',
    );
    expect(await h.run(["notify", "log"])).toBe(2);
    expect(h.err()).toContain("showby notify log reads the notification log");
  });
});
