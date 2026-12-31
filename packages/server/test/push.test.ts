// Notifications end to end over the real core: the app decides when to send,
// encrypts, signs, and a fake push service decrypts what a browser would see.
import { describe, expect, test } from "bun:test";
import { createCore, type Core, type Sql } from "@showby/core";
import {
  badgeCount,
  createClient,
  type Scope,
  type ShowbyClient,
  ShowbyError,
} from "@showby/protocol";
import { createApp } from "../src/app.ts";
import type { AppDeps } from "../src/contract.ts";
import { appFetch, checkNotifierErrors, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { pushService } from "./push-fake.ts";
import { memorySql } from "./sqlite.ts";

const PAGE = "https://showby.example.org";

function rig(
  options: {
    sql?: Sql;
    clock?: { at: number };
    service?: ReturnType<typeof pushService>;
    timeoutMs?: number;
  } = {},
) {
  checkNotifierErrors();
  const sql = options.sql ?? memorySql();
  const clock = options.clock ?? { at: Date.parse("2026-11-28T09:00:00.000Z") };
  const now = () => new Date(clock.at);
  const core = createCore({ sql, now });
  core.migrate();
  const service = options.service ?? pushService();
  /** Which scopes a page in use shows, as a host would report it; `until` is when its presence lapses. */
  const watching = { answer: false, review: false, label: "Chrome on Linux", until: 0 };
  let scheduled = 0;
  /** The quick waits the notifier took before trying a new subscription again. */
  const waits: number[] = [];
  const deps: AppDeps = {
    core,
    blobs: {
      head: async () => null,
      put: async () => ({ size: 0 }),
      get: async () => null,
    },
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
    now,
    pushFetch: (request) => service.fetch(request),
    pushTimeoutMs: options.timeoutMs,
    pushWait: async (ms) => void waits.push(ms),
    lookers: () => {
      const scopes = (["answer", "review"] as const).filter((scope) => watching[scope]);
      if (scopes.length === 0) return [];
      return [{ label: watching.label, scopes, until: watching.until || clock.at + 75_000 }];
    },
    schedule: () => void scheduled++,
  };
  const app = createApp(deps);
  const fetcher = appFetch(app);
  const client = (token: string) => createClient({ baseUrl: PAGE, token, fetch: fetcher });
  const person = client(PERSON_TOKEN);
  let lanes = 0;

  return {
    sql,
    clock,
    core,
    app,
    service,
    watching,
    waits,
    person,
    client,
    /** How many times the app asked the host to look at nextTick. */
    get scheduled() {
      return scheduled;
    },
    /** Do what a host does when asked: run the tick while something is due now. */
    async settle() {
      for (let i = 0; i < 10; i++) {
        const due = app.nextTick();
        if (!due || due.getTime() > clock.at) return;
        await app.tick();
      }
    },
    advance(minutes: number) {
      clock.at += minutes * 60_000;
    },
    /** The person uses the page a second later, so what arrived before counts as seen there. */
    used(scopes: ("answer" | "review")[] = ["answer", "review"]) {
      clock.at += 1000;
      app.heard(scopes, { type: "here", idle: 0 });
    },
    async token(...scopes: Scope[]): Promise<ShowbyClient> {
      const { secret } = await person.createToken({ name: scopes.join("+"), scopes });
      return client(secret);
    },
    async ask(question = "Is the dot centred?", lane = `lane-${++lanes}`) {
      const blob = await sha256Hex(
        new TextEncoder().encode(`${lane}/${question}/${Math.random()}`),
      );
      core.registerBlob({ sha256: blob, size: 10, mime: "image/png" });
      // "intern/one" is the lane "one" of the project "intern".
      const slash = lane.indexOf("/");
      const { ask } = await person.ask({
        project: slash > 0 ? lane.slice(0, slash) : undefined,
        lane: slash > 0 ? lane.slice(slash + 1) : lane,
        question,
        thing: question,
        files: [{ name: "dot.png", blob }],
      });
      return ask;
    },
    async device(as: ShowbyClient = person, label?: string) {
      const subscription = await service.subscribe(label);
      const device = await as.subscribePush(subscription);
      return { ...subscription, device };
    },
  };
}

async function refused(work: Promise<unknown>): Promise<ShowbyError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ShowbyError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the operations", () => {
  test("answer or review is needed for the push operations; a device keeps its caller's scopes and an https endpoint on a public name; removing by id needs admin", async () => {
    {
      // an ask-only token can do none of the six push operations
      const r = rig();
      const agent = await r.token("ask");
      const sub = await r.service.subscribe();
      const calls = [
        () => agent.pushKey(),
        () => agent.subscribePush(sub),
        () => agent.unsubscribePush({ endpoint: sub.endpoint }),
        () => agent.listPushDevices(),
        () => agent.removePushDevice({ id: 1 }),
        () => agent.testPush({ endpoint: sub.endpoint }),
      ];
      for (const call of calls) expect((await refused(call())).code).toBe("forbidden");
    }
    {
      // answer or review is enough; the device keeps the caller's scopes; removing by id needs admin
      const r = rig();
      const reviewer = await r.token("review", "watch");
      const answerer = await r.token("answer");
      const { publicKey } = await reviewer.pushKey();
      expect(publicKey).toMatch(/^[\w-]{87}$/);
      expect((await answerer.pushKey()).publicKey).toBe(publicKey);

      const a = await r.device(reviewer, "Tablet");
      expect(a.device).toMatchObject({ label: "Tablet", scopes: ["review"] });
      const b = await r.device(answerer);
      expect(b.device.scopes).toEqual(["answer"]);
      expect((await r.device()).device.scopes).toEqual(["answer", "review"]);

      // Subscribing again with the same endpoint updates, it does not add.
      const again = await answerer.subscribePush({ ...b, label: "Phone" });
      expect(again.id).toBe(b.device.id);
      expect((await reviewer.listPushDevices()).devices.map((d) => d.label)).toEqual([
        "Tablet",
        "Phone",
        "A browser",
      ]);

      expect((await refused(answerer.removePushDevice({ id: a.device.id }))).code).toBe(
        "forbidden",
      );
      expect(await r.person.removePushDevice({ id: a.device.id })).toEqual({ removed: true });
      expect(await answerer.unsubscribePush({ endpoint: b.endpoint })).toEqual({ removed: true });
      expect(await answerer.unsubscribePush({ endpoint: b.endpoint })).toEqual({ removed: false });
      expect((await r.person.listPushDevices()).devices).toHaveLength(1);
    }
    {
      // an endpoint that is not https on a public name is refused
      const r = rig();
      const sub = await r.service.subscribe();
      for (const endpoint of [
        "http://push.example.net/x",
        "https://localhost/x",
        "https://127.0.0.1/x",
        "https://[::1]/x",
      ]) {
        expect((await refused(r.person.subscribePush({ ...sub, endpoint }))).code).toBe("invalid");
      }
    }
  });

  test("testPush sends a test to that one device, with VAPID for its origin and the page as sub", async () => {
    const r = rig();
    const one = await r.device();
    const other = await r.device();
    expect(await r.person.testPush({ endpoint: one.endpoint })).toEqual({ sent: true });
    expect(r.service.received).toHaveLength(1);
    const [message] = r.service.received;
    expect(message!.endpoint).toBe(one.endpoint);
    expect(message!.payload).toMatchObject({ kind: "test", url: "/", waiting: 0 });
    expect(message!.claims).toMatchObject({ aud: "https://push.example.net", sub: PAGE });
    expect(message!.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: expect.stringMatching(/^\d+$/),
      urgency: "high",
      topic: "showby-test",
    });
    expect(r.service.to(other.endpoint)).toHaveLength(0);
    expect((await r.person.listPushDevices()).devices[0]!.lastSentAt).toBeDefined();
    expect(
      (await refused(r.person.testPush({ endpoint: "https://push.example.net/nope" }))).code,
    ).toBe("not_found");

    // With no endpoint, every device that is not gone gets one.
    r.service.answer(other.endpoint, 410, 410, 410, 410);
    expect(await r.person.testPush({})).toEqual({ sent: true, devices: 1 });
    expect(await r.person.testPush()).toEqual({ sent: true, devices: 1 });
    expect(r.service.to(one.endpoint)).toHaveLength(3);
  });
});

