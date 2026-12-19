// Times an agent types: --until a clock time or a date and time, in this machine's local time,
// or --for a while. The server takes the moment (or the minutes) and keeps the limit of a year.
import { NOT_NOW_MAX_MINUTES } from "@showby/protocol";
import { EXIT, Exit } from "./context.ts";

export const UNTIL_FORMS =
  "18:30, 6:30pm, tomorrow 09:00, 2026-12-24 09:00, or a full ISO time such as 2026-12-24T09:00:00Z";
export const FOR_FORMS = "20m, 2h, 1h30m or 1d";

const pad = (n: number) => String(n).padStart(2, "0");

/** A clock time "18:30" or "6:30pm", as hours and minutes, or undefined. */
function clock(text: string): [number, number] | undefined {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(text);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  return hour < 24 && minute < 60 ? [hour, minute] : undefined;
}

/** The moment `text` names, in local time, or undefined when it names none. */
export function readUntil(text: string, now: Date): Date | undefined {
  const value = text.trim();
  // A time with its zone says exactly when.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? undefined : at;
  }
  const dated = /^(\d{4})-(\d{2})-(\d{2})[ T](.+)$/.exec(value);
  if (dated) {
    const time = clock(dated[4]!);
    if (!time) return undefined;
    const [y, mo, d] = [Number(dated[1]), Number(dated[2]) - 1, Number(dated[3])];
    const at = new Date(y, mo, d, time[0], time[1]);
    // A day that does not exist, such as 2026-02-30, rolls over: refuse it.
    return at.getFullYear() === y && at.getMonth() === mo && at.getDate() === d ? at : undefined;
  }
  const day = /^(today|tomorrow)\s+(.+)$/i.exec(value);
  const time = clock(day ? day[2]! : value);
  if (!time) return undefined;
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), time[0], time[1]);
  // A bare clock time already past today means tomorrow; by calendar day, for summer time.
  const ahead = day ? (day[1]!.toLowerCase() === "tomorrow" ? 1 : 0) : at <= now ? 1 : 0;
  at.setDate(at.getDate() + ahead);
  if (ahead > 0) at.setHours(time[0], time[1], 0, 0);
  return at;
}

/** Minutes in "20m", "2h", "1h30m" or "1d", or undefined. */
export function readFor(text: string): number | undefined {
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m(?:in)?)?$/i.exec(text.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return undefined;
  return Number(m[1] ?? 0) * 24 * 60 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** What `--until` or `--for` asks for, checked here so a mistake is said before anything is sent. */
export function snoozeTime(
  command: string,
  values: { until?: string; for?: string },
  now: Date,
  flags = { until: "--until", for: "--for" },
): { until: string } | { minutes: number } {
  if (values.until !== undefined && values.for !== undefined) {
    throw new Exit(EXIT.error, `Give ${flags.until} or ${flags.for}, not both.`);
  }
  if (values.for !== undefined) {
    const minutes = readFor(values.for);
    if (minutes === undefined) {
      throw new Exit(
        EXIT.error,
        `showby ${command} cannot read ${flags.for} ${JSON.stringify(values.for)}. Give a while such as ${FOR_FORMS}.`,
      );
    }
    if (minutes <= 0 || minutes > NOT_NOW_MAX_MINUTES) {
      throw new Exit(EXIT.refused, `${flags.for} is at most a year and more than 0 minutes.`);
    }
    return { minutes };
  }
  const at = readUntil(values.until ?? "", now);
  if (!at) {
    throw new Exit(
      EXIT.error,
      `showby ${command} cannot read ${flags.until} ${JSON.stringify(values.until)}. Give a time in this machine's local time, such as ${UNTIL_FORMS}.`,
    );
  }
  if (at <= now) {
    throw new Exit(
      EXIT.refused,
      `${values.until} (${whenWords(at.toISOString(), now)}) has already passed, so nothing was put back. Give a time still to come.`,
    );
  }
  if (at.getTime() - now.getTime() > NOT_NOW_MAX_MINUTES * 60_000) {
    throw new Exit(
      EXIT.refused,
      `${values.until} is more than a year away; put it back for at most a year.`,
    );
  }
  return { until: at.toISOString() };
}

/** A moment in local time: "18:30 today", "09:00 tomorrow" or "2026-12-24 09:00". */
export function whenWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (day(at) === day(now)) return `${time} today`;
  if (day(at) === day(tomorrow)) return `${time} tomorrow`;
  return `${day(at)} ${time}`;
}
