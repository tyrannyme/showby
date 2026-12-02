// When to send (N2, N3). The notifier works in two steps.
//
// `decide` runs inside the request that made a change, synchronously, right
// after the core's transaction: it looks at the window and the held asks and
// records, in the core, that a message is owed (or why none is). It never
// waits on the network, so nothing it does can be dropped after the response.
//
// `deliver` runs from the host's timer or alarm, which the runtime guarantees
// to run, as soon as `nextTick` says a message is owed. It looks at the queue
// again at that moment, so a late or retried message is never stale: if the
// asks it was about have left, nothing goes out.
//
// What it last told, and what it owes, is kept in the core, so a restart
// neither repeats a notification nor loses one. Every message tried, and every
// decision not to send one, goes into the notification log.
//
// While someone is at a page (presence.ts), nothing is sent and what is in
// view counts as seen. An ask that arrived then is remembered as held back; if
// the person leaves without having used the page since it arrived, it is due
// again, subject to the gap, so walking away just as one lands still notifies.
import { type Core, type PushTarget, VAPID_KEY } from "@showby/core";
import {
  type Actor,
  type Ask,
  badgeCount,
  DEFAULT_PROJECT,
  PATHS,
  type PushLogEntry,
  type PushPayload,
  type QueueView,
} from "@showby/protocol";
import type { Looking } from "../presence.ts";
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
/**
 * A push service can answer 410 (or 404) for a subscription made seconds ago:
 * FCM does for several seconds after Chrome subscribes. So a device that has
 * never taken a message is not called gone on the first such answer; the same
 * message is tried again after these waits, and only then is it gone.
 */
export const NEW_SUBSCRIPTION_WAITS_MS = [2_000, 4_000, 8_000];

/** A message owed to some devices, until each has taken it or the tries run out. */
interface Owed {
  /** The asks it announces; when none of them is still there, it is not sent. */
  asks: number[];
  devices: number[];
  /** The try this will be: 1 for the first. */
  attempt: number;
  /** Not before this time. */
  at: string;
}

/** What the notifier remembers per kind, as JSON in the core. */
interface KindState {
  /** Asks the person has been told about, or was looking at. */
  seen: number[];
  /** When the last notification of this kind was decided on. */
  lastAt?: string;
  /** Something new arrived during the gap; decide again at this time. */
  dueAt?: string;
  /** A message decided on and not yet taken by every device. */
  owed?: Owed;
  /**
   * Asks that arrived, or were owed, while someone was at a page, with when.
   * Each is dropped once that page reports input after it; any left when
   * nobody is there any more are due again.
   */
  held?: { id: number; at: string }[];
  /** Kept by an older version: devices to try again. Read once as `owed`. */
  retry?: { devices: number[]; attempts: number; at: string };
}

export interface NotifierDeps {
  core: Core;
  now: () => Date;
  fetch: PushFetch;
  /** The devices whose page is open and in use right now (presence.ts). */
  lookers: () => readonly Looking[];
  /** A mailto: or https: URL for VAPID's `sub`, when the host sets one. */
  contact?: string;
  /** How long a push service has to answer; see PUSH_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Waits between quick tries to a new subscription; defaults to a timer. */
  wait?: (ms: number) => Promise<void>;
}

export interface Notifier {
  /** Record what is owed after a change. Synchronous: it never waits on the network. */
  decide(): void;
  /** Decide, then send what is owed now. Runs one at a time. */
  check(): Promise<void>;
  /** When something time-based is next due (possibly now), or null. */
  nextTick(): Date | null;
  /** A page in use for these scopes saw input at this time: what arrived before it was seen. */
  heard(scopes: readonly WatchScope[], inputAt: Date): void;
  /** Someone may have left a page: decide again if anything was held back. True if it did. */
  presenceEnded(): boolean;
  /** Send a "test" message to one device; true when its push service took it. */
  test(endpoint: string): Promise<boolean>;
  /** Send a "test" message to every device not marked failed; how many took it. */
  testAll(): Promise<number>;
  /** The VAPID key pair, made and stored the first time it is needed. */
  keys(): Promise<VapidKeys>;
}

type Payload = Omit<PushPayload, "waiting">;

