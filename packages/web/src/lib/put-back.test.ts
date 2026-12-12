import { describe, expect, test } from "bun:test";
import {
  duration,
  localInput,
  minutesFor,
  putBackChoices,
  resolveCustom,
  resolvePreset,
  returnsWords,
} from "./put-back.ts";

// Local times, so the tests hold in any time zone. 12 December 2026 is a Saturday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const hhmm = (date: Date) =>
  `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
const shown = (now: Date, first = 30) =>
  putBackChoices(now, first, hhmm).map((choice) => `${choice.label} · ${choice.when}`);

describe("the choices under Not now", () => {
  test("the setting's time first, then T3 Code's presets, soonest first", () => {
    expect(shown(at(12, 10))).toEqual([
      "In 30 minutes · 10:30",
      "In 1 hour · 11:00",
      "In 3 hours · 13:00",
      "This evening · 18:00",
      "Tomorrow · 09:00",
      "Next week · Mon 09:00",
    ]);
  });

  test("a time today that has passed is left out", () => {
    expect(shown(at(12, 22))).toEqual([
      "In 30 minutes · 22:30",
      "In 1 hour · 23:00",
      "In 3 hours · Sun 01:00",
      "Tomorrow · 09:00",
      "Next week · Mon 09:00",
    ]);
    expect(resolvePreset({ kind: "at", day: "today", time: "18:00" }, at(12, 18), hhmm)).toBeNull();
  });

  test("one row per minute: the one listed first stays", () => {
    // The setting at an hour is the hour.
    expect(shown(at(12, 10), 60)).toEqual([
      "In 1 hour · 11:00",
      "In 3 hours · 13:00",
      "This evening · 18:00",
      "Tomorrow · 09:00",
      "Next week · Mon 09:00",
    ]);
    // Three hours from 15:00 is this evening.
    expect(shown(at(12, 15))).toContain("In 3 hours · 18:00");
    expect(shown(at(12, 15))).not.toContain("This evening · 18:00");
    // On a Sunday, Monday is tomorrow.
    expect(shown(at(13, 10))).toEqual([
      "In 30 minutes · 10:30",
      "In 1 hour · 11:00",
      "In 3 hours · 13:00",
      "This evening · 18:00",
      "Tomorrow · 09:00",
    ]);
  });

  test("on a Monday morning, Monday is next week's", () => {
    expect(shown(at(14, 8)).at(-1)).toBe("Next week · Mon 09:00");
    const monday = putBackChoices(at(14, 8), 30, hhmm).at(-1)!;
    expect(monday.until).toEqual(at(21, 9));
  });

  test("durations read in their largest whole unit", () => {
    expect(duration(30)).toBe("30 minutes");
    expect(duration(1)).toBe("1 minute");
    expect(duration(90)).toBe("90 minutes");
    expect(duration(180)).toBe("3 hours");
    expect(duration(2880)).toBe("2 days");
  });
});

describe("what is sent", () => {
  test("a time from now starts when it is picked; a set time keeps the time shown", () => {
    const [soon, , , evening] = putBackChoices(at(12, 10), 30, hhmm);
    expect(minutesFor(soon!, at(12, 10, 5))).toBe(30);
    expect(minutesFor(evening!, at(12, 10, 5))).toBe(475);
    expect(minutesFor(evening!, at(12, 18))).toBeNull();
  });

  test("a time typed in: for a while, or until a day and time", () => {
    const now = at(12, 10);
    expect(resolveCustom({ mode: "for", amount: "2", unit: "hours" }, now)).toEqual({
      minutes: 120,
      until: at(12, 12),
    });
    expect(resolveCustom({ mode: "for", amount: "1.5", unit: "days" }, now)).toMatchObject({
      minutes: 2160,
    });
    expect(resolveCustom({ mode: "until", at: "2026-12-12T10:45" }, now)).toEqual({
      minutes: 45,
      until: at(12, 10, 45),
    });
  });

  test("what cannot be a time says so", () => {
    const now = at(12, 10);
    const problem = (input: Parameters<typeof resolveCustom>[0]) =>
      "problem" in resolveCustom(input, now) ? resolveCustom(input, now) : null;
    expect(problem({ mode: "for", amount: "", unit: "hours" })).toEqual({
      problem: "Needs a number above 0.",
    });
    expect(problem({ mode: "for", amount: "0", unit: "minutes" })).not.toBeNull();
    expect(problem({ mode: "for", amount: "-3", unit: "minutes" })).not.toBeNull();
    expect(problem({ mode: "for", amount: "366", unit: "days" })).toEqual({
      problem: "At most a year from now.",
    });
    expect(problem({ mode: "until", at: "" })).toEqual({ problem: "Pick a day and a time." });
    expect(problem({ mode: "until", at: "2026-12-12T09:59" })).toEqual({
      problem: "Pick a time after now.",
    });
    expect(problem({ mode: "until", at: "2027-02-30T09:00" })).not.toBeNull();
    expect(problem({ mode: "until", at: "2028-01-01T09:00" })).toEqual({
      problem: "At most a year from now.",
    });
  });

  test("the field's value and the notice's words are local", () => {
    expect(localInput(at(12, 9, 5))).toBe("2026-12-12T09:05");
    const now = at(12, 10);
    expect(returnsWords(at(12, 18), now, hhmm)).toBe("18:00");
    expect(returnsWords(at(13, 9), now, hhmm)).toBe("tomorrow 09:00");
    expect(returnsWords(at(14, 9), now, hhmm)).toMatch(/^Mon 09:00$/);
  });
});