describe("when to send", () => {
  test("quick asks send their own message, opening the quick page, and count on the badge", async () => {
    const r = rig();
    const { endpoint } = await r.device();
    await r.person.ask({ lane: "one", kind: "quick", question: "Ship it?", files: [] });
    await r.settle();
    expect(r.service.to(endpoint).map((m) => m.payload)).toEqual([
      expect.objectContaining({
        kind: "quick",
        title: "A quick ask is waiting",
        body: "Ship it?",
        url: "/quick",
        tag: "showby-quick",
        waiting: 1,
      }),
    ]);
  });

  test("a burst sends one message and the rest when the gap ends; an ask that left is not announced, and one that comes back notifies again", async () => {
    {
      // a burst of five asks sends one message, and the rest go together when the gap ends
      const r = rig();
      const { endpoint } = await r.device();
      // The host sends the first at once; the other four arrive during the gap.
      for (let i = 1; i <= 5; i++) {
        await r.ask(`Question ${i}?`);
        await r.settle();
      }
      expect(r.service.to(endpoint)).toHaveLength(1);
      expect(r.service.received[0]!.payload).toMatchObject({
        kind: "queue",
        url: "/",
        tag: "showby-queue",
      });
      expect(r.service.received[0]!.headers.topic).toBe("showby-queue");

      // The four that came during the gap are not lost: they wait for its end.
      const due = r.app.nextTick();
      expect(due?.toISOString()).toBe("2026-11-28T09:05:00.000Z");
      r.advance(5);
      await r.app.tick();
      expect(r.service.to(endpoint)).toHaveLength(2);
      expect(r.service.received[1]!.payload).toMatchObject({
        title: "5 asks are waiting",
        body: "Question 1?",
        waiting: 5,
      });
      expect(r.app.nextTick()).toBeNull();
      await r.app.tick();
      expect(r.service.received).toHaveLength(2);
    }
    {
      // when the window empties because the person answered, the next arrival notifies again
      const r = rig();
      await r.device();
      const first = await r.ask();
      await r.settle();
      await r.person.answer({ id: first.id, verdict: { kind: "none" } });
      r.advance(6);
      await r.ask("Next?");
      await r.settle();
      expect(r.service.received.map((m) => m.payload.title)).toEqual([
        "An ask is waiting",
        "An ask is waiting",
      ]);
      expect(r.service.received[1]!.payload.body).toBe("Next?");
    }
    {
      // an ask answered during the gap is not announced when the gap ends
      const r = rig();
      await r.device();
      await r.ask();
      await r.settle();
      r.advance(1);
      const second = await r.ask("Gone soon?");
      await r.settle();
      await r.person.answer({ id: second.id, verdict: { kind: "none" } });
      r.advance(5);
      await r.app.tick();
      expect(r.service.received).toHaveLength(1);
    }
  });

  test("nothing goes while someone is looking at that kind, and what they saw is not sent later", async () => {
    {
      // nothing while the person is looking, and what they saw is not sent later
      const r = rig();
      const { endpoint } = await r.device();
      r.watching.answer = true;
      await r.ask();
      await r.ask();
      await r.settle();
      expect(r.service.received).toHaveLength(0);

      r.used();
      r.watching.answer = false;
      r.advance(10);
      await r.app.tick();
      expect(r.service.received).toHaveLength(0);

      await r.ask("A new one?");
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
      expect(r.service.received[0]!.payload.title).toBe("3 asks are waiting");
    }
    {
      // after the page lets go of its socket, the next arrival notifies, still subject to the gap
      const r = rig();
      const { endpoint } = await r.device();
      await r.ask("Before?");
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);

      // The page opens at 09:01 and the person sees two more arrive.
      r.advance(1);
      r.watching.answer = true;
      await r.ask("Seen one?");
      await r.ask("Seen two?");
      await r.settle();
      // Put away at 09:02: its socket closes. What they saw is not sent later.
      r.used();
      r.advance(1);
      r.watching.answer = false;
      r.app.lookingChanged();
      expect(r.app.nextTick()).toBeNull();
      r.advance(10);
      await r.app.tick();
      expect(r.service.to(endpoint)).toHaveLength(1);

      // A new arrival notifies at once: the gap counts from the last message sent.
      await r.ask("After?");
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(2);
      expect(r.service.received[1]!.payload.title).toBe("4 asks are waiting");

      // Looking for a moment does not reset the gap: one more, a minute later, waits for it.
      r.advance(1);
      r.watching.answer = true;
      await r.app.tick();
      r.watching.answer = false;
      await r.ask("Later?");
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(2);
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:17:01.000Z");
      r.advance(4);
      await r.app.tick();
      expect(r.service.to(endpoint)).toHaveLength(3);
    }
    {
      // nothing for held asks while a reviewer is looking
      const r = rig();
      await r.person.putSettings({ heldLanes: ["intern/*"] });
      await r.device(await r.token("review"));
      r.watching.review = true;
      await r.ask("Held?", "intern/one");
      await r.settle();
      expect(r.service.received).toHaveLength(0);
    }
  });

  test("a snooze expiring during delivery still schedules a push at the end of the gap", async () => {
    const r = rig();
    const later = await r.ask("Later?");
    await r.person.answer({ id: later.id, verdict: { kind: "not_now", minutes: 1 } });
    await r.device();
    await r.ask("Now?");
    const send = r.service.fetch;
    r.service.fetch = async (request) => {
      r.advance(1);
      return send(request);
    };
    await r.app.tick();
    expect(r.service.received).toHaveLength(1);
    expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:05:00.000Z");
    r.advance(4);
    await r.app.tick();
    expect(r.service.received.at(-1)?.payload.title).toBe("2 asks are waiting");
    expect(r.app.nextTick()).toBeNull();
  });

  test('an ask back from "not now" notifies at the time nextTick named, sharing the one alarm with a retry', async () => {
    {
      // an ask back from "not now" notifies on the tick, at the time nextTick named
      const r = rig();
      await r.device();
      const ask = await r.ask();
      await r.settle();
      await r.person.answer({ id: ask.id, verdict: { kind: "not_now", minutes: 30 } });
      await r.settle();
      // The ask left the window. At 0 nothing is sent: a phone shows every push, and the page
      // closes what is shown when it opens.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:00:15.000Z");
      r.clock.at += 15_000;
      await r.app.tick();
      expect(r.service.received).toHaveLength(1);
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:30:00.000Z");
      r.advance(30);
      await r.app.tick();
      expect(r.service.received).toHaveLength(2);
      expect(r.app.nextTick()).toBeNull();
    }
    {
      // a retry and the end of a "not now" share the one alarm, and neither is lost
      const r = rig();
      const { endpoint } = await r.device();
      const later = await r.ask("Later?", "a");
      await r.settle();
      await r.person.answer({ id: later.id, verdict: { kind: "not_now", minutes: 3 } });
      r.advance(6);
      r.service.answer(endpoint, 503);
      await r.ask("Now?", "b");
      await r.settle();
      // "Later?" came back at 09:03 and is in the window; the send at 09:06 failed.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:07:00.000Z");
      const again = (await r.person.queue()).window.find((a) => a.question === "Later?")!;
      await r.person.answer({ id: again.id, verdict: { kind: "not_now", minutes: 4 } });
      // Setting the snooze (09:10) does not push the retry (09:07) back.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:07:00.000Z");
      r.advance(1);
      await r.app.tick();
      expect(r.service.to(endpoint).map((m) => m.payload.body)).toEqual(["Later?", "Now?"]);
      // Serving the retry did not lose the snooze's end.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:10:00.000Z");
      r.advance(3);
      await r.app.tick();
      // Back during the gap since 09:06: it goes when the gap ends, at 09:11.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:11:00.000Z");
      r.advance(1);
      await r.app.tick();
      expect(r.service.to(endpoint).at(-1)!.payload.title).toBe("2 asks are waiting");
    }
  });

  test("nothing goes while notifications are off, and no held ask while held asks are off", async () => {
    {
      // nothing at all while notifications are off
      const r = rig();
      await r.device();
      await r.person.putSettings({ notify: { enabled: false, minGapMinutes: 5, held: true } });
      await r.ask();
      await r.settle();
      r.advance(10);
      await r.app.tick();
      expect(r.service.received).toHaveLength(0);
      expect((await r.person.getSettings()).notify).toEqual({
        enabled: false,
        minGapMinutes: 5,
        held: true,
      });
    }
    {
      // with held asks turned off, a held ask notifies nobody and an ask to answer still does
      const r = rig();
      await r.person.putSettings({
        heldLanes: ["intern/*"],
        notify: { enabled: true, minGapMinutes: 0, held: false },
      });
      const device = await r.device();
      await r.ask("Ready for the person?", "intern/one");
      await r.settle();
      r.advance(10);
      await r.app.tick();
      expect(r.service.to(device.endpoint)).toHaveLength(0);
      expect((await r.person.pushLog({})).entries.map((e) => [e.kind, e.outcome])).toContainEqual([
        "held",
        "off",
      ]);

      await r.ask("For the person?", "main");
      await r.settle();
      expect(r.service.to(device.endpoint).map((m) => m.payload.kind)).toEqual(["queue"]);
    }
  });

  test("held asks go only to review devices and asks to answer only to answer devices, each with the badge the open page shows", async () => {
    {
      // held asks go only to review devices, and asks to answer only to answer devices
      const r = rig();
      await r.person.putSettings({ heldLanes: ["intern/*"] });
      const reviewer = await r.device(await r.token("review"));
      const answerer = await r.device(await r.token("answer"));
      await r.ask("Ready for the person?", "intern/one");
      await r.settle();
      expect(r.service.to(answerer.endpoint)).toHaveLength(0);
      expect(r.service.to(reviewer.endpoint).map((m) => m.payload)).toEqual([
        {
          kind: "held",
          title: "intern: an ask is held for a second look",
          body: "intern/one: Ready for the person?",
          url: "/review",
          waiting: 1,
          tag: "showby-held",
        },
      ]);

      await r.ask("For the person?", "main");
      await r.settle();
      expect(r.service.to(answerer.endpoint)).toHaveLength(1);
      expect(r.service.to(reviewer.endpoint)).toHaveLength(1);
    }
    {
      // the badge a push sets counts as the open page does
      const r = rig();
      await r.person.putSettings({ heldLanes: ["intern/*"] });
      const answerer = await r.device(await r.token("answer"));
      const reviewer = await r.device(await r.token("review"));
      const both = await r.device();
      for (const question of ["One?", "Two?", "Three?"]) await r.ask(question, "main");
      await r.ask("Held one?", "intern/a");
      await r.ask("Held two?", "intern/b");
      await r.settle();
      // The message that went out first counted only what had arrived; ask for one now.
      await r.person.testPush({});

      const queue = await r.person.queue();
      const held = (await r.person.held()).asks.length;
      const page = (scopes: string[]) => badgeCount(scopes, { window: queue.window.length, held });
      expect(queue.window.length).toBe(3);
      expect(r.service.to(answerer.endpoint).at(-1)!.payload.waiting).toBe(page(["answer"])!);
      expect(r.service.to(answerer.endpoint).at(-1)!.payload.waiting).toBe(3);
      expect(r.service.to(reviewer.endpoint).at(-1)!.payload.waiting).toBe(page(["review"])!);
      expect(r.service.to(reviewer.endpoint).at(-1)!.payload.waiting).toBe(2);
      // A device that answers and reviews shows what the person's page shows.
      expect(r.service.to(both.endpoint).at(-1)!.payload.waiting).toBe(page(["answer", "review"])!);
      expect(r.service.to(both.endpoint).at(-1)!.payload.waiting).toBe(3);
    }
  });

  test("pause and focus decide which projects notify, and a title names a project only when it is the only one", async () => {
    {
      // a paused project's asks notify no one, and resuming it notifies, naming it
      const r = rig();
      const { endpoint } = await r.device();
      await r.ask("Walk A?", "game/walk");
      await r.settle();
      expect(r.service.to(endpoint).map((m) => m.payload.title)).toEqual([
        "game: an ask is waiting",
      ]);

      await r.person.setProject({ name: "game", paused: true });
      r.advance(10);
      await r.ask("Run B?", "game/run");
      await r.settle();
      await r.app.tick();
      // Pausing took its ask out of the window: at 0 nothing is sent.
      expect(r.service.to(endpoint).map((m) => m.payload.quiet ?? false)).toEqual([false]);
      expect(r.app.nextTick()).toBeNull();

      await r.person.setProject({ name: "game", paused: false });
      await r.settle();
      const last = r.service.to(endpoint).at(-1)!.payload;
      expect(r.service.to(endpoint)).toHaveLength(2);
      expect(last).toMatchObject({
        title: "game: 2 asks are waiting",
        body: "Walk A?",
      });
      expect(last.waiting).toBe(2);
    }
    {
      // with a focus, only the focused project's asks notify, and the badge leaves the rest out
      const r = rig();
      await r.ask("Tool first?", "tool/main");
      await r.person.setFocus({ project: "tool" });
      const { endpoint } = await r.device();
      await r.ask("Game?", "game/main");
      await r.settle();
      expect(r.service.received).toHaveLength(0);

      r.advance(10);
      await r.ask("Tool second?", "tool/side");
      await r.settle();
      const [message] = r.service.to(endpoint).map((m) => m.payload);
      expect(message).toMatchObject({
        title: "tool: 2 asks are waiting",
        body: "Tool first?",
      });
      // One message for the whole window; the game ask is held back by the focus.
      expect(message!.waiting).toBe(2);
      expect((await r.person.queue()).paused).toBe(1);
    }
    {
      // a window of several projects names none
      const r = rig();
      const { endpoint } = await r.device();
      await r.ask("Game?", "game/main");
      await r.settle();
      await r.ask("Tool?", "tool/main");
      await r.settle();
      r.advance(5);
      await r.app.tick();
      expect(r.service.to(endpoint).map((m) => m.payload.title)).toEqual([
        "game: an ask is waiting",
        "2 asks are waiting",
      ]);
    }
  });

  test("a service worker's own calls, with the page's Origin and the cookie, are accepted", async () => {
    const r = rig();
    const sub = await r.service.subscribe("A worker");
    const call = (name: string, body: unknown, cookie = `showby_session=${PERSON_TOKEN}`) =>
      r.app.fetch(
        new Request(`${PAGE}/api/${name}`, {
          method: "POST",
          headers: {
            origin: PAGE,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            cookie,
          },
          body: JSON.stringify(body),
        }),
      );
    expect((await call("pushKey", {})).status).toBe(200);
    expect((await call("subscribePush", sub)).status).toBe(200);
    expect((await call("unsubscribePush", { endpoint: sub.endpoint })).status).toBe(200);
    // With the cookie gone, a plain refusal the worker gives up on.
    const expired = await call("subscribePush", sub, "");
    expect(expired.status).toBe(401);
  });

  test("a 410 marks a device failed, after quick tries again for a brand-new subscription", async () => {
    {
      // a 410 marks the device failed and it is not used again
      const r = rig();
      const gone = await r.device();
      const fine = await r.device();
      r.service.answer(gone.endpoint, 410, 410, 410, 410);
      await r.ask();
      await r.settle();
      const devices = (await r.person.listPushDevices()).devices;
      expect(devices.find((d) => d.id === gone.device.id)?.failed).toBe(true);
      expect(devices.find((d) => d.id === fine.device.id)?.failed).toBeUndefined();
      expect(await r.person.testPush({ endpoint: gone.endpoint })).toEqual({ sent: false });

      r.advance(6);
      await r.ask("Again?");
      await r.settle();
      expect(r.service.to(fine.endpoint)).toHaveLength(2);
      expect(r.service.to(gone.endpoint)).toHaveLength(0);

      // Subscribing again brings it back.
      await r.person.subscribePush(gone);
      expect((await r.person.listPushDevices()).devices[0]!.failed).toBeUndefined();
    }
    {
      // a brand-new subscription's early 410 is tried again within seconds, so a test right after turning on arrives
      const r = rig();
      const fresh = await r.device();
      // FCM answers 410 for a few seconds after Chrome subscribes.
      r.service.answer(fresh.endpoint, 410, 410);
      expect(await r.person.testPush({ endpoint: fresh.endpoint })).toEqual({ sent: true });
      expect(r.waits).toEqual([2000, 4000]);
      expect((await r.person.listPushDevices()).devices[0]!.failed).toBeUndefined();
      const [sent] = (await r.person.pushLog()).entries;
      expect(sent).toMatchObject({ outcome: "sent", kind: "test" });

      // Once it has taken a message, a 410 is believed at once.
      r.service.answer(fresh.endpoint, 410);
      expect(await r.person.testPush({ endpoint: fresh.endpoint })).toEqual({ sent: false });
      expect(r.waits).toEqual([2000, 4000]);
      expect((await r.person.listPushDevices()).devices[0]!.failed).toBe(true);
    }
    {
      // a new subscription still gone after the quick tries is marked failed
      const r = rig();
      const dead = await r.device();
      r.service.answer(dead.endpoint, 410, 404, 410, 410);
      expect(await r.person.testPush({ endpoint: dead.endpoint })).toEqual({ sent: false });
      expect(r.waits).toEqual([2000, 4000, 8000]);
      expect((await r.person.listPushDevices()).devices[0]!.failed).toBe(true);
    }
  });

  test("a 429, a 5xx or no answer in time is tried again later, and holds back nothing after it", async () => {
    {
      // a 429 or 5xx is tried again later, not at once
      const r = rig();
      const busy = await r.device();
      r.service.answer(busy.endpoint, 503, 429);
      await r.ask();
      await r.settle();
      expect(r.service.to(busy.endpoint)).toHaveLength(0);
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:01:00.000Z");
      await r.app.tick();
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:01:00.000Z");
      r.advance(1);
      await r.app.tick();
      // The second answer was 429: wait twice as long.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:03:00.000Z");
      r.advance(2);
      await r.app.tick();
      expect(r.service.to(busy.endpoint)).toHaveLength(1);
      expect(r.app.nextTick()).toBeNull();
    }
    {
      // a push service that never answers is given up on in time, and holds back nothing after it
      const r = rig({ timeoutMs: 250 });
      const { endpoint } = await r.device();
      r.service.answer(endpoint, 0);
      const first = await r.ask("Hung?");
      await r.settle();
      const [failed] = (await r.person.pushLog()).entries;
      expect(failed).toMatchObject({ outcome: "failed", attempt: 1, error: "no answer in 0.25 s" });
      expect(failed!.next).toBe("2026-11-28T09:01:00.000Z");

      // The person answers it and a new ask comes after the gap: that one goes out at once.
      await r.person.answer({ id: first.id, verdict: { kind: "none" } });
      r.advance(6);
      await r.ask("Next?");
      await r.settle();
      expect(r.service.to(endpoint).map((m) => m.payload.body)).toEqual(["Next?"]);
    }
  });

  test("across restarts and retries a notification is neither repeated, lost nor stale", async () => {
    {
      // a restart neither repeats a notification nor loses one waiting for the gap
      const sql = memorySql();
      const clock = { at: Date.parse("2026-11-28T09:00:00.000Z") };
      const before = rig({ sql, clock });
      const { endpoint } = await before.device();
      await before.ask();
      await before.settle();
      before.advance(1);
      await before.ask("During the gap?");
      await before.settle();
      expect(before.service.to(endpoint)).toHaveLength(1);

      // A new server over the same data and clock, with a push service that
      // counts what it is sent.
      const after = rig({ sql, clock });
      const seen: string[] = [];
      const core: Core = after.core;
      const app = createApp({
        core,
        blobs: { head: async () => null, put: async () => ({ size: 0 }), get: async () => null },
        host: "cloudflare",
        version: "test",
        open: false,
        personToken: PERSON_TOKEN,
        now: () => new Date(clock.at),
        pushFetch: async (request) => {
          seen.push(request.url);
          return new Response(null, { status: 201 });
        },
      });
      await app.tick();
      expect(seen).toHaveLength(0);
      expect(app.nextTick()?.toISOString()).toBe("2026-11-28T09:05:00.000Z");
      clock.at = Date.parse("2026-11-28T09:05:00.000Z");
      await app.tick();
      expect(seen).toEqual([endpoint]);
    }
    {
      // at a host that restarts after the ask and again after a failed send, the notification still arrives on the retry, and is not stale
      const sql = memorySql();
      const clock = { at: Date.parse("2026-11-28T09:00:00.000Z") };
      const service = pushService();
      const first = rig({ sql, clock, service });
      const { endpoint } = await first.device();
      service.answer(endpoint, 503);
      await first.ask("Is the dot centred?");
      // The host goes away before anything runs after the response, as an
      // object that is restarted or idle might.

      // A fresh host over the same storage: its alarm fires and tries once; the push service is busy.
      const second = rig({ sql, clock, service });
      expect(second.app.nextTick()?.getTime()).toBe(clock.at);
      await second.app.tick();
      expect(service.received).toHaveLength(0);
      expect(second.app.nextTick()?.toISOString()).toBe("2026-11-28T09:01:00.000Z");

      // Restarted again before the retry; a second ask arrives during the gap.
      second.advance(0.5);
      const third = rig({ sql, clock, service });
      await third.ask("And the margin?", "other");
      await third.settle();
      expect(service.received).toHaveLength(0);
      third.advance(0.5);
      await third.app.tick();
      // The retry describes the window as it is now.
      expect(service.to(endpoint).map((m) => m.payload.title)).toEqual(["2 asks are waiting"]);
      expect(service.received[0]!.payload.waiting).toBe(2);
      const log = (await third.person.pushLog()).entries;
      expect(log.map((e) => [e.outcome, e.attempt ?? null, e.status ?? null])).toEqual([
        ["sent", 2, null],
        ["gap", null, null],
        ["failed", 1, 503],
      ]);
    }
    {
      // an ask answered before its retry is not sent: nothing stale goes out
      const r = rig();
      const { endpoint } = await r.device();
      r.service.answer(endpoint, 503);
      const ask = await r.ask();
      await r.settle();
      await r.person.answer({ id: ask.id, verdict: { kind: "none" } });
      r.advance(1);
      await r.app.tick();
      expect(r.service.received).toHaveLength(0);
      expect(r.app.nextTick()).toBeNull();
      const [last] = (await r.person.pushLog()).entries;
      expect(last).toMatchObject({ kind: "queue", outcome: "nothing", attempt: 2, asks: 0 });
    }
  });
});

