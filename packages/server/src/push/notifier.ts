// `decide` runs inside the request and only records what is owed, so nothing is dropped after the
// response; `deliver` runs from the host's timer and looks at the queue again, so nothing is stale.
import { type Core, type PushTarget, type StandingView, VAPID_KEY } from "@showby/core";
import {
  type Actor,
  type Ask,
  badgeCount,
  DEFAULT_PROJECT,
  PATHS,
  type PushLogEntry,
  type PushPayload,
  type LiveBeat,
  PRESENCE,
} from "@showby/protocol";
import type { Looking, WatchScope } from "../presence.ts";
import { sendPush, type PushFetch, type PushOutcome } from "./send.ts";
import { generateVapidKeys, type VapidKeys } from "./vapid.ts";

export const NOTIFIER: Actor = { scopes: ["answer", "review", "watch"] };
/** Where the page's own address is kept once a device subscribes from it. */
export const ORIGIN_KEY = "push.origin";
const KINDS = ["opinion", "queue", "held", "quick"] as const;
type Kind = (typeof KINDS)[number];
const SCOPE_OF: Record<Kind, WatchScope> = {
  opinion: "answer",
  queue: "answer",
  held: "review",
  quick: "answer",
};
/** An ask's id, or for a friend's view `<share>@<when it was given>`, so a changed view is new. */
type Id = number | string;
const MAX_ATTEMPTS = 5;
// FCM can answer 410 for a subscription made seconds ago, so a device that never took a
// message is tried again after these waits before it counts as gone.
const NEW_SUBSCRIPTION_WAITS_MS = [2_000, 4_000, 8_000];
// Answers that lower a shown count are told in one quiet update: this long after the last of
// them, and never later than QUIET_MOST_MS after the first.
const QUIET_AFTER_MS = 15_000;
const QUIET_MOST_MS = 60_000;

/** What a kind's notification says on the devices it was sent to, so answers can update it. */
interface Shown {
  count: number;
  devices: number[];
  /** Answers lowered the count: update it then. */
  dueAt?: string;
  /** When the first of those answers came. */
  since?: string;
  /** The count when the update was last put off, so only a new answer puts it off again. */
  now?: number;
}

interface Owed {
  asks: Id[];
  devices: number[];
  attempt: number;
  at: string;
}

interface KindState {
  /** Asks the person has been told about, or was looking at. */
  seen: Id[];
  lastAt?: string;
  /** Something new arrived during the gap; decide again at this time. */
  dueAt?: string;
  owed?: Owed;
  /** Asks that arrived while someone was at a page, dropped once it reports input after them. */
  held?: { id: Id; at: string }[];
  /** The friends' views the last message described, until the person is at a page again. */
  tray?: Id[];
  /** Kept by an older version; read once as `owed`. */
  retry?: { devices: number[]; attempts: number; at: string };
}

type LogEntry = Omit<PushLogEntry, "id" | "at">;
type Payload = Omit<PushPayload, "waiting">;

export interface NotifierDeps {
  core: Core;
  now: () => Date;
  fetch: PushFetch;
  lookers: () => readonly Looking[];
  contact?: string;
  timeoutMs?: number;
  wait?: (ms: number) => Promise<void>;
}

