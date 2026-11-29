// When to send (N2, N3). After every change and on a tick, the notifier looks
// at the window and the held asks and decides whether a device should hear
// about them. What it last told is kept in the core, so a restart neither
// repeats a notification nor loses one.
import { type Core, type PushTarget, VAPID_KEY } from "@showby/core";
import {
  type Actor,
  type Ask,
  badgeCount,
  DEFAULT_PROJECT,
  type PushPayload,
  type QueueView,
} from "@showby/protocol";
import { sendPush, type PushFetch, type PushOutcome } from "./send.ts";
import { generateVapidKeys, type VapidKeys } from "./vapid.ts";

/** Who the notifier reads the queue as: it only looks, through the operations like anyone. */
export const NOTIFIER: Actor = { scopes: ["answer", "review", "watch"] };

export type WatchScope = "answer" | "review";
type Kind = "queue" | "held";

const SCOPE_OF: Record<Kind, WatchScope> = { queue: "answer", held: "review" };
const TAG_OF: Record<Kind, string> = { queue: "showby-queue", held: "showby-held" };
const URL_OF: Record<Kind, string> = { queue: "/", held: "/review" };
/** Where the page's own address is kept once a device subscribes from it. */
export const ORIGIN_KEY = "push.origin";
const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_SECONDS = 60 * 60;
const QUESTION_CHARS = 160;

/** What the notifier remembers per kind, as JSON in the core. */
interface KindState {
  /** Asks the person has been told about, or was looking at. */
  seen: number[];
  /** When the last notification of this kind went out. */
  lastAt?: string;
  /** Something new arrived during the gap; send it at this time. */
  dueAt?: string;
  /** Devices whose push service asked us to try again. */
  retry?: { devices: number[]; attempts: number; at: string };
}

export interface NotifierDeps {
  core: Core;
  now: () => Date;
  fetch: PushFetch;
  watching: (scope: WatchScope) => boolean;
  /** A mailto: or https: URL for VAPID's `sub`, when the host sets one. */
  contact?: string;
}

export interface Notifier {
  /** Look at the queue and send what is due. Runs one at a time. */
  check(): Promise<void>;
  /** When something time-based is next due, or null. */
  nextTick(): Date | null;
  /** Send a "test" message to one device; true when its push service took it. */
  test(endpoint: string): Promise<boolean>;
  /** Send a "test" message to every device not marked failed; how many took it. */
  testAll(): Promise<number>;
  /** The VAPID key pair, made and stored the first time it is needed. */
  keys(): Promise<VapidKeys>;
}