describe("answers update what is shown", () => {
  test("answering one ask while typing on the next never puts the notification back", async () => {
    for (const openBeforeAnswer of [true, false]) {
      const r = rig();
      const { endpoint } = await r.device();
      const one = await r.ask("One?", "a");
      const two = await r.ask("Two?", "b");
      await r.settle();
      const before = r.service.to(endpoint).length;
      expect(before).toBeGreaterThan(0);
      r.watching.answer = openBeforeAnswer;
      await r.person.answer({ id: one.id, verdict: { kind: "none" } });
      await r.settle();
      r.watching.answer = true;
      r.clock.at += 16_000;
      r.app.heard(["answer"], { type: "here", idle: 1_000, ask: two.id });
      await r.app.tick();
      r.watching.answer = false;
      r.app.lookingChanged();
      await r.app.tick();
      expect(r.service.to(endpoint)).toHaveLength(before);
      expect(r.app.nextTick()).toBeNull();
    }
  });
  test("a burst of answers lowers the count in one quiet update once they settle, and the last closes it", async () => {
    const r = rig();
    const { endpoint } = await r.device();
    const one = await r.ask("One?", "a");
    const two = await r.ask("Two?", "b");
    const three = await r.ask("Three?", "c");
    await r.settle();
    const shown = r.service.to(endpoint);
    expect(shown.at(-1)!.payload).toMatchObject({ title: "3 asks are waiting" });
    const before = shown.length;

    const words = { kind: "text", text: "Fine" } as const;
    await r.person.answer({ id: one.id, verdict: words });
    r.clock.at += 5_000;
    await r.person.answer({ id: two.id, verdict: words });
    await r.settle();
    // Nothing yet: more answers may follow, and they go in the same update.
    expect(r.service.to(endpoint)).toHaveLength(before);
    expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:00:20.000Z");
    r.clock.at += 15_000;
    await r.app.tick();
    expect(r.service.to(endpoint)).toHaveLength(before + 1);
    expect(r.service.to(endpoint).at(-1)!.payload).toMatchObject({
      quiet: true,
      count: 1,
      title: "An ask is waiting",
      body: "Three?",
      tag: "showby-queue",
      waiting: 1,
    });

    await r.person.answer({ id: three.id, verdict: words });
    r.clock.at += 15_000;
    await r.app.tick();
    // The last answer takes the count to 0: nothing is sent, as a phone would show it.
    expect(r.service.to(endpoint)).toHaveLength(before + 1);
    expect(r.app.nextTick()).toBeNull();
  });

  test("a steady run of answers is told at least once a minute, and a count back up waits for its own alert", async () => {
    const r = rig();
    const { endpoint } = await r.device();
    const asks = [];
    for (const lane of ["a", "b", "c", "d", "e", "f"]) asks.push(await r.ask(`${lane}?`, lane));
    await r.settle();
    const before = r.service.to(endpoint).length;
    for (const ask of asks.slice(0, 5)) {
      await r.person.answer({ id: ask.id, verdict: { kind: "text", text: "ok" } });
      r.clock.at += 14_000;
      await r.settle();
    }
    // Five answers 14 s apart: one update, a minute after the first, with the count it found.
    const quiet = r.service.to(endpoint).slice(before);
    expect(quiet.map((m) => [m.payload.quiet, m.payload.count])).toEqual([[true, 1]]);
    // The last answer, then a new ask before the update is due: the count is back where it was
    // shown, so no update goes, and closing it would hide the new ask.
    await r.person.answer({ id: asks[5]!.id, verdict: { kind: "text", text: "ok" } });
    await r.ask("g?", "g");
    r.clock.at += 15_000;
    await r.settle();
    const after = r.service.to(endpoint).slice(before + 1);
    expect(after.some((m) => m.payload.quiet && m.payload.count === 0)).toBe(false);
  });
});

