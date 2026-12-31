// Queries over the client, and what keeps them fresh: every event from the
// feed refetches what it touches. Local state (a half-typed answer) lives in
// components, so a refetch never loses it.
import { isCancelledError, QueryClient, type QueryKey, useQuery } from "@tanstack/react-query";
import {
  type Ask,
  DEFAULT_SETTINGS,
  type Input,
  type MapSummary,
  type Me,
  type QueueView,
  ShowbyError,
  type ShowbyEvent,
  type Scope,
} from "@showby/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  access,
  client,
  onEvent,
  followFeed,
  onSignedOut,
  signedInAgain,
  wasSignedOut,
} from "./client.ts";
import { readRecordFilters, type RecordFilters } from "./record.ts";
import { warmArrival } from "./ahead.ts";
import { withoutAnswered } from "./queue-view.ts";
import { clearDrafts, restoreDrafts } from "./drafts.ts";
import { keys, refreshBatch, staleFor } from "./stale.ts";

export { keys, staleFor };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ShowbyError && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
      staleTime: 2_000,
    },
  },
});

// An answer has one terminal event. Its response and the socket can arrive in
// either order. Share the queue refresh while both are in flight.
const refreshing = new Map<number, Promise<void>>();

export function refreshAnswered(id: number) {
  const underway = refreshing.get(id);
  if (underway) return underway;
  // The tab can go into the background while the answer is being sent.
  void queryClient.cancelQueries({ queryKey: keys.badge });
  queryClient.setQueryData<QueueView>(keys.queue, (view) => withoutAnswered(view, id));
  const read = invalidateLive(keys.queue, true).finally(() => refreshing.delete(id));
  refreshing.set(id, read);
  return read;
}

/**
 * Settles once a query marked stale has been read from the server. Waiting on the refetch is not
 * enough: a read can fail, or wait until the query is on the page again. Data set by hand, as for
 * another answer, does not count: it can still hold what was answered.
 */
export function readAgain(queryKey: QueryKey): Promise<void> {
  const query = queryClient.getQueryCache().find({ queryKey });
  if (!query?.state.isInvalidated) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.query !== query) return;
      const read =
        event.type === "updated" && event.action.type === "success" && !event.action.manual;
      if (!read && event.type !== "removed") return;
      stop();
      resolve();
    });
  });
}

const hidden = () => document.visibilityState === "hidden";

// With no cached data, invalidating reuses the first request. Several events
// during that request need just one more read, even if the first one fails.
const followUp = new WeakSet<Promise<unknown>>();

function afterFirstRead(queryKey: QueryKey) {
  const query = queryClient.getQueryCache().find({ queryKey });
  const read = query?.promise;
  if (!query || !read || query.state.data !== undefined || followUp.has(read)) return;
  followUp.add(read);
  const again = () => {
    // A newer read or a cancelled session has already taken care of this one.
    if (query.state.fetchStatus !== "idle" || !query.isActive()) return;
    const refetch = queryKey === keys.badge ? hidden() : !hidden();
    void queryClient.invalidateQueries({ queryKey, refetchType: refetch ? "active" : "none" });
  };
  void read.then(again, (error) => {
    if (!isCancelledError(error)) again();
  });
}

function invalidateLive(queryKey: QueryKey | undefined, refetch: boolean) {
  if (refetch) {
    for (const key of [keys.queue, keys.held, keys.badge]) {
      if (!queryKey || key === queryKey) afterFirstRead(key);
    }
  } else {
    // A late success clears isInvalidated and could replace a newer badge.
    // Cancel the superseded view before leaving it stale for the next visit.
    void queryClient.cancelQueries({
      queryKey,
      predicate: (query) =>
        query.queryKey[0] === keys.queue[0] || query.queryKey[0] === keys.held[0],
    });
  }
  return queryClient.invalidateQueries({ queryKey, refetchType: refetch ? "active" : "none" });
}

/** The queue a hidden tab read for its badge, kept so that coming back shows it at once. */
let readHidden: { view: QueueView; at: number } | null = null;

/** Reads the queue for the badge alone. The take on screen stays as it is until the tab is back;
 * the pictures of the ask it will show are fetched meanwhile. */
export async function queueForBadge(): Promise<QueueView> {
  const at = Date.now();
  const view = await client.queue();
  if (hidden()) {
    readHidden = { view, at };
    const known = queryClient.getQueryData<QueueView>(keys.queue)?.window ?? [];
    const front = view.window[0];
    if (front && !known.some((ask) => ask.id === front.id)) warmArrival(front, client.fileUrl);
  }
  return view;
}

/** What the hidden tab read, if newer, stands in for the queue while it is read again. */
function showHiddenRead() {
  const state = queryClient.getQueryState<QueueView>(keys.queue);
  if (readHidden && state?.isInvalidated && readHidden.at > state.dataUpdatedAt) {
    queryClient.setQueryData(keys.queue, readHidden.view, { updatedAt: readHidden.at });
    void queryClient.invalidateQueries({ queryKey: keys.queue, refetchType: "none" });
  }
  readHidden = null;
}

