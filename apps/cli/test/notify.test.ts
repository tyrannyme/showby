import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS, ShowbyError, type PushDevice, type Settings } from "@showby/protocol";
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