describe("delivery after a change", () => {
  test("a notification is decided inside the request, and the host is told it is due now", async () => {
    const r = rig();
    await r.device();
    const before = r.scheduled;
    await r.ask();
    // Nothing has run after the response, and nothing needs to: the message is
    // owed in the core and nextTick says now, so the host's alarm will send it.
    expect(r.service.received).toHaveLength(0);
    expect(r.scheduled).toBeGreaterThan(before);
    expect(r.app.nextTick()?.getTime()).toBe(r.clock.at);
    await r.settle();
    expect(r.service.received).toHaveLength(1);
  });
});

describe("the notification log", () => {
  test("the log says why each notification was or was not sent, naming the device in use, newest 200 first, only to admin", async () => {
    {
      // it says why each notification was or was not sent, newest first, and only to admin
      const r = rig();
      // No device yet.
      await r.ask("Nobody?", "a");
      await r.settle();
      const { endpoint, device } = await r.device(r.person, "Phone");
      r.advance(1);
      await r.ask("First?", "b");
      await r.settle();
      // Inside the gap.
      r.advance(1);
      await r.ask("Gap?", "c");
      await r.settle();
      // Looking.
      r.watching.answer = true;
      await r.ask("Seen?", "d");
      await r.settle();
      r.watching.answer = false;
      // Off.
      await r.person.putSettings({ notify: { enabled: false, minGapMinutes: 5, held: true } });
      await r.ask("Off?", "e");
      await r.settle();
      await r.person.putSettings({ notify: { enabled: true, minGapMinutes: 5, held: true } });
      // Failed, then nothing to say on the retry.
      r.advance(10);
      r.service.answer(endpoint, 503);
      await r.ask("Failing?", "f");
      await r.settle();
      const queue = await r.person.queue();
      for (const ask of queue.window)
        await r.person.answer({ id: ask.id, verdict: { kind: "none" } });
      r.advance(1);
      await r.app.tick();

      const entries = (await r.person.pushLog()).entries;
      expect(entries.map((e) => e.outcome)).toEqual([
        "nothing",
        "failed",
        "off",
        "looking",
        "gap",
        "sent",
        "no_devices",
      ]);
      const [, failed, , , gap, sent] = entries;
      expect(sent).toMatchObject({
        kind: "queue",
        device: { id: device.id, label: "Phone" },
        attempt: 1,
        service: "push.example.net",
        asks: 2,
      });
      expect(typeof sent!.ms).toBe("number");
      expect(gap).toMatchObject({ kind: "queue", next: "2026-11-28T09:06:00.000Z" });
      expect(failed).toMatchObject({ status: 503, next: "2026-11-28T09:13:00.000Z", attempt: 1 });
      // Nothing secret: no endpoint path, no keys.
      expect(JSON.stringify(entries)).not.toContain(new URL(endpoint).pathname);

      const answerer = await r.token("answer");
      expect((await refused(answerer.pushLog())).code).toBe("forbidden");
      expect((await r.person.pushLog({ limit: 2 })).entries).toHaveLength(2);
    }
    {
      // it keeps the newest 200 lines
      const r = rig();
      await r.device();
      for (let i = 0; i < 205; i++) await r.person.testPush({});
      const entries = (await r.person.pushLog()).entries;
      expect(entries).toHaveLength(200);
      expect(entries[0]!.kind).toBe("test");
      expect(entries[0]!.id - entries.at(-1)!.id).toBe(199);
    }
    {
      // the log names the device that was in use
      const r = rig();
      await r.device();
      r.watching.answer = true;
      await r.ask("Seen?");
      await r.settle();
      const [entry] = (await r.person.pushLog()).entries;
      expect(entry).toMatchObject({ outcome: "looking", viewer: "Chrome on Linux", asks: 1 });
    }
  });
});

