// The query keys, and what each event from the feed makes stale. Pure, so it
// is tested without a browser.
import type { ShowbyEvent } from "@showby/protocol";

export const keys = {
  me: ["me"] as const,
  queue: ["queue"] as const,
  held: ["held"] as const,
  quick: ["quick"] as const,
  ask: (id: number) => ["ask", id] as const,
  asks: ["asks"] as const,
  settings: ["settings"] as const,
  themes: ["themes"] as const,
  plugins: ["plugins"] as const,
  tokens: ["tokens"] as const,
  projects: ["projects"] as const,
  sessions: ["sessions"] as const,
  passkeys: ["passkeys"] as const,
  /** The empty queue's backdrop and words. */
  emptyPage: ["empty"] as const,
  /** The last answers beside the empty queue; under `asks`, so every ask event refreshes them. */
  lastAnswers: ["asks", "last"] as const,
  /** The counts the tab and app icon show: small, so a hidden tab fetches only these. */
  badge: ["badge"] as const,
  /** Every map: the list, and each map under it. */
  maps: ["maps"] as const,
  map: (project: string, name: string) => ["maps", project, name] as const,
  /** The deleted maps, under `maps` so a map event refreshes them too. */
  deletedMaps: ["maps", { deleted: true }] as const,
  /** The hall of fame: asks the person marked as models. */
  hall: ["hall"] as const,
  /** The notification log, read only while it is open. */
  pushLog: ["push", "log"] as const,
};

/** What a feed event makes stale. */
export function staleFor(event: Pick<ShowbyEvent, "type" | "askId">): (readonly unknown[])[] {
  if (event.type === "settings.changed")
    return [keys.settings, keys.queue, keys.held, keys.quick, keys.pushLog];
  if (event.type === "theme.changed") return [keys.themes, keys.settings];
  if (event.type === "plugin.changed") return [keys.plugins];
  if (event.type === "device.paired") return [keys.sessions];
  if (event.type === "empty.changed") return [keys.emptyPage];
  if (event.type === "map.changed" || event.type === "map.seen") return [keys.maps];
  if (event.type === "hall.changed") {
    return event.askId === undefined ? [keys.hall] : [keys.hall, keys.ask(event.askId)];
  }
  // Pause and focus decide the window, and every place an ask stands.
  if (
    event.type === "project.paused" ||
    event.type === "project.resumed" ||
    event.type === "focus.changed"
  )
    return [keys.queue, keys.quick, keys.projects, keys.asks, keys.pushLog];
  const touched: (readonly unknown[])[] = [
    keys.queue,
    keys.held,
    keys.quick,
    keys.asks,
    keys.projects,
    keys.pushLog,
  ];
  if (event.askId !== undefined) touched.push(keys.ask(event.askId));
  return touched;
}

/** A hidden page refetches only the badge, which reads the queue once and leaves the take on screen
 * as it is (`queueForBadge`); nothing else is pulled in the background. */
export function refreshFor(
  event: Pick<ShowbyEvent, "type" | "askId">,
  hidden: boolean,
): { key: readonly unknown[]; refetch: boolean }[] {
  const touched = staleFor(event);
  const plan = touched.map((key) => ({ key, refetch: !hidden }));
  if (touched.includes(keys.queue) || touched.includes(keys.held)) {
    plan.push({ key: keys.badge, refetch: true });
  }
  return plan;
}

/** One read per affected query for a page of feed events. The first socket
 * message can replay the creation of an ask already in the initial window. */
export function refreshBatch(
  events: readonly Pick<ShowbyEvent, "type" | "askId">[],
  hidden: boolean,
  window: readonly { id: number }[] = [],
) {
  const plan = new Map<string, ReturnType<typeof refreshFor>[number]>();
  for (const event of events) {
    for (const step of refreshFor(event, hidden)) {
      if (
        step.key === keys.queue &&
        event.type === "ask.created" &&
        window.some((ask) => ask.id === event.askId)
      )
        continue;
      plan.set(JSON.stringify(step.key), step);
    }
  }
  return [...plan.values()];
}