function shown() {
  if (hidden()) {
    void queryClient.invalidateQueries({ queryKey: keys.badge }, { cancelRefetch: false });
  } else {
    // Disabling an observer leaves its request alive. Discard that request
    // before a visible read can overtake it, keeping the last completed count.
    void queryClient.cancelQueries({ queryKey: keys.badge });
    showHiddenRead();
    // A quick return can be within staleTime. Join any read already started by focus.
    for (const queryKey of [keys.queue, keys.held]) {
      if (queryClient.getQueryState(queryKey)?.isInvalidated) {
        void queryClient.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false });
      }
    }
  }
}

/**
 * Refetch on every event, and everything when the page comes back from being
 * put away. A hidden page only marks things stale and refetches the badge's
 * counts (refreshBatch); being shown again refetches what is stale.
 */
export function useLive(scopes: readonly Scope[]) {
  useEffect(() => followQueries(scopes), [scopes]);
}

export function followQueries(scopes: readonly Scope[]) {
  // Every listener still hears each event in order. Only query reads are batched.
  const pending: ShowbyEvent[] = [];
  const stop = onEvent((event) => {
    if (pending.push(event) !== 1) return;
    queueMicrotask(() => {
      if (!pending.length) return;
      const single = pending.length === 1 ? pending[0] : undefined;
      const queue = queryClient.getQueryState<QueueView>(keys.queue);
      const window = queue?.status === "success" ? queue.data?.window : undefined;
      for (const { key, refetch } of refreshBatch(pending.splice(0), hidden(), window)) {
        if (
          refetch &&
          key === keys.queue &&
          single?.type === "ask.answered" &&
          single.askId !== undefined
        ) {
          void refreshAnswered(single.askId);
          continue;
        }
        void invalidateLive(key, refetch);
      }
    });
  });
  const back = followFeed(scopes, () => {
    const refetch = !hidden();
    if (can(scopes, "watch")) {
      void invalidateLive(undefined, refetch);
      if (!refetch) void invalidateLive(keys.badge, true);
      return;
    }
    const affected = [];
    if (can(scopes, "answer")) affected.push(keys.queue, keys.emptyPage);
    if (can(scopes, "review")) affected.push(keys.held);
    if (can(scopes, "admin"))
      affected.push(keys.sessions, keys.passkeys, keys.tokens, keys.pushLog);
    for (const queryKey of affected) void invalidateLive(queryKey, refetch);
    if (can(scopes, "answer") || can(scopes, "review")) void invalidateLive(keys.badge, true);
  });
  // Switch between the background count and the visible queries.
  document.addEventListener("visibilitychange", shown);
  addEventListener("pageshow", shown);
  return () => {
    pending.length = 0;
    stop();
    back();
    document.removeEventListener("visibilitychange", shown);
    removeEventListener("pageshow", shown);
  };
}

// Signed out from elsewhere: what the page held belonged to that session.
onSignedOut(() => {
  if (!wasSignedOut()) return;
  clearDrafts();
  queryClient.clear();
});

/** True while the page shows the sign-in screen because this device was signed out. */
export function useSignedOut(): boolean {
  return useSyncExternalStore(onSignedOut, wasSignedOut);
}

/** Set when this device signed in on the page; the passkey offer shows while it is. */
const OFFER_PASSKEY = "showby.offerPasskey";
/** Set once this device has signed in on the page at all. */
const SIGNED_IN_HERE = "showby.signedInHere";

/** A value kept in localStorage; with storage off, nothing is kept and nothing is found. */
export function kept(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function keep(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not kept: at worst an offer shows again, or this device is not marked in a list.
  }
}

/**
 * Signed in just now: the page carries on as this person, and offers what
 * helps next time. A device that signed in with a passkey is not offered
 * another. (Being signed out already dropped what the page held.)
 */
export function signedIn(me: Me, via: "token" | "pairing" | "passkey") {
  restoreDrafts(me);
  queryClient.setQueryData(keys.me, me);
  signedInAgain();
  keep(SIGNED_IN_HERE, "1");
  keep(OFFER_PASSKEY, via === "passkey" ? null : "1");
  for (const listener of offerListeners) listener();
}

const offerListeners = new Set<() => void>();

/** True after this device signed in on the page, until the passkey offer is used or dismissed. */
export function useOfferPasskey(): boolean {
  return useSyncExternalStore(
    (listener) => {
      offerListeners.add(listener);
      return () => offerListeners.delete(listener);
    },
    () => kept(OFFER_PASSKEY) === "1",
  );
}

export function doneOfferingPasskey() {
  keep(OFFER_PASSKEY, null);
  for (const listener of offerListeners) listener();
}

/** True once this device has signed in on the page: first-run offers are slim lines, not a screen. */
export function signedInHere(): boolean {
  return kept(SIGNED_IN_HERE) === "1";
}

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      const me = await client.me().catch((error) => {
        if (error instanceof ShowbyError && error.code === "unauthorized") clearDrafts();
        throw error;
      });
      restoreDrafts(me);
      if (!me.open) access.signedIn();
      return me;
    },
    retry: false,
    staleTime: 60_000,
  });
}