describe("someone at the page", () => {
  test("an ask shown before a disconnect stays seen when the person had just used the page", async () => {
    const r = rig();
    await r.device();
    r.watching.answer = true;
    const ask = await r.ask("On screen?");
    await r.settle();
    r.app.heard(["answer"], { type: "here", idle: 1_000, ask: ask.id });
    r.watching.answer = false;
    r.app.lookingChanged();
    await r.settle();
    expect(r.service.received).toHaveLength(0);
  });
  // The person's own rule (AGENTS.md). If this fails, the change is wrong, not the test.
  test("a tab left open does not silence the phone, even with the new ask on its screen", async () => {
    const r = rig();
    const { endpoint } = await r.device();
    r.watching.answer = true;
    r.watching.until = r.clock.at + 60_000;
    const ask = await r.ask("Arrived after they got up?");
    await r.settle();
    // The page shows it at once and keeps beating, but nobody has touched it for a minute.
    r.app.heard(["answer"], { type: "here", idle: 60_000, ask: ask.id });
    expect(r.service.received).toHaveLength(0);
    r.clock.at += 60_000;
    r.watching.answer = false;
    r.app.heard(["answer"], { type: "here", idle: 120_000, ask: ask.id });
    await r.app.tick();
    expect(r.service.to(endpoint)).toHaveLength(1);
    // Later asks reach it too while that tab still stands open.
    r.advance(10);
    await r.ask("And another?", "two");
    r.app.heard(["answer"], { type: "here", idle: 720_000, ask: ask.id });
    await r.settle();
    expect(r.service.to(endpoint)).toHaveLength(2);
  });
  test("opening an ask during the notification gap cancels its alert after hiding", async () => {
    const r = rig();
    await r.device();
    await r.person.putSettings({ notify: { enabled: true, held: true, minGapMinutes: 5 } });
    await r.ask("First?", "one");
    await r.settle();
    const ask = await r.ask("Second?", "two");
    await r.settle();
    expect(r.service.received).toHaveLength(1);
    r.watching.answer = true;
    r.app.heard(["answer"], { type: "here", idle: 1_000, ask: ask.id });
    r.watching.answer = false;
    r.advance(6);
    await r.app.tick();
    expect(r.service.received).toHaveLength(1);
  });
  test("an ask held back for someone who seemed to be looking is due when they leave unused, unless it was answered", async () => {
    {
      // an ask held back while someone seemed to be looking is due when their presence lapses, unused
      const r = rig();
      const { endpoint } = await r.device();
      // A beat at 09:00 is believed until 09:01:15.
      r.watching.answer = true;
      r.watching.until = r.clock.at + 75_000;
      await r.ask("Just as they left?");
      await r.settle();
      expect(r.service.received).toHaveLength(0);
      // The host is asked to look again when that presence ends.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:01:15.000Z");

      // No more beats: at 09:01:15 nobody is there, and nobody used the page since it arrived.
      r.clock.at += 75_000;
      r.watching.answer = false;
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
      expect(r.service.received[0]!.payload.title).toBe("An ask is waiting");
      // Told once: it is not sent again.
      r.advance(10);
      await r.app.tick();
      expect(r.service.to(endpoint)).toHaveLength(1);
    }
    {
      // closing the page right after an ask arrived makes it due at once
      const r = rig();
      const { endpoint } = await r.device();
      r.watching.answer = true;
      await r.ask("Arrived as the tab closed?");
      await r.settle();
      expect(r.service.received).toHaveLength(0);
      r.advance(0.25);
      r.watching.answer = false;
      const before = r.scheduled;
      r.app.lookingChanged();
      expect(r.scheduled).toBe(before + 1);
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
    }
    {
      // one held back and then answered is not sent when presence ends
      const r = rig();
      await r.device();
      r.watching.answer = true;
      await r.ask("Answered from another device?");
      await r.settle();
      const queue = await r.person.queue();
      for (const ask of queue.window) {
        await r.person.answer({ id: ask.id, verdict: { kind: "none" } });
      }
      r.watching.answer = false;
      r.app.lookingChanged();
      await r.settle();
      expect(r.service.received).toHaveLength(0);
    }
  });

  test("an ask seen before leaving stays seen, one held back waits for the gap, and the device list says who is in use", async () => {
    {
      // an "away" beat reports the last input, so an ask seen before leaving stays seen
      const r = rig();
      const { endpoint } = await r.device();
      r.watching.answer = true;
      await r.ask("Seen before leaving?");
      await r.settle();
      // Ten seconds later the window loses focus; the last input was two seconds before that.
      r.clock.at += 10_000;
      r.watching.answer = false;
      r.app.heard(["answer"], { type: "away", idle: 2_000 });
      await r.settle();
      expect(r.service.received).toHaveLength(0);

      // But input from before an arrival does not count for it.
      r.watching.answer = true;
      await r.ask("Arrived after the last input?");
      r.clock.at += 10_000;
      r.watching.answer = false;
      r.app.heard(["answer"], { type: "away", idle: 20_000 });
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
      expect(r.service.received[0]!.payload.title).toBe("2 asks are waiting");
    }
    {
      // one held back is due again only after the gap
      const r = rig();
      const { endpoint } = await r.device();
      await r.ask("First?");
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
      r.advance(1);
      r.watching.answer = true;
      await r.ask("While looking?");
      await r.settle();
      r.advance(1);
      r.watching.answer = false;
      r.app.lookingChanged();
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(1);
      // The gap counts from 09:00.
      expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:05:00.000Z");
      r.advance(3);
      await r.settle();
      expect(r.service.to(endpoint)).toHaveLength(2);
    }
    {
      // the device list says which devices are in use right now
      const r = rig();
      await r.device(r.person, "Phone");
      expect((await r.person.listPushDevices()).looking).toEqual([]);
      r.watching.answer = true;
      r.watching.review = true;
      const listed = await r.person.listPushDevices();
      expect(listed.looking).toEqual([{ label: "Chrome on Linux", scopes: ["answer", "review"] }]);
      expect(listed.devices.map((device) => device.label)).toEqual(["Phone"]);
    }
  });
});