export function createNotifier(deps: NotifierDeps): Notifier {
  const { core } = deps;
  let running: Promise<void> = Promise.resolve();
  let queued: Promise<void> | null = null;

  function load(kind: Kind): KindState {
    const raw = core.getPrivate(`notify.${kind}`);
    if (!raw) return { seen: [] };
    try {
      return JSON.parse(raw) as KindState;
    } catch {
      return { seen: [] };
    }
  }

  function save(kind: Kind, state: KindState) {
    core.setPrivate(`notify.${kind}`, JSON.stringify(state));
  }

  async function keys(): Promise<VapidKeys> {
    const stored = core.getPrivate(VAPID_KEY);
    if (stored) return JSON.parse(stored) as VapidKeys;
    const made = await generateVapidKeys();
    // Another call may have stored a pair while this one was being made.
    const raced = core.getPrivate(VAPID_KEY);
    if (raced) return JSON.parse(raced) as VapidKeys;
    core.setPrivate(VAPID_KEY, JSON.stringify(made));
    return made;
  }

  function contact(): string | undefined {
    if (deps.contact && /^(mailto:|https:)/i.test(deps.contact)) return deps.contact;
    const origin = core.getPrivate(ORIGIN_KEY);
    return origin?.startsWith("https://") ? origin : undefined;
  }

  /** The app icon's count for each device, as its open page would show it (N5). */
  function badgeFor(
    queue: QueueView = core.queue(NOTIFIER, undefined),
    held = core.held(NOTIFIER, undefined).asks.length,
  ) {
    const tally = { window: queue.window.length, waiting: queue.waiting.count, held };
    return (target: PushTarget) => badgeCount(target.scopes, tally) ?? 0;
  }

  async function send(
    targets: PushTarget[],
    payload: Omit<PushPayload, "waiting">,
    badge: (target: PushTarget) => number,
  ): Promise<{ retry: number[]; after: number }> {
    if (targets.length === 0) return { retry: [], after: 0 };
    const vapid = await keys();
    const sub = contact();
    const outcomes = await Promise.all(
      targets.map(async (target) => ({
        target,
        outcome: await sendPush(
          deps.fetch,
          target,
          { ...payload, waiting: badge(target) },
          { keys: vapid, sub, now: deps.now() },
        ),
      })),
    );
    const retry: number[] = [];
    let after = 0;
    for (const { target, outcome } of outcomes) {
      record(target, outcome);
      if (outcome.kind === "retry") {
        retry.push(target.id);
        after = Math.max(after, outcome.after ?? 0);
      }
    }
    return { retry, after };
  }

  function record(target: { id: number; endpoint: string }, outcome: PushOutcome) {
    if (outcome.kind === "sent") core.recordPush(target.id, "sent");
    else if (outcome.kind === "gone") core.recordPush(target.id, "gone");
    else if (outcome.kind === "retry") {
      const why = outcome.status ? `status ${outcome.status}` : "no answer";
      console.warn(
        `The push service at ${new URL(target.endpoint).origin} did not take a notification (${why}); Showby will try again.`,
      );
    } else if (outcome.kind === "refused") {
      console.error(
        `The push service at ${new URL(target.endpoint).origin} refused a notification (status ${outcome.status}).`,
      );
    }
  }

  async function checkOnce(): Promise<void> {
    const settings = core.getSettings(NOTIFIER, undefined);
    // Reading the queue also ends any "not now" whose time has passed.
    const queue = core.queue(NOTIFIER, undefined);
    const held = core.held(NOTIFIER, undefined).asks;
    const waiting = queue.window.length;
    const badge = badgeFor(queue, held.length);
    const views: Record<Kind, { ids: number[]; payload: () => Omit<PushPayload, "waiting"> }> = {
      queue: {
        ids: queue.window.map((ask) => ask.id),
        payload: () => ({
          kind: "queue",
          title: named(
            queue.window,
            waiting === 1 ? "an ask is waiting" : `${waiting} asks are waiting`,
          ),
          body: `${clip(queue.window[0]?.question ?? "")} (${rough(queue.windowPrice)})`,
          url: URL_OF.queue,
          tag: TAG_OF.queue,
        }),
      },
      held: {
        ids: held.map((ask) => ask.id),
        payload: () => ({
          kind: "held",
          title: named(
            held,
            held.length === 1
              ? "an ask is held for a second look"
              : `${held.length} asks are held for a second look`,
          ),
          body: held[0] ? `${held[0].project}/${held[0].lane}: ${clip(held[0].question)}` : "",
          url: URL_OF.held,
          tag: TAG_OF.held,
        }),
      },
    };

    for (const kind of ["queue", "held"] as const) {
      const { ids, payload } = views[kind];
      const scope = SCOPE_OF[kind];
      const state = load(kind);
      const now = deps.now();

      // Off, or the person is looking: everything there now counts as seen.
      if (!settings.notify.enabled || deps.watching(scope)) {
        save(kind, { seen: ids, lastAt: state.lastAt });
        continue;
      }

      // An ask that left (answered, snoozed, released) is forgotten, so it
      // notifies again if it comes back.
      const seen = state.seen.filter((id) => ids.includes(id));
      const fresh = ids.filter((id) => !seen.includes(id));
      const gapEnd = state.lastAt
        ? Date.parse(state.lastAt) + settings.notify.minGapMinutes * 60_000
        : 0;

      if (fresh.length > 0 && now.getTime() >= gapEnd) {
        const targets = core.pushTargets(scope);
        // Saved before sending: a crash mid-send loses one message rather
        // than repeating it on every restart.
        const next: KindState = {
          seen: ids,
          lastAt: targets.length > 0 ? now.toISOString() : state.lastAt,
        };
        save(kind, next);
        const { retry, after } = await send(targets, payload(), badge);
        if (retry.length > 0) {
          next.retry = { devices: retry, attempts: 1, at: retryAfter(1, after, now) };
          save(kind, next);
        }
        continue;
      }

      const next: KindState = { seen, lastAt: state.lastAt };
      if (fresh.length > 0) next.dueAt = new Date(gapEnd).toISOString();
      const retry = state.retry;
      if (retry && ids.length > 0) {
        if (Date.parse(retry.at) > now.getTime()) next.retry = retry;
        else {
          const targets = core.pushTargets(scope).filter((t) => retry.devices.includes(t.id));
          save(kind, next);
          const again = await send(targets, payload(), badge);
          const attempts = retry.attempts + 1;
          if (again.retry.length > 0 && attempts < MAX_ATTEMPTS) {
            next.retry = {
              devices: again.retry,
              attempts,
              at: retryAfter(attempts, again.after, now),
            };
          } else if (again.retry.length > 0) {
            console.warn(
              `Gave up on a notification to ${again.retry.length} device(s) after ${MAX_ATTEMPTS} tries; the next new ask tries again.`,
            );
          }
        }
      }
      save(kind, next);
    }
  }

  /** Send the test message; how many push services took it. */
  async function testTargets(targets: PushTarget[]): Promise<number> {
    if (targets.length === 0) return 0;
    const payload = {
      kind: "test",
      title: "Showby can reach this device",
      body: "Notifications are on. You will hear when asks are waiting.",
      url: "/",
      tag: "showby-test",
    } as const;
    const badge = badgeFor();
    const vapid = await keys();
    const sub = contact();
    const outcomes = await Promise.all(
      targets.map(async (target) => {
        const outcome = await sendPush(
          deps.fetch,
          target,
          { ...payload, waiting: badge(target) },
          { keys: vapid, sub, now: deps.now() },
        );
        record(target, outcome);
        return outcome.kind === "sent";
      }),
    );
    return outcomes.filter(Boolean).length;
  }

  return {
    check() {
      // Changes come in bursts; one check waiting behind a running one is enough.
      queued ??= running.then(() => {
        queued = null;
        return checkOnce();
      });
      const mine = queued;
      running = mine.catch((error: unknown) => {
        console.error("The notifier failed:", error);
      });
      return running;
    },

    nextTick() {
      const times: number[] = [];
      for (const kind of ["queue", "held"] as const) {
        const state = load(kind);
        if (state.dueAt) times.push(Date.parse(state.dueAt));
        if (state.retry) times.push(Date.parse(state.retry.at));
      }
      const snooze = core.nextSnoozeEnd();
      if (snooze) times.push(Date.parse(snooze));
      const valid = times.filter(Number.isFinite);
      return valid.length > 0 ? new Date(Math.min(...valid)) : null;
    },

    async test(endpoint) {
      const target = core.pushTarget(endpoint);
      if (!target || target.failed) return false;
      return (await testTargets([target])) === 1;
    },

    async testAll() {
      const targets = new Map<number, PushTarget>();
      for (const scope of ["answer", "review"] as const) {
        for (const target of core.pushTargets(scope)) targets.set(target.id, target);
      }
      return testTargets([...targets.values()]);
    },

    keys,
  };
}

function retryAfter(attempts: number, asked: number, now: Date): string {
  const backoff = Math.min(60 * 2 ** (attempts - 1), MAX_BACKOFF_SECONDS);
  return new Date(now.getTime() + Math.max(backoff, asked) * 1000).toISOString();
}

/**
 * A title that names the project when every ask belongs to the same one (J6),
 * such as "game: 3 asks are waiting". The default project is not named, so a
 * Showby that never uses projects reads as before.
 */
function named(asks: readonly Ask[], title: string): string {
  const projects = new Set(asks.map((ask) => ask.project));
  const [only] = projects;
  if (projects.size === 1 && only !== undefined && only !== DEFAULT_PROJECT) {
    return `${only}: ${title}`;
  }
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function clip(text: string): string {
  return text.length > QUESTION_CHARS ? `${text.slice(0, QUESTION_CHARS - 1)}…` : text;
}

/** Seconds of price as a person would say it. */
export function rough(seconds: number): string {
  if (seconds < 60) return "under a minute";
  return `about ${Math.round(seconds / 60)} min`;
}