export function createNotifier(deps: NotifierDeps): Notifier {
  const { core } = deps;
  let running: Promise<void> = Promise.resolve();
  let queued: Promise<void> | null = null;

  function load(kind: Kind): KindState {
    const raw = core.getPrivate(`notify.${kind}`);
    if (!raw) return { seen: [] };
    try {
      const state = JSON.parse(raw) as KindState;
      if (state.retry && !state.owed) {
        state.owed = {
          asks: state.seen,
          devices: state.retry.devices,
          attempt: state.retry.attempts + 1,
          at: state.retry.at,
        };
      }
      delete state.retry;
      return state;
    } catch {
      return { seen: [] };
    }
  }

  function save(kind: Kind, state: KindState) {
    const clean: KindState = { seen: state.seen };
    if (state.lastAt) clean.lastAt = state.lastAt;
    if (state.dueAt) clean.dueAt = state.dueAt;
    if (state.owed) clean.owed = state.owed;
    if (state.held && state.held.length > 0) clean.held = state.held;
    core.setPrivate(`notify.${kind}`, JSON.stringify(clean));
  }

  function log(entry: Omit<PushLogEntry, "id" | "at">) {
    try {
      core.logPush(entry);
    } catch (error) {
      console.error("Could not write the notification log:", error);
    }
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

  /** The devices in use for this scope now. */
  function lookersFor(scope: WatchScope): Looking[] {
    return deps.lookers().filter((looker) => looker.scopes.includes(scope));
  }

  function contact(): string | undefined {
    if (deps.contact && /^(mailto:|https:)/i.test(deps.contact)) return deps.contact;
    const origin = core.getPrivate(ORIGIN_KEY);
    return origin?.startsWith("https://") ? origin : undefined;
  }

  /** The window and the held asks as they are now, and the message each would send. */
  function look() {
    // Reading the queue also ends any "not now" whose time has passed.
    const queue: QueueView = core.queue(NOTIFIER, undefined);
    const held = core.held(NOTIFIER, undefined).asks;
    const tally = { window: queue.window.length, waiting: queue.waiting.count, held: held.length };
    const badge = (target: PushTarget) => badgeCount(target.scopes, tally) ?? 0;
    const waiting = queue.window.length;
    const views: Record<Kind, { ids: number[]; payload: () => Payload }> = {
      queue: {
        ids: queue.window.map((ask) => ask.id),
        payload: () => ({
          ...iconOf(core, queue.window),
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
          ...iconOf(core, held),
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
    return { views, badge };
  }

  function decide() {
    const settings = core.getSettings(NOTIFIER, undefined);
    const { views } = look();
    for (const kind of ["queue", "held"] as const) {
      const { ids } = views[kind];
      const scope = SCOPE_OF[kind];
      const state = load(kind);
      const now = deps.now();
      let seen = state.seen.filter((id) => ids.includes(id));
      let fresh = ids.filter((id) => !seen.includes(id));
      const held = (state.held ?? []).filter((each) => ids.includes(each.id));

      // Off, for all or for held asks: everything there now counts as seen,
      // and nothing owed is sent.
      if (!settings.notify.enabled || (kind === "held" && !settings.notify.held)) {
        if (fresh.length > 0 || state.owed) log({ kind, outcome: "off", asks: ids.length });
        save(kind, { seen: ids, lastAt: state.lastAt });
        continue;
      }

      // Someone is at a page: everything there now counts as seen, and a
      // message still owed has nothing left to say. What arrived is held, in
      // case they were in fact just leaving.
      const people = lookersFor(scope);
      if (people.length > 0) {
        if (fresh.length > 0 || state.owed) {
          log({ kind, outcome: "looking", asks: ids.length, viewer: names(people) });
        }
        const owedHere = (state.owed?.asks ?? []).filter((id) => ids.includes(id));
        save(kind, {
          seen: ids,
          lastAt: state.lastAt,
          held: hold(held, [...fresh, ...owedHere], now),
        });
        continue;
      }

      // Nobody is there now. What was held back for them and never used the
      // page after is due again, as if it had just arrived.
      if (held.length > 0) {
        const again = new Set(held.map((each) => each.id));
        seen = seen.filter((id) => !again.has(id));
        fresh = ids.filter((id) => !seen.includes(id));
      }

      // An ask that left (answered, snoozed, released) is forgotten, so it
      // notifies again if it comes back.
      const gapEnd = state.lastAt
        ? Date.parse(state.lastAt) + settings.notify.minGapMinutes * 60_000
        : 0;

      if (fresh.length > 0 && now.getTime() >= gapEnd) {
        const targets = core.pushTargets(scope);
        if (targets.length === 0) {
          log({ kind, outcome: "no_devices", asks: ids.length });
          save(kind, { seen: ids, lastAt: state.lastAt });
          continue;
        }
        // Owed to every device, from now; whatever was owed before is part of it.
        save(kind, {
          seen: ids,
          lastAt: now.toISOString(),
          owed: {
            asks: [...new Set([...(state.owed?.asks ?? []), ...fresh])],
            devices: targets.map((target) => target.id),
            attempt: 1,
            at: now.toISOString(),
          },
        });
        continue;
      }

      const next: KindState = { seen, lastAt: state.lastAt, owed: state.owed };
      if (fresh.length > 0) {
        next.dueAt = new Date(gapEnd).toISOString();
        if (!state.dueAt) log({ kind, outcome: "gap", asks: ids.length, next: next.dueAt });
      }
      save(kind, next);
    }
  }

  async function deliver(): Promise<void> {
    for (const kind of ["queue", "held"] as const) {
      // Looked at for each kind, as a send of the other may have taken a while.
      const { views, badge } = look();
      const state = load(kind);
      const owed = state.owed;
      const now = deps.now();
      if (!owed || Date.parse(owed.at) > now.getTime()) continue;
      const { ids, payload } = views[kind];
      const scope = SCOPE_OF[kind];

      // Looked at again now: what it was about may have left, or be in view.
      const people = lookersFor(scope);
      if (people.length > 0) {
        log({
          kind,
          outcome: "looking",
          asks: ids.length,
          attempt: owed.attempt,
          viewer: names(people),
        });
        const held = hold(
          state.held?.filter((each) => ids.includes(each.id)),
          owed.asks.filter((id) => ids.includes(id)),
          now,
        );
        save(kind, { ...state, seen: ids, owed: undefined, held });
        continue;
      }
      if (!owed.asks.some((id) => ids.includes(id))) {
        log({ kind, outcome: "nothing", asks: ids.length, attempt: owed.attempt });
        save(kind, { ...state, owed: undefined });
        continue;
      }
      const targets = core.pushTargets(scope).filter((t) => owed.devices.includes(t.id));
      if (targets.length === 0) {
        log({ kind, outcome: "no_devices", asks: ids.length, attempt: owed.attempt });
        save(kind, { ...state, owed: undefined });
        continue;
      }

      // Saved before sending: if the host stops mid-send, the next try comes
      // at the backoff time, rather than at once on every restart, or never.
      const last = owed.attempt >= MAX_ATTEMPTS;
      const pending: Owed = {
        ...owed,
        attempt: owed.attempt + 1,
        at: retryAfter(owed.attempt, 0, now),
      };
      save(kind, { ...state, owed: last ? undefined : pending });

      const results = await send(kind, targets, payload(), badge, owed.attempt, ids.length, last);
      const retry = results.filter((r) => r.outcome.kind === "retry");
      const after = Math.max(
        0,
        ...retry.map((r) => (r.outcome.kind === "retry" && r.outcome.after) || 0),
      );

      // The message described the window as it is now, so all of it has been told.
      const current = load(kind);
      // A gap's end that was waiting for these finds nothing new and sends nothing.
      current.seen = [...new Set([...current.seen, ...ids])];
      // A change during the send may have decided on a newer message; that one stands.
      if (current.owed && !sameOwed(current.owed, pending)) {
        save(kind, current);
        continue;
      }
      current.owed =
        retry.length > 0 && !last
          ? {
              ...pending,
              devices: retry.map((r) => r.target.id),
              at: retryAfter(owed.attempt, after, now),
            }
          : undefined;
      save(kind, current);
    }
  }

  async function send(
    kind: Kind | "test",
    targets: PushTarget[],
    payload: Payload,
    badge: (target: PushTarget) => number,
    attempt: number,
    asks: number | undefined,
    last: boolean,
  ): Promise<{ target: PushTarget; outcome: PushOutcome }[]> {
    const vapid = await keys();
    const sub = contact();
    const now = deps.now();
    // Devices that have taken a message before; any other may be too new for its push service.
    const reached = new Set(
      core
        .listPushDevices(NOTIFIER, undefined)
        .devices.filter((device) => device.lastSentAt)
        .map((device) => device.id),
    );
    const wait = deps.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    return Promise.all(
      targets.map(async (target) => {
        const started = Date.now();
        const once = () =>
          sendPush(
            deps.fetch,
            target,
            { ...payload, waiting: badge(target) },
            { keys: vapid, sub, now: deps.now(), timeoutMs: deps.timeoutMs },
          );
        let outcome = await once();
        for (const ms of reached.has(target.id) ? [] : NEW_SUBSCRIPTION_WAITS_MS) {
          if (outcome.kind !== "gone") break;
          await wait(ms);
          outcome = await once();
        }
        const ms = Date.now() - started;
        record(target, outcome);
        const entry: Omit<PushLogEntry, "id" | "at"> = {
          kind,
          outcome: outcome.kind === "sent" ? "sent" : "failed",
          device: { id: target.id, label: target.label },
          attempt,
          service: hostOf(target.endpoint),
          ms,
        };
        if (asks !== undefined) entry.asks = asks;
        if ("status" in outcome && outcome.status) entry.status = outcome.status;
        if (outcome.kind === "gone") entry.error = "the subscription is gone";
        if (outcome.kind === "refused") entry.error ??= "refused";
        if (outcome.kind === "retry") {
          if (outcome.error) entry.error = outcome.error;
          if (kind !== "test" && !last) {
            entry.next = retryAfter(attempt, outcome.after ?? 0, now);
          }
        }
        log(entry);
        return { target, outcome };
      }),
    );
  }

  function record(target: { id: number; endpoint: string }, outcome: PushOutcome) {
    if (outcome.kind === "sent") core.recordPush(target.id, "sent");
    else if (outcome.kind === "gone") core.recordPush(target.id, "gone");
    else if (outcome.kind === "retry") {
      const why = outcome.status ? `status ${outcome.status}` : (outcome.error ?? "no answer");
      console.warn(
        `The push service at ${hostOf(target.endpoint)} did not take a notification (${why}); Showby will try again.`,
      );
    } else if (outcome.kind === "refused") {
      console.error(
        `The push service at ${hostOf(target.endpoint)} refused a notification (status ${outcome.status}).`,
      );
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
    const { badge } = look();
    const results = await send("test", targets, payload, badge, 1, undefined, true);
    return results.filter((r) => r.outcome.kind === "sent").length;
  }

  return {
    decide,

    check() {
      decide();
      // Ticks come in bursts; one waiting behind a running one is enough.
      queued ??= running.then(() => {
        queued = null;
        decide();
        return deliver();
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
        if (state.owed) times.push(Date.parse(state.owed.at));
      }
      // Something held back for a page in use: look again when its presence ends.
      for (const kind of ["queue", "held"] as const) {
        if (!load(kind).held?.length) continue;
        const people = lookersFor(SCOPE_OF[kind]);
        times.push(
          people.length > 0
            ? Math.max(...people.map((looker) => looker.until))
            : deps.now().getTime(),
        );
      }
      const snooze = core.nextSnoozeEnd();
      if (snooze) times.push(Date.parse(snooze));
      const valid = times.filter(Number.isFinite);
      return valid.length > 0 ? new Date(Math.min(...valid)) : null;
    },

    heard(scopes, inputAt) {
      for (const kind of ["queue", "held"] as const) {
        if (!scopes.includes(SCOPE_OF[kind])) continue;
        const state = load(kind);
        if (!state.held?.length) continue;
        // Arrived before the page was last used: the person saw it there.
        const held = state.held.filter((each) => Date.parse(each.at) >= inputAt.getTime());
        if (held.length !== state.held.length) save(kind, { ...state, held });
      }
    },

    presenceEnded() {
      if (!(["queue", "held"] as const).some((kind) => load(kind).held?.length)) return false;
      decide();
      return true;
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

/** Remember asks held back because someone was looking, keeping the first time for each. */
function hold(
  held: KindState["held"] = [],
  ids: readonly number[],
  now: Date,
): NonNullable<KindState["held"]> {
  const known = new Set(held.map((each) => each.id));
  const added = [...new Set(ids)].filter((id) => !known.has(id));
  return [...held, ...added.map((id) => ({ id, at: now.toISOString() }))];
}

/** The devices in use, as the log names them: "Chrome on Linux and Safari on iPhone". */
function names(people: readonly Looking[]): string {
  const labels = [...new Set(people.map((looker) => looker.label || "a browser"))];
  if (labels.length <= 1) return labels[0] ?? "a browser";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

function sameOwed(a: Owed, b: Owed): boolean {
  return a.attempt === b.attempt && a.at === b.at;
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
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

/** The project's icon (J9), when every ask belongs to one project that has one. */
function iconOf(core: Core, asks: readonly Ask[]): { icon?: string } {
  const projects = new Set(asks.map((ask) => ask.project));
  const [only] = projects;
  if (projects.size !== 1 || only === undefined) return {};
  const icon = core.projectIconBlob(NOTIFIER, only);
  return icon ? { icon: PATHS.projectIcon(only, icon.version) } : {};
}

function clip(text: string): string {
  return text.length > QUESTION_CHARS ? `${text.slice(0, QUESTION_CHARS - 1)}…` : text;
}

/** Seconds of price as a person would say it. */
export function rough(seconds: number): string {
  if (seconds < 60) return "under a minute";
  return `about ${Math.round(seconds / 60)} min`;
}