describe("project icons on notifications", () => {
  async function withIcon(r: ReturnType<typeof rig>, project: string) {
    const blob = await sha256Hex(new TextEncoder().encode(`icon-${project}`));
    r.core.registerBlob({ sha256: blob, size: 10, mime: "image/svg+xml" });
    await r.ask("First?", `${project}/main`);
    return (await r.person.setProjectIcon({ project, blob })).icon!.url;
  }

  test("a message carries the icon of its one project, as the window is when it goes", async () => {
    {
      // a message about one project carries its icon; one about several carries none
      const r = rig();
      const { endpoint } = await r.device();
      const icon = await withIcon(r, "game");
      await r.settle();
      expect(r.service.to(endpoint).at(-1)!.payload.icon).toBe(icon);
      await r.ask("Tool?", "tool/main");
      r.advance(5);
      await r.app.tick();
      expect(r.service.to(endpoint).at(-1)!.payload.title).toBe("2 asks are waiting");
      expect(r.service.to(endpoint).at(-1)!.payload.icon).toBeUndefined();
    }
    {
      // a retry carries the icon of the window as it is when it goes
      const one = rig();
      const first = await one.device();
      one.service.answer(first.endpoint, 503);
      const icon = await withIcon(one, "game");
      await one.settle();
      expect(one.service.to(first.endpoint)).toHaveLength(0);
      one.advance(1);
      await one.app.tick();
      expect(one.service.to(first.endpoint).map((m) => m.payload.icon)).toEqual([icon]);

      const two = rig();
      const second = await two.device();
      two.service.answer(second.endpoint, 503);
      await withIcon(two, "game");
      await two.settle();
      await two.ask("Tool?", "tool/main");
      two.advance(1);
      await two.app.tick();
      await two.settle();
      const sent = two.service.to(second.endpoint);
      expect(sent.length).toBeGreaterThan(0);
      expect(sent[0]!.payload.title).toBe("2 asks are waiting");
      expect(sent.every((m) => m.payload.icon === undefined)).toBe(true);
    }
  });
});

