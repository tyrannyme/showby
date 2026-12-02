import { describe, expect, test } from "bun:test";
import { OPERATIONS, permits, scopesOf, type Actor } from "@showby/protocol";
import { PERSON, VAPID_KEY } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

const subscription = (n: number) => ({
  endpoint: `https://push.example.net/send/${n}`,
  keys: { p256dh: `key-${n}`, auth: `auth-${n}` },
});

describe("an operation may need any one of several scopes", () => {
  test("N1: permits reads one scope, a list meaning any of them, and none", () => {
    expect(permits(null, [])).toBe(true);
    expect(permits("answer", ["answer"])).toBe(true);
    expect(permits("answer", ["review"])).toBe(false);
    expect(permits(["answer", "review"], ["review"])).toBe(true);
    expect(permits(["answer", "review"], ["ask", "watch"])).toBe(false);
    expect(scopesOf(OPERATIONS.subscribePush.scope)).toEqual(["answer", "review"]);
    expect(scopesOf(OPERATIONS.queue.scope)).toEqual(["answer"]);
    expect(scopesOf(OPERATIONS.me.scope)).toEqual([]);
  });

  test("N1: a refusal names every scope that would do", () => {
    const r = rig();
    const error = refusal(() => r.core.listPushDevices({ scopes: ["ask"] }, undefined));
    expect(error.code).toBe("forbidden");
    expect(error.message).toContain('"answer" or "review"');
  });
});

describe("push devices in the core", () => {
  test("N1: a device stores the caller's answer and review scopes, and subscribing again updates it", () => {
    const r = rig();
    const reviewer: Actor = { scopes: ["review", "watch"] };
    const device = r.core.subscribePush(reviewer, { ...subscription(1), label: "Tablet" });
    expect(device).toMatchObject({ label: "Tablet", scopes: ["review"], createdAt: r.now() });
    const again = r.core.subscribePush(PERSON, subscription(1));
    expect(again).toMatchObject({
      id: device.id,
      label: "A browser",
      scopes: ["answer", "review"],
    });
    expect(r.core.listPushDevices(reviewer, undefined).devices).toHaveLength(1);
  });

  test("N3: targets hold the scope and leave out devices that are gone", () => {
    const r = rig();
    const a = r.core.subscribePush({ scopes: ["answer"] }, subscription(1));
    const b = r.core.subscribePush({ scopes: ["review"] }, subscription(2));
    const c = r.core.subscribePush(PERSON, subscription(3));
    expect(r.core.pushTargets("answer").map((t) => t.id)).toEqual([a.id, c.id]);
    expect(r.core.pushTargets("review").map((t) => t.id)).toEqual([b.id, c.id]);
    r.core.recordPush(c.id, "gone");
    expect(r.core.pushTargets("review").map((t) => t.id)).toEqual([b.id]);
    expect(r.core.pushTarget(subscription(3).endpoint)?.failed).toBe(true);
    expect(r.core.testPush(PERSON, { endpoint: subscription(3).endpoint })).toEqual({
      sent: false,
    });
    r.core.recordPush(a.id, "sent");
    expect(r.core.listPushDevices(PERSON, undefined).devices[0]!.lastSentAt).toBe(r.now());
  });

  test("N1: pushKey gives only the public half of the stored pair", () => {
    const r = rig();
    expect(refusal(() => r.core.pushKey(PERSON, undefined)).code).toBe("internal");
    r.core.setPrivate(
      VAPID_KEY,
      JSON.stringify({ publicKey: "BPUB", privateJwk: { d: "secret" } }),
    );
    expect(r.core.pushKey({ scopes: ["answer"] }, undefined)).toEqual({ publicKey: "BPUB" });
    r.core.setPrivate(VAPID_KEY, null);
    expect(r.core.getPrivate(VAPID_KEY)).toBeNull();
  });

  test("the notify settings merge like the others", () => {
    const r = rig();
    expect(r.core.getSettings(PERSON, undefined).notify).toEqual({
      enabled: true,
      minGapMinutes: 5,
      held: true,
    });
    const saved = r.core.putSettings(PERSON, {
      notify: { enabled: false, minGapMinutes: 0, held: true },
    });
    expect(saved.notify).toEqual({ enabled: false, minGapMinutes: 0, held: true });
    expect(saved.windowSeconds).toBe(600);
  });

  test('nextSnoozeEnd is the earliest "not now" still running', () => {
    const r = rig();
    expect(r.core.nextSnoozeEnd()).toBeNull();
    const a = r.ask({ lane: "a" }).ask;
    const b = r.ask({ lane: "b" }).ask;
    r.core.answer(PERSON, { id: a.id, verdict: { kind: "not_now", minutes: 60 } });
    r.core.answer(PERSON, { id: b.id, verdict: { kind: "not_now", minutes: 10 } });
    expect(r.core.nextSnoozeEnd()).toBe("2026-11-28T09:10:00.000Z");
  });
});