export const quickQuery = {
  queryKey: keys.quick,
  queryFn: async () => (await client.quick()).asks,
};
export const heldQuery = { queryKey: keys.held, queryFn: async () => (await client.held()).asks };
export const detailQuery = (id: number) => ({
  queryKey: keys.ask(id),
  queryFn: () => client.getAsk({ id }),
});
export const mapsQuery = {
  queryKey: keys.maps,
  queryFn: async () => (await client.listMaps()).maps,
};
export const mapQuery = (project: string, name: string) => ({
  queryKey: keys.map(project, name),
  queryFn: () => client.getMap({ project, map: name }),
  retry: false,
});
export const firstMap = (maps: MapSummary[]) => maps.find((m) => m.unseen > 0) ?? maps[0];
export const hallQuery = {
  queryKey: keys.hall,
  queryFn: async () => (await client.hall()).entries,
};

const PAGE = 50;
type ListFilters = Omit<NonNullable<Input<"listAsks">>, "before" | "limit">;
export function recordList(shown: RecordFilters) {
  return {
    key: [...keys.asks, "record", shown],
    filters: {
      search: shown.q,
      project: shown.project,
      state: shown.state,
      favorites: shown.favorites,
    },
  };
}
export function fyiList(raw: string) {
  const search = new URLSearchParams(raw);
  const project = search.get("project") || undefined;
  const lane = (project && search.get("lane")) || undefined;
  return {
    key: [...keys.asks, "fyi", project, lane],
    filters: { kind: "fyi" as const, project, lane },
  };
}
type List = { key: readonly unknown[]; filters: ListFilters };
export function firstRows(path: string, search: string) {
  return askListQuery(
    path === "/record" ? recordList(readRecordFilters(search)) : fyiList(search),
    PAGE,
  );
}

function askListQuery({ key, filters }: List, count: number) {
  return {
    queryKey: [...key, count],
    queryFn: async () => {
      const asks: Ask[] = [];
      let next: number | undefined;
      do {
        const limit = Math.min(200, count - asks.length);
        const page = await client.listAsks({ ...filters, before: next, limit });
        asks.push(...page.asks);
        next = page.next;
      } while (next !== undefined && asks.length < count);
      return { asks, next };
    },
  };
}

/** Asks, newest first, 50 more each time. A refetch reads up to 200 at once. */
export function useAskList(request: List) {
  const id = JSON.stringify(request.key);
  const [wanted, setWanted] = useState({ id, count: PAGE });
  const count = wanted.id === id ? wanted.count : PAGE;
  const list = useQuery({
    ...askListQuery(request, count),
    // Rows already shown stay while more load; other filters start empty.
    placeholderData: (previous, query) =>
      query && JSON.stringify(query.queryKey.slice(0, -1)) === id ? previous : undefined,
  });
  return {
    ...list,
    asks: list.data?.asks ?? [],
    more: list.data?.next !== undefined,
    loadingMore: list.isPlaceholderData,
    showMore: () => setWanted({ id, count: count + PAGE }),
  };
}

export function can(scopes: readonly Scope[] | undefined, scope: Scope) {
  return !!scopes?.includes(scope);
}

export function useSettings(enabled = true) {
  return useQuery({
    queryKey: keys.settings,
    queryFn: () => client.getSettings(),
    enabled,
    placeholderData: DEFAULT_SETTINGS,
  });
}

export function useThemes(enabled = true) {
  return useQuery({
    queryKey: keys.themes,
    queryFn: async () => (await client.listThemes()).themes,
    enabled,
  });
}

/** Every project with its counts. Needs `watch`. */
export function useProjects(enabled = true) {
  return useQuery({
    queryKey: keys.projects,
    queryFn: async () => (await client.listProjects()).projects,
    enabled,
  });
}

/** Pause or resume a project, or set or lift the focus, and refetch what they decide. */
export async function changeProjects(
  change: { pause: string } | { resume: string } | { focus: string | null },
) {
  if ("pause" in change) await client.setProject({ name: change.pause, paused: true });
  else if ("resume" in change) await client.setProject({ name: change.resume, paused: false });
  else await client.setFocus({ project: change.focus });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.queue }),
    queryClient.invalidateQueries({ queryKey: keys.projects }),
  ]);
  void queryClient.invalidateQueries({ queryKey: keys.asks });
}

/** Plain words for any error, with its hint when it has one. */
export function describe(error: unknown): { message: string; hint?: string } {
  if (error instanceof ShowbyError) return { message: error.message, hint: error.hint };
  if (error instanceof Error) return { message: error.message };
  return { message: String(error) };
}

/** The maps the token may read, newest change first; the menu counts their unseen changes. */
export function useMapList(enabled = true) {
  return useQuery({
    ...mapsQuery,
    enabled,
  });
}

/** The hall of fame's entries, newest put in first. Its count shows in the rail and the menu. */
export function useHall(enabled = true) {
  return useQuery({
    ...hallQuery,
    enabled,
  });
}