/** An ask with choices, shared with a friend, and that friend's page. */
async function shared(r: ReturnType<typeof rig>, label = "Aris", project?: string) {
  const ask = await sharedAsk(r, project);
  return { ask, friend: await friendOf(r, ask.id, label) };
}
async function sharedAsk(r: ReturnType<typeof rig>, project?: string) {
  const { ask } = await r.person.ask({
    project,
    lane: "main",
    thing: "logo",
    question: "Which logo?",
    files: [],
    choices: [{ label: "Keep" }, { label: "Redo" }],
  });
  await r.settle();
  return ask;
}
async function friendOf(r: ReturnType<typeof rig>, id: number, label: string) {
  const { url } = await r.person.shareAsk({ id, label });
  let cookie = "";
  const send = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as string, init);
    request.headers.set("Origin", PAGE);
    if (cookie) request.headers.set("Cookie", cookie);
    const response = await r.app.fetch(request);
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return response;
  }) as typeof fetch;
  const friend = createClient({ baseUrl: PAGE, fetch: send });
  await friend.openShare(url.slice(url.indexOf("#") + 1));
  await r.settle();
  return friend;
}
const views = (r: ReturnType<typeof rig>) =>
  r.service.received.filter((m) => m.payload.kind === "opinion").map((m) => m.payload);

