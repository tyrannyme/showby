// The fyi list's rules, apart from the page so they can be tested alone.
import type { Ask } from "@showby/protocol";

/** The list's address, showing only a project, or one of its lanes. */
export function fyiHref(project?: string, lane?: string): string {
  const params = new URLSearchParams();
  if (project) params.set("project", project);
  if (project && lane) params.set("lane", lane);
  const query = params.toString();
  return `/fyi${query ? `?${query}` : ""}`;
}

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

/** What comes before the first ": ", when that is short: "Twilight landed: dusk only darkens". */
export function headline(line: string): { head?: string; rest: string } {
  const at = line.indexOf(": ");
  if (at <= 0 || at > HEAD_MAX) return { rest: line };
  const rest = line.slice(at + 2).trim();
  if (!rest) return { rest: line };
  return { head: line.slice(0, at), rest };
}

/** The few words the list shows: the headline, or the first sentence of a line without one. */
export function shortLine(line: string): string {
  return headline(line).head ?? line.split(/(?<=[.!?])\s/, 1)[0]!.replace(/\.$/, "");
}

/** The fyi whose picture stands for a block, and which of its files: the newest that has one. */
export function leadPicture(asks: readonly Ask[]): { ask: Ask; index: number } | undefined {
  for (const ask of asks) {
    const index = ask.files.findIndex(
      (file) => file.kind === "picture" || (file.kind === "clip" && file.poster !== undefined),
    );
    if (index >= 0) return { ask, index };
  }
  return undefined;
}

export interface FyiBlock {
  project: string;
  asks: Ask[];
}

export interface FyiDay {
  /** The local date, YYYY-MM-DD, which keys the day. */
  date: string;
  label: string;
  blocks: FyiBlock[];
}

/** The local date something was told on, YYYY-MM-DD: the day it is grouped under. */
export function toldOn(ask: Ask): string {
  const then = Date.parse(ask.createdAt);
  return Number.isNaN(then) ? ask.createdAt : localDate(then);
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

/** Days, each with one block per project; the project told about last comes first. */
export function groupFyis(asks: readonly Ask[], now: number = Date.now()): FyiDay[] {
  const days: FyiDay[] = [];
  for (const ask of asks) {
    const date = toldOn(ask);
    let day = days.at(-1);
    if (day?.date !== date) {
      day = { date, label: dayLabel(ask.createdAt, now), blocks: [] };
      days.push(day);
    }
    const block = day.blocks.find((each) => each.project === ask.project);
    if (block) block.asks.push(ask);
    else day.blocks.push({ project: ask.project, asks: [ask] });
  }
  return days;
}
