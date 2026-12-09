// The fyi list's rules (F3), apart from the page so they can be tested alone.
import type { Ask } from "@showby/protocol";

/** What the list shows: an fyi replaced by a newer one, or taken back, is only in the record. */
export function shownFyis(asks: readonly Ask[]): Ask[] {
  return asks.filter((ask) => ask.state === "unseen" || ask.state === "seen");
}

/** The newest unseen fyi among those shown, to mark everything up to it seen. */
export function newestUnseen(asks: readonly Ask[]): number | undefined {
  let newest: number | undefined;
  for (const ask of asks) {
    if (ask.state === "unseen" && (newest === undefined || ask.id > newest)) newest = ask.id;
  }
  return newest;
}

/** The longest lead a line may have before its colon and still count as a headline. */
const HEAD_MAX = 60;

/**
 * A line's headline: what comes before its first ": ", when that is short, as in
 * "Twilight landed: dusk only darkens". A line without one is all rest.
 */
export function headline(line: string): { head?: string; rest: string } {
  const at = line.indexOf(": ");
  if (at <= 0 || at > HEAD_MAX) return { rest: line };
  const rest = line.slice(at + 2).trim();
  if (!rest) return { rest: line };
  return { head: line.slice(0, at), rest };
}

export interface FyiRun {
  project: string;
  lane: string;
  asks: Ask[];
}

export interface FyiDay {
  /** The local date, YYYY-MM-DD, which keys the day. */
  date: string;
  label: string;
  runs: FyiRun[];
}

function localDate(time: number): string {
  const day = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** "Today", "Yesterday", "Dec 6", or "Dec 6, 2025" in another year. */
export function dayLabel(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const date = localDate(then);
  if (date === localDate(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date === localDate(yesterday.getTime())) return "Yesterday";
  const year = new Date(then).getFullYear() !== new Date(now).getFullYear();
  return new Date(then).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year && { year: "numeric" }),
  });
}

/** The local time of day, "09:47". */
export function timeOfDay(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return iso;
  return `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}`;
}

/**
 * The list in days, and each day in runs of one lane, keeping the order given
 * (newest first). A lane that comes back after another starts a new run, so
 * nothing moves out of time order.
 */
export function groupFyis(asks: readonly Ask[], now: number = Date.now()): FyiDay[] {
  const days: FyiDay[] = [];
  for (const ask of asks) {
    const then = Date.parse(ask.createdAt);
    const date = Number.isNaN(then) ? ask.createdAt : localDate(then);
    let day = days.at(-1);
    if (day?.date !== date) {
      day = { date, label: dayLabel(ask.createdAt, now), runs: [] };
      days.push(day);
    }
    const run = day.runs.at(-1);
    if (run && run.project === ask.project && run.lane === ask.lane) run.asks.push(ask);
    else day.runs.push({ project: ask.project, lane: ask.lane, asks: [ask] });
  }
  return days;
}