export function createNotifier(deps: NotifierDeps) {
  const { core } = deps;
  let running: Promise<void> = Promise.resolve();
  let queued: Promise<void> | null = null;

  function load(kind: Kind): KindState {
    try {
      const state = JSON.parse(core.getPrivate(`notify.${kind}`) ?? "") as KindState;
      const { retry } = state;
      if (retry && !state.owed) {
        state.owed = {
          asks: state.seen,
          devices: retry.devices,
          attempt: retry.attempts + 1,
          at: retry.at,
        };
      }
      delete state.retry;
      return state;
    } catch {
      return { seen: [] };
    }
  }

  function save(kind: Kind, { seen, lastAt, dueAt, owed, held, tray }: KindState) {
    const clean = JSON.stringify({
      seen,
      lastAt,
      dueAt,
      owed,
      held: held?.length ? held : undefined,
      tray: tray?.length ? tray : undefined,
    });
    // Every change and every tick decides; most change nothing, and need no write.
    if (core.getPrivate(`notify.${kind}`) !== clean) core.setPrivate(`notify.${kind}`, clean);
  }

  function loadShown(kind: Kind): Shown | undefined {
    try {
      return JSON.parse(core.getPrivate(`notify.shown.${kind}`) ?? "") as Shown;
    } catch {
      return undefined;
    }
  }

  function saveShown(kind: Kind, shown: Shown | undefined) {
    const clean = shown && shown.devices.length > 0 ? JSON.stringify(shown) : "";
    if ((core.getPrivate(`notify.shown.${kind}`) ?? "") !== clean)
      core.setPrivate(`notify.shown.${kind}`, clean);
  }

  /** Answers lowered what a shown notification counts: an update is due once they settle. */
  function owedQuiet(kind: Kind, count: number, now: Date) {
    // A friend's view is not a count: the page closes it when the person comes back.
    if (kind === "opinion") return;
    const shown = loadShown(kind);
    if (!shown || count >= shown.count || (shown.dueAt && shown.now === count)) return;
    const since = shown.since ?? now.toISOString();
    const due = Math.min(now.getTime() + QUIET_AFTER_MS, Date.parse(since) + QUIET_MOST_MS);
    saveShown(kind, { ...shown, since, dueAt: new Date(due).toISOString(), now: count });
  }

  function log(entry: LogEntry) {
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

  const lookersFor = (kind: Kind) =>
    deps.lookers().filter((looker) => looker.scopes.includes(SCOPE_OF[kind]));

  /** The window, the held asks and the quick asks as they are now, and the message each would send. */
  function look() {
    // Reading the queue also ends any "not now" whose time has passed.
    const queue = core.queue(NOTIFIER, undefined);
    const held = core.held(NOTIFIER, undefined).asks;
    const quick = core.quick(NOTIFIER, undefined).asks;
    const tally = {
      window: queue.window.length,
      held: held.length,
      quick: quick.length,
    };
    const badge = (target: PushTarget) => badgeCount(target.scopes, tally) ?? 0;
    const standing = core.standingViews();
    /** The views these ids name, oldest first. */
    const viewsOf = (ids: readonly Id[]) => standing.filter((view) => ids.includes(viewId(view)));
    const views: Record<Kind, { ids: Id[]; payload: (tray: readonly Id[]) => Payload }> = {
      opinion: {
        ids: standing.map(viewId),
        payload: (tray) => ({ ...iconOf(core, viewsOf(tray)), ...opinionMessage(viewsOf(tray)) }),
      },
      queue: {
        ids: queue.window.map((ask) => ask.id),
        payload: () => ({
          ...iconOf(core, queue.window),
          kind: "queue",
          title: count(queue.window, "is waiting", "are waiting"),
          body: clip(queue.window[0]?.question ?? ""),
          url: "/",
          tag: "showby-queue",
        }),
      },
      held: {
        ids: held.map((ask) => ask.id),
        payload: () => ({
          ...iconOf(core, held),
          kind: "held",
          title: count(held, "is held for a second look", "are held for a second look"),
          body: held[0] ? `${held[0].project}/${held[0].lane}: ${clip(held[0].question)}` : "",
          url: "/review",
          tag: "showby-held",
        }),
      },
      quick: {
        ids: quick.map((ask) => ask.id),
        payload: () => ({
          ...iconOf(core, quick),
          kind: "quick",
          title: named(
            quick,
            quick.length === 1
              ? "a quick ask is waiting"
              : `${quick.length} quick asks are waiting`,
          ),
          body: clip(quick[0]?.question ?? ""),
          url: "/quick",
          tag: "showby-quick",
        }),
      },
    };
    return { views, badge };
  }

  function decide() {
    const { notify } = core.getSettings(NOTIFIER, undefined);
    const { views } = look();
    for (const kind of KINDS) {
      const { ids } = views[kind];
      // The first look after an update: the views already standing are not news.
      if (kind === "opinion" && core.getPrivate(`notify.${kind}`) == null) {
        save(kind, { seen: ids });
        continue;
      }
      const state = load(kind);
      const now = deps.now();
      const people = lookersFor(kind);
      if (people.length) saveShown(kind, undefined);
      else owedQuiet(kind, ids.length, now);
      const told = (id: Id) => ids.includes(id);
      const held = (state.held ?? []).filter((each) => told(each.id));
      const unseen = ids.filter((id) => !state.seen.includes(id));
      const news = unseen.length > 0 || !!state.owed;
      // A friend's view counts the views that are new; every other kind, all it would show.
      const asks =
        kind === "opinion"
          ? new Set([...unseen, ...(state.owed?.asks ?? []).filter(told)]).size
          : ids.length;

      // Off: everything there now counts as seen, and nothing owed is sent.
      if (!notify.enabled || (kind === "held" && !notify.held)) {
        if (news) log({ kind, outcome: "off", asks });
        save(kind, { seen: ids, lastAt: state.lastAt });
        continue;
      }

      // Someone is at a page: what arrived is held, in case they were leaving.
      if (people.length > 0) {
        if (news) log({ kind, outcome: "looking", asks, viewer: names(people) });
        const fresh = ids.filter((id) => !state.seen.includes(id));
        const owedHere = (state.owed?.asks ?? []).filter(told);
        save(kind, {
          seen: ids,
          lastAt: state.lastAt,
          held: hold(held, [...fresh, ...owedHere], now),
        });
        continue;
      }

      // Nobody is there: what was held is due again, and an ask that left is forgotten.
      const seen = state.seen.filter((id) => told(id) && !held.some((each) => each.id === id));
      const fresh = ids.filter((id) => !seen.includes(id));
      const gapEnd = state.lastAt ? Date.parse(state.lastAt) + notify.minGapMinutes * 60_000 : 0;

      if (fresh.length > 0 && now.getTime() >= gapEnd) {
        const targets = core.pushTargets(SCOPE_OF[kind]);
        if (targets.length === 0) {
          log({ kind, outcome: "no_devices", asks });
          save(kind, { seen: ids, lastAt: state.lastAt });
          continue;
        }
        const at = now.toISOString();
        const owing = [...new Set([...(state.owed?.asks ?? []), ...fresh])];
        const devices = targets.map((target) => target.id);
        save(kind, {
          seen: ids,
          lastAt: at,
          owed: { asks: owing, devices, attempt: 1, at },
          tray: state.tray,
        });
        continue;
      }

      const dueAt = fresh.length > 0 ? new Date(gapEnd).toISOString() : undefined;
      if (dueAt && !state.dueAt) log({ kind, outcome: "gap", asks, next: dueAt });
      // What waited for the gap's end left before it: said once, as a message that had nothing left.
      if (!dueAt && state.dueAt) log({ kind, outcome: "nothing" });
      save(kind, { seen, lastAt: state.lastAt, owed: state.owed, dueAt, tray: state.tray });
    }
  }

  async function deliver(): Promise<void> {
    for (const kind of KINDS) await updateQuietly(kind);
    for (const kind of KINDS) {
      // Looked at for each kind, as a send of the other may have taken a while.
      const { views, badge } = look();
      const state = load(kind);
      const { owed } = state;
      const now = deps.now();
      if (!owed || Date.parse(owed.at) > now.getTime()) continue;
      const { ids, payload } = views[kind];
      const told = (id: Id) => ids.includes(id);
      // A friend's view tells what is still on the phone from the last one too, as it is now.
      const tray = [...new Set([...(state.tray ?? []), ...owed.asks])].filter(told);
      const asks = kind === "opinion" ? tray.length : ids.length;
      const base = { kind, asks, attempt: owed.attempt };

      const people = lookersFor(kind);
      if (people.length > 0) {
        log({ ...base, outcome: "looking", viewer: names(people) });
        const held = hold(
          state.held?.filter((each) => told(each.id)),
          owed.asks.filter(told),
          now,
        );
        save(kind, { ...state, seen: ids, owed: undefined, held, tray: undefined });
        continue;
      }
      const targets = core.pushTargets(SCOPE_OF[kind]).filter((t) => owed.devices.includes(t.id));
      if (!owed.asks.some(told) || targets.length === 0) {
        log({ ...base, outcome: owed.asks.some(told) ? "no_devices" : "nothing" });
        save(kind, { ...state, owed: undefined });
        continue;
      }

      // Saved first: if the host stops mid-send, the next try comes at the backoff time.
      const last = owed.attempt >= MAX_ATTEMPTS;
      const pending = { ...owed, attempt: owed.attempt + 1, at: retryAfter(owed.attempt, 0, now) };
      save(kind, { ...state, owed: last ? undefined : pending });

      const results = await send(kind, targets, payload(tray), badge, owed.attempt, asks, last);
      const retry = results.flatMap(({ target, outcome }) =>
        outcome.kind === "retry" ? [{ target, after: outcome.after ?? 0 }] : [],
      );
      // Those devices now show this count; answers that lower it update it quietly.
      const reached = results.filter((r) => r.outcome.kind === "sent").map((r) => r.target.id);
      if (reached.length > 0 && kind !== "opinion") {
        const before = loadShown(kind);
        saveShown(kind, {
          count: ids.length,
          devices: [...new Set([...(before?.devices ?? []), ...reached])],
        });
      }

      const current = load(kind);
      // The message described the window as it is now, so all of it has been told.
      current.seen = [...new Set([...current.seen, ...ids])];
      if (reached.length > 0 && kind === "opinion") current.tray = tray;
      // A change during the send may have decided on a newer message; that one stands.
      const newer =
        current.owed &&
        (current.owed.attempt !== pending.attempt || current.owed.at !== pending.at);
      if (!newer) {
        current.owed =
          retry.length > 0 && !last
            ? {
                ...pending,
                devices: retry.map((r) => r.target.id),
                at: retryAfter(owed.attempt, Math.max(0, ...retry.map((r) => r.after)), now),
              }
            : undefined;
      }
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
    const sub = contactOf();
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
            {
              keys: vapid,
              sub,
              now: deps.now(),
              timeoutMs: deps.timeoutMs,
            },
          );
        let outcome = await once();
        for (const ms of reached.has(target.id) ? [] : NEW_SUBSCRIPTION_WAITS_MS) {
          if (outcome.kind !== "gone") break;
          await wait(ms);
          outcome = await once();
        }
        const service = hostOf(target.endpoint);
        const entry: LogEntry = {
          kind,
          outcome: outcome.kind === "sent" ? "sent" : "failed",
          device: { id: target.id, label: target.label },
          attempt,
          service,
          ms: Date.now() - started,
        };
        if (asks !== undefined) entry.asks = asks;
        if ("status" in outcome && outcome.status) entry.status = outcome.status;
        if (outcome.kind === "sent" || outcome.kind === "gone")
          core.recordPush(target.id, outcome.kind);
        if (outcome.kind === "gone") entry.error = "the subscription is gone";
        if (outcome.kind === "refused") {
          entry.error = "refused";
          console.error(
            `The push service at ${service} refused a notification (status ${outcome.status}).`,
          );
        }
        if (outcome.kind === "retry") {
          const why = outcome.status ? `status ${outcome.status}` : (outcome.error ?? "no answer");
          console.warn(
            `The push service at ${service} did not take a notification (${why}); Showby will try again.`,
          );
          if (outcome.error) entry.error = outcome.error;
          if (kind !== "test" && !last) entry.next = retryAfter(attempt, outcome.after ?? 0, now);
        }
        log(entry);
        return { target, outcome };
      }),
    );
  }

  /**
   * The quiet update owed after answers: the devices showing this kind's notification get its
   * count and newest question as they are now, or word to close it at 0. Sent once, never
   * retried, and not logged: it tells nobody anything new.
   */
  async function updateQuietly(kind: Kind) {
    const shown = loadShown(kind);
    const now = deps.now();
    if (!shown?.dueAt || Date.parse(shown.dueAt) > now.getTime()) return;
    const { views, badge } = look();
    const { ids, payload } = views[kind];
    // An alert for something new takes care of a count that went back up.
    if (ids.length >= shown.count) {
      saveShown(kind, { count: shown.count, devices: shown.devices });
      return;
    }
    // A visible page already closed the notification. Sending a count would put it
    // back. A zero count also stays silent, since a background push can itself alert.
    if (ids.length === 0 || lookersFor(kind).length) {
      saveShown(kind, undefined);
      return;
    }
    const targets = core
      .pushTargets(SCOPE_OF[kind])
      .filter((target) => shown.devices.includes(target.id));
    saveShown(kind, { count: ids.length, devices: shown.devices });
    if (targets.length === 0) return;
    const vapid = await keys();
    const quiet = { ...payload([]), quiet: true, count: ids.length };
    await Promise.all(
      targets.map(async (target) => {
        const outcome = await sendPush(
          deps.fetch,
          target,
          { ...quiet, waiting: badge(target) },
          { keys: vapid, sub: contactOf(), now: deps.now(), timeoutMs: deps.timeoutMs },
        );
        if (outcome.kind === "sent" || outcome.kind === "gone")
          core.recordPush(target.id, outcome.kind);
      }),
    );
  }

  function contactOf(): string | undefined {
    const origin = core.getPrivate(ORIGIN_KEY);
    return /^(mailto:|https:)/i.test(deps.contact ?? "")
      ? deps.contact
      : origin?.startsWith("https://")
        ? origin
        : undefined;
  }

  async function testTargets(targets: PushTarget[]): Promise<number> {
    if (targets.length === 0) return 0;
    const payload = {
      kind: "test",
      title: "Showby can reach this device",
      body: "Notifications are on. You will hear when asks are waiting.",
      url: "/",
      tag: "showby-test",
    } as const;
    const results = await send("test", targets, payload, look().badge, 1, undefined, true);
    return results.filter((r) => r.outcome.kind === "sent").length;
  }

  return {
    decide,
    keys,

    /** Decide, then send what is owed now. Runs one at a time. */
    check(): Promise<void> {
      decide();
      // Ticks come in bursts; one waiting behind a running one is enough.
      queued ??= running.then(() => {
        queued = null;
        decide();
        return deliver();
      });
      running = queued.catch((error: unknown) => {
        console.error("The notifier failed:", error);
      });
      return running;
    },

    nextTick(): Date | null {
      const times: number[] = [];
      for (const kind of KINDS) {
        const state = load(kind);
        if (state.dueAt) times.push(Date.parse(state.dueAt));
        if (state.owed) times.push(Date.parse(state.owed.at));
        const quietAt = loadShown(kind)?.dueAt;
        if (quietAt) times.push(Date.parse(quietAt));
        // Something held back for a page in use: look again when its presence ends.
        if (!state.held?.length) continue;
        const people = lookersFor(kind);
        times.push(people.length ? Math.max(...people.map((l) => l.until)) : deps.now().getTime());
      }
      const snooze = core.nextSnoozeEnd();
      if (snooze) times.push(Date.parse(snooze));
      const valid = times.filter(Number.isFinite);
      return valid.length > 0 ? new Date(Math.min(...valid)) : null;
    },

    /** What arrived before the last input was seen, and so was the open ask if the input is fresh. */
    heard(scopes: readonly WatchScope[], beat: LiveBeat) {
      const inputAt = deps.now().getTime() - beat.idle;
      const ask = beat.idle < PRESENCE.seenMs ? beat.ask : undefined;
      for (const kind of KINDS) {
        const state = load(kind);
        if (!scopes.includes(SCOPE_OF[kind])) continue;
        // Opening the app dismisses the tray. A later count change must not bring it back.
        // A page nobody is at says nothing about the phone's tray.
        if (beat.idle < PRESENCE.idleMs) saveShown(kind, undefined);
        const held = state.held?.filter(
          (each) => each.id !== ask && Date.parse(each.at) >= inputAt,
        );
        // The person can open an ask while it waits for the gap or a retry.
        if (
          ask !== undefined &&
          (state.owed?.asks.includes(ask) ||
            (state.dueAt && !state.seen.includes(ask) && look().views[kind].ids.includes(ask)))
        ) {
          const asks = state.owed?.asks.filter((id) => id !== ask);
          const owed = state.owed && asks?.length ? { ...state.owed, asks } : undefined;
          const seen = state.seen.includes(ask) ? state.seen : [...state.seen, ask];
          save(kind, { ...state, held, seen, owed, tray: undefined });
          continue;
        }
        // The page closes what the phone shows, so the next view starts a message of its own.
        if (held?.length !== state.held?.length || state.tray)
          save(kind, { ...state, held, tray: undefined });
      }
    },

    /** Someone may have left a page: decide again if anything was held back. True if it did. */
    presenceEnded() {
      if (!KINDS.some((kind) => load(kind).held?.length)) return false;
      decide();
      return true;
    },

    async test(endpoint: string) {
      const target = core.pushTarget(endpoint);
      return !!target && !target.failed && (await testTargets([target])) === 1;
    },

    async testAll() {
      const targets = new Map<number, PushTarget>();
      for (const scope of ["answer", "review"] as const) {
        for (const target of core.pushTargets(scope)) targets.set(target.id, target);
      }
      return testTargets([...targets.values()]);
    },
  };
}

