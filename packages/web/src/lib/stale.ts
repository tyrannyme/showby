// The query keys, and what each event from the feed makes stale. Pure, so it
// is tested without a browser.
import type { ShowbyEvent } from "@showby/protocol";

export const keys = {
  me: ["me"] as const,
  queue: ["queue"] as const,
  held: ["held"] as const,
  ask: (id: number) => ["ask", id] as const,
  asks: ["asks"] as const,
  settings: ["settings"] as const,
  themes: ["themes"] as const,
  plugins: ["plugins"] as const,
  tokens: ["tokens"] as const,
  projects: ["projects"] as const,
  sessions: ["sessions"] as const,
  passkeys: ["passkeys"] as const,
  /** The empty queue's backdrop and words (T3). */
  emptyPage: ["empty"] as const,
  /** The last answers beside the empty queue; under `asks`, so every ask event refreshes them. */
  lastAnswers: ["asks", "last"] as const,
  /** The counts the tab and app icon show (N5): small, so a hidden tab fetches only these. */
  badge: ["badge"] as const,
  /** The notification log, read only while it is open. */
  pushLog: ["push", "log"] as const,
};

/** What a feed event makes stale. */
export function staleFor(event: Pick<ShowbyEvent, "type" | "askId">): (readonly unknown[])[] {
  if (event.type === "settings.changed")
    return [keys.settings, keys.queue, keys.held, keys.pushLog];
  if (event.type === "theme.changed") return [keys.themes, keys.settings];
  if (event.type === "plugin.changed") return [keys.plugins];
  if (event.type === "device.paired") return [keys.sessions];
  if (event.type === "empty.changed") return [keys.emptyPage];
  // Pause and focus decide the window, and every place an ask stands.
  if (
    event.type === "project.paused" ||
    event.type === "project.resumed" ||
    event.type === "focus.changed"
  )
    return [keys.queue, keys.projects, keys.asks, keys.pushLog];
  const touched: (readonly unknown[])[] = [
    keys.queue,
    keys.held,
    keys.asks,
    keys.projects,
    keys.pushLog,
  ];
  if (event.askId !== undefined) touched.push(keys.ask(event.askId));
  return touched;
}

/**
 * What to do after a feed event: every key it makes stale is marked, but a
 * hidden page refetches only the badge's counts. Everything else waits until
 * the page is shown again (refetchOnWindowFocus), so a background tab never
 * pulls asks, takes or media nobody is looking at.
 */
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
