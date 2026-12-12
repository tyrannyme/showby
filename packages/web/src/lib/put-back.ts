// "Not now" asks how long. The presets follow T3 Code's snooze: a fixed time from now, or a
// local time on a day, soonest first, one per minute, leaving out a time already past.
import { NOT_NOW_MAX_MINUTES } from "@showby/protocol";

export type PresetDay = "today" | "tomorrow" | "monday";

export type Preset =
  | { kind: "after"; minutes: number }
  | { kind: "at"; day: PresetDay; time: `${number}:${number}` };

/** After the setting's own time (`notNowMinutes`), which comes first. */
export const PRESETS: readonly Preset[] = [
  { kind: "after", minutes: 60 },
  { kind: "after", minutes: 180 },
  { kind: "at", day: "today", time: "18:00" },
  { kind: "at", day: "tomorrow", time: "09:00" },
  { kind: "at", day: "monday", time: "09:00" },
];

export interface PutBackChoice {
  id: string;
  /** "In 1 hour", "This evening", "Tomorrow", "Next week". */
  label: string;
  /** When it comes back, in the person's own time: "18:00", or "Mon 09:00" on another day. */
  when: string;
  until: Date;
  preset: Preset;
}

export type TimeFormat = (date: Date) => string;

export const timeOfDay: TimeFormat = (date) =>
  date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const weekday = (date: Date) => date.toLocaleDateString(undefined, { weekday: "short" });

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "3 hours", "90 minutes", "2 days": the largest unit that divides evenly. */
export function duration(minutes: number): string {
  if (minutes % (24 * 60) === 0) return plural(minutes / (24 * 60), "day");
  if (minutes % 60 === 0) return plural(minutes / 60, "hour");
  return plural(minutes, "minute");
}

// By calendar day, not 24 hours: a day that loses an hour to summer time is 23 hours long.
function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function daysAhead(day: PresetDay, now: Date): number {
  if (day === "today") return 0;
  if (day === "tomorrow") return 1;
  return (1 - now.getDay() + 7) % 7 || 7;
}

function labelOf(preset: Preset, ahead: number): string {
  if (preset.kind === "after") return `In ${duration(preset.minutes)}`;
  if (ahead === 0) {
    const hour = Number(preset.time.slice(0, 2));
    return hour < 12 ? "This morning" : hour < 17 ? "This afternoon" : "This evening";
  }
  // A Monday seen from a Sunday is tomorrow.
  return ahead === 1 ? "Tomorrow" : "Next week";
}

/** One preset as it stands at `now`, or null for a time today that has passed. */
export function resolvePreset(
  preset: Preset,
  now: Date,
  format: TimeFormat = timeOfDay,
): PutBackChoice | null {
  let until: Date;
  let ahead = 0;
  if (preset.kind === "after") {
    until = new Date(now.getTime() + preset.minutes * 60_000);
  } else {
    ahead = daysAhead(preset.day, now);
    until = addDays(now, ahead);
    until.setHours(Number(preset.time.slice(0, 2)), Number(preset.time.slice(3)), 0, 0);
    if (until.getTime() <= now.getTime()) return null;
  }
  const label = labelOf(preset, ahead);
  // "This evening" and "Tomorrow" name the day; anything else on another day says which.
  const namesDay = preset.kind === "at" && label !== "Next week";
  const time = format(until);
  return {
    id: preset.kind === "after" ? `after:${preset.minutes}` : `at:${preset.day}:${preset.time}`,
    label,
    when: namesDay || sameDay(until, now) ? time : `${weekday(until)} ${time}`,
    until,
    preset,
  };
}

/** The choices under "Not now": the setting's time first, then the presets, soonest first. */
export function putBackChoices(
  now: Date,
  firstMinutes: number,
  format: TimeFormat = timeOfDay,
): PutBackChoice[] {
  const presets: Preset[] = [{ kind: "after", minutes: firstMinutes }, ...PRESETS];
  // By minute, so a time from now (which keeps the clock's seconds) and a set time in the
  // same minute tie, and the stable sort keeps the one listed first.
  const minute = (choice: PutBackChoice) => Math.floor(choice.until.getTime() / 60_000);
  const seen = new Set<number>();
  return presets
    .flatMap((preset) => resolvePreset(preset, now, format) ?? [])
    .toSorted((a, b) => minute(a) - minute(b))
    .filter((choice) => {
      if (seen.has(minute(choice))) return false;
      seen.add(minute(choice));
      return true;
    });
}

/**
 * The minutes to send for a choice picked at `now`. A time from now starts when it is picked;
 * a set time keeps the time shown. Null when that time has passed while the list was open.
 */
export function minutesFor(choice: PutBackChoice, now: Date): number | null {
  if (choice.preset.kind === "after") return choice.preset.minutes;
  const minutes = (choice.until.getTime() - now.getTime()) / 60_000;
  return minutes > 0 ? minutes : null;
}

export type Unit = "minutes" | "hours" | "days";

export type CustomInput =
  | { mode: "for"; amount: string; unit: Unit }
  /** As `<input type="datetime-local">` gives it: "2026-12-14T09:30". */
  | { mode: "until"; at: string };

const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60, days: 24 * 60 };

/** A time the person typed, as minutes from `now`, or what is wrong with it in plain words. */
export function resolveCustom(
  input: CustomInput,
  now: Date,
): { minutes: number; until: Date } | { problem: string } {
  let minutes: number;
  if (input.mode === "for") {
    const amount = Number(input.amount);
    if (input.amount.trim() === "" || !Number.isFinite(amount) || amount <= 0) {
      return { problem: "Needs a number above 0." };
    }
    minutes = amount * UNIT_MINUTES[input.unit];
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(input.at);
    if (!match) return { problem: "Pick a day and a time." };
    const [, y, mo, d, h, mi] = match.map(Number) as number[];
    const at = new Date(y!, mo! - 1, d!, h!, mi!);
    // A date that rolls over, or a time skipped when the clocks go forward, is not a time.
    if (at.getDate() !== d || at.getHours() !== h || at.getMinutes() !== mi) {
      return { problem: "That time does not exist here. Pick another." };
    }
    minutes = (at.getTime() - now.getTime()) / 60_000;
    if (minutes <= 0) return { problem: "Pick a time after now." };
  }
  if (minutes > NOT_NOW_MAX_MINUTES) return { problem: "At most a year from now." };
  return { minutes, until: new Date(now.getTime() + minutes * 60_000) };
}

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/** When a put-back ask returns, for the notice: "18:00", "Mon 09:00", or "14 Jan 09:00". */
export function returnsWords(until: Date, now: Date, format: TimeFormat = timeOfDay): string {
  const time = format(until);
  if (sameDay(until, now)) return time;
  if (sameDay(until, addDays(now, 1))) return `tomorrow ${time}`;
  if (until.getTime() - now.getTime() < 6 * 24 * 60 * 60_000) return `${weekday(until)} ${time}`;
  const date = until.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${date} ${time}`;
}

/** What `<input type="datetime-local">` shows for a date: "2026-12-14T09:30", local. */
const two = (n: number) => String(n).padStart(2, "0");

export function localInput(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}