describe("a friend's view", () => {
  test("it says who and what, and opens that ask", async () => {
    const r = rig();
    const { endpoint } = await r.device();
    const { ask, friend } = await shared(r);
    expect(r.service.to(endpoint).map((m) => m.payload.title)).toEqual(["An ask is waiting"]);
    r.advance(10);
    await friend.giveOpinion({ choice: 0, text: "The old one reads better" });
    await r.settle();
    r.advance(10);
    await r.settle();
    expect(r.service.to(endpoint).map((m) => m.payload)).toEqual([
      expect.objectContaining({ kind: "queue" }),
      expect.objectContaining({
        kind: "opinion",
        title: "Aris gave their view",
        body: "Which logo?\nKeep — The old one reads better",
        url: `/?ask=${ask.id}`,
        tag: "showby-opinion",
        waiting: 1,
      }),
    ]);
    expect(r.service.received.at(-1)!.headers.topic).toBe("showby-opinion");
    expect((await r.person.queue()).window.map((each) => each.id)).toEqual([ask.id]);
  });

  test("a queue message just sent does not hold it back; a second friend replaces it naming both, and five edits buzz twice", async () => {
    const r = rig();
    await r.device();
    const ask = await sharedAsk(r, "game");
    const blob = await sha256Hex(new TextEncoder().encode("icon-game"));
    r.core.registerBlob({ sha256: blob, size: 10, mime: "image/svg+xml" });
    const icon = (await r.person.setProjectIcon({ project: "game", blob })).icon!.url;
    const aris = await friendOf(r, ask.id, "Aris");
    const sam = await friendOf(r, ask.id, "Sam");
    r.advance(1);
    await aris.giveOpinion({ choice: 1 });
    await r.settle();
    expect(views(r)).toEqual([
      expect.objectContaining({
        title: "game: Aris gave their view",
        body: "Which logo?\nRedo",
        icon,
      }),
    ]);
    // Inside this kind's gap: Sam's view and Aris's edits wait for its end, then go as one.
    r.advance(1);
    await sam.giveOpinion({ text: "Neither, honestly" });
    for (const text of ["a", "b", "c", "d", "Redo, with more contrast"]) {
      r.advance(0.5);
      await aris.giveOpinion({ choice: 1, text });
      await r.settle();
    }
    expect(views(r)).toHaveLength(1);
    expect(r.app.nextTick()?.toISOString()).toBe("2026-11-28T09:06:00.000Z");
    r.advance(5);
    await r.settle();
    expect(views(r)).toHaveLength(2);
    expect(views(r)[1]).toMatchObject({
      title: "game: Sam and Aris gave their views",
      body: "Which logo?\nSam: Neither, honestly\nAris: Redo — Redo, with more contrast",
      tag: "showby-opinion",
    });
    // Nothing else is owed, and the queue said nothing of its own.
    r.advance(10);
    await r.settle();
    expect(r.service.received.map((m) => m.payload.kind)).toEqual(["queue", "opinion", "opinion"]);
  });

  test("after the person was at the page, the next view is a message of its own", async () => {
    const r = rig();
    await r.device();
    const ask = await sharedAsk(r);
    const aris = await friendOf(r, ask.id, "Aris");
    const sam = await friendOf(r, ask.id, "Sam");
    await aris.giveOpinion({ text: "Keep it" });
    await r.settle();
    r.used(["answer"]);
    r.advance(6);
    await sam.giveOpinion({ text: "Redo it" });
    await r.settle();
    expect(views(r).map((p) => [p.title, p.body])).toEqual([
      ["Aris gave their view", "Which logo?\nKeep it"],
      ["Sam gave their view", "Which logo?\nRedo it"],
    ]);
  });

  test("nothing goes while off or looking, and nothing stale: the ask answered or the link ended first", async () => {
    {
      // off, then looking, each in the log
      const r = rig();
      await r.device();
      const { friend } = await shared(r);
      await r.person.putSettings({ notify: { enabled: false, minGapMinutes: 5, held: true } });
      await friend.giveOpinion({ text: "Off?" });
      await r.settle();
      await r.person.putSettings({ notify: { enabled: true, minGapMinutes: 5, held: true } });
      r.watching.answer = true;
      r.advance(1);
      await friend.giveOpinion({ text: "Seen?" });
      await r.settle();
      r.watching.answer = false;
      r.used(["answer"]);
      r.advance(10);
      await r.settle();
      expect(views(r)).toHaveLength(0);
      const log = (await r.person.pushLog()).entries.filter((e) => e.kind === "opinion");
      expect(log.map((e) => [e.outcome, e.asks])).toEqual([
        ["looking", 1],
        ["off", 1],
      ]);
    }
    {
      // walking away just as a view lands: it goes once the presence ends
      const r = rig();
      await r.device();
      const { friend } = await shared(r);
      r.watching.answer = true;
      r.watching.until = r.clock.at + 75_000;
      await friend.giveOpinion({ text: "Just as you left" });
      await r.settle();
      expect(views(r)).toHaveLength(0);
      r.clock.at += 75_000;
      r.watching.answer = false;
      await r.settle();
      expect(views(r).map((p) => p.title)).toEqual(["Aris gave their view"]);
    }
    for (const end of ["answer", "revoke", "withdraw"] as const) {
      // inside the gap, then the ask is answered, the link revoked or the ask withdrawn
      const r = rig();
      await r.device();
      const { ask, friend } = await shared(r);
      await friend.giveOpinion({ text: "First" });
      await r.settle();
      r.advance(1);
      await friend.giveOpinion({ text: "Second" });
      await r.settle();
      if (end === "answer") await r.person.answer({ id: ask.id, verdict: { kind: "none" } });
      if (end === "withdraw") await r.person.withdraw({ id: ask.id });
      if (end === "revoke") {
        const link = (await r.person.getAsk({ id: ask.id })).ask.shares![0]!;
        await r.person.revokeShare({ id: link.id });
      }
      r.advance(5);
      await r.settle();
      expect(views(r)).toHaveLength(1);
      const log = (await r.person.pushLog()).entries.filter((e) => e.kind === "opinion");
      expect(log.map((e) => e.outcome)).toEqual(["nothing", "gap", "sent"]);
    }
  });
});
