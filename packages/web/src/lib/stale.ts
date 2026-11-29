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