function hold(held: KindState["held"] = [], ids: readonly Id[], now: Date) {
  const added = [...new Set(ids)].filter((id) => !held.some((each) => each.id === id));
  return [...held, ...added.map((id) => ({ id, at: now.toISOString() }))];
}

function names(people: readonly Looking[]): string {
  const labels = [...new Set(people.map((looker) => looker.label || "a browser"))];
  if (labels.length <= 1) return labels[0] ?? "a browser";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

function hostOf(endpoint: string): string {
  return URL.parse(endpoint)?.host ?? "";
}

function retryAfter(attempts: number, asked: number, now: Date): string {
  const backoff = Math.min(60 * 2 ** (attempts - 1), 60 * 60);
  return new Date(now.getTime() + Math.max(backoff, asked) * 1000).toISOString();
}

function count(asks: readonly Ask[], one: string, many: string) {
  return named(asks, asks.length === 1 ? `an ask ${one}` : `${asks.length} asks ${many}`);
}

function named(asks: readonly { project: string }[], title: string): string {
  const [only, ...others] = new Set(asks.map((ask) => ask.project));
  if (only !== undefined && !others.length && only !== DEFAULT_PROJECT) return `${only}: ${title}`;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function iconOf(core: Core, asks: readonly { project: string }[]): { icon?: string } {
  const [only, ...others] = new Set(asks.map((ask) => ask.project));
  const icon = only !== undefined && !others.length && core.projectIconBlob(NOTIFIER, only);
  return icon ? { icon: PATHS.projectIcon(only!, icon.version) } : {};
}

function clip(text: string, most = 160): string {
  return text.length > most ? `${text.slice(0, most - 1)}…` : text;
}

const viewId = (view: StandingView): Id => `${view.share}@${view.at}`;

/**
 * "Aris gave their view", with the question and what they said; for several, "Aris and Sam gave
 * their views", a line each. It opens the newest view's ask.
 */
function opinionMessage(views: readonly StandingView[]): Omit<Payload, "icon"> {
  const newest = views.at(-1);
  const friends = [...new Set(views.map((view) => view.label))];
  const oneAsk = views.every((view) => view.askId === newest?.askId);
  const body = oneAsk
    ? [
        clip(newest?.question ?? "", 100),
        ...views.map((view) => (views.length > 1 ? `${view.label}: ${said(view)}` : said(view))),
      ]
    : views.map((view) => `${view.label} on "${clip(view.question, 40)}": ${said(view)}`);
  return {
    kind: "opinion",
    title: named(
      views,
      friends.length === 1 ? `${friends[0]} gave their view` : `${list(friends)} gave their views`,
    ),
    body: clip(body.join("\n"), 240),
    url: newest ? `/?ask=${newest.askId}` : "/",
    tag: "showby-opinion",
  };
}

/** "Keep — the old one reads better": the friend's pick and their line. */
function said(view: StandingView): string {
  return [view.pick, view.text].filter(Boolean).join(" — ");
}

function list(words: readonly string[]): string {
  return words.length <= 1
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
