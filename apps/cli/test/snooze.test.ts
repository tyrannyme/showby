import { describe, expect, test } from "bun:test";
import { ShowbyError } from "@showby/protocol";
import { readFor, readUntil, whenWords } from "../src/when.ts";
import { fakeClient, harness, makeAsk } from "./helpers.ts";

// Local times built with the local constructor, so the tests hold in any time zone.
const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const NOW = local(2026, 12, 19, 16, 0);

describe("times an agent types", () => {
  test("a clock time is today, or tomorrow once it has passed, in local time", () => {
    expect(readUntil("18:18", NOW)).toEqual(local(2026, 12, 19, 18, 18));
    expect(readUntil("6:18pm", NOW)).toEqual(local(2026, 12, 19, 18, 18));
    expect(readUntil("09:00", NOW)).toEqual(local(2026, 12, 20, 9, 0));
    expect(readUntil("tomorrow 9:00am", NOW)).toEqual(local(2026, 12, 20, 9, 0));
    expect(readUntil("today 09:00", NOW)).toEqual(local(2026, 12, 19, 9, 0));
    expect(readUntil("12:00am", NOW)).toEqual(local(2026, 12, 20, 0, 0));
    expect(readUntil("2026-12-31 23:59", NOW)).toEqual(local(2026, 12, 31, 23, 59));
    expect(readUntil("2026-12-24T09:00", NOW)).toEqual(local(2026, 12, 24, 9, 0));
    expect(readUntil("2026-12-24T09:00:00Z", NOW)?.toISOString()).toBe("2026-12-24T09:00:00.000Z");
    expect(readUntil("2026-12-24T09:00:00+02:00", NOW)?.toISOString()).toBe(
      "2026-12-24T07:00:00.000Z",
    );
    for (const bad of ["", "soon", "25:00", "18:60", "13:00pm", "2026-02-30 09:00", "18"]) {
      expect(readUntil(bad, NOW)).toBeUndefined();
    }
  });

  test("a while is minutes, hours and days, and a moment reads as today, tomorrow or a date", () => {
    expect(["20m", "2h", "1h30m", "1d", "45min"].map(readFor)).toEqual([20, 120, 90, 1440, 45]);
    expect(["", "2", "h", "2 hours", "-5m"].map(readFor)).toEqual(Array(5).fill(undefined));
    expect(whenWords(local(2026, 12, 19, 18, 18).toISOString(), NOW)).toBe("18:18 today");
    expect(whenWords(local(2026, 12, 20, 9, 5).toISOString(), NOW)).toBe("09:05 tomorrow");
    expect(whenWords(local(2027, 1, 2, 9, 0).toISOString(), NOW)).toBe("2027-01-02 09:00");
  });
});

describe("showby snooze and unsnooze", () => {
  test("put back asks by id until a time, saying each one's time and how to bring them back", async () => {
    const until = new Date(Date.now() + 2 * 3600_000).toISOString();
    const client = fakeClient({
      snoozeAsks: () => ({
        asks: [
          makeAsk({
            id: 4,
            question: "Which loop?",
            place: "snoozed",
            snoozedUntil: until,
            snoozedBy: "agent",
          }),
        ],
        left: [{ ask: makeAsk({ id: 5 }), why: "the person put it back themselves" }],
      }),
    });
    const h = harness(client);
    expect(await h.run(["snooze", "4", "#5", "--for", "2h"])).toBe(0);
    expect(client.calls[0]!.args[0]).toEqual({ ids: [4, 5], minutes: 120 });
    const out = h.out().split("\n");
    expect(out[0]).toMatch(
      /^ask 4 in test\/lane is put back until \d\d:\d\d (today|tomorrow), and comes back by itself then: Which loop\?$/,
    );
    expect(out[1]).toBe("ask 5 in test/lane is left as it was: the person put it back themselves");
    expect(out[2]).toBe("To bring them back sooner: showby unsnooze 4");
  });

  test("a whole lane only when named, and every mistake is said before anything is sent", async () => {
    const client = fakeClient({ snoozeAsks: () => ({ asks: [], left: [] }) });
    const h = harness(client);
    expect(await h.run(["snooze", "--lane", "sound", "--until", "2099-01-01T00:00:00Z"])).toBe(2);
    expect(h.err()).toContain("more than a year away");
    expect(await h.run(["snooze", "--lane", "sound", "--until", "2001-01-01 09:00"])).toBe(2);
    expect(h.err()).toContain("has already passed, so nothing was put back");
    expect(await h.run(["snooze", "--for", "2h"])).toBe(1);
    expect(h.err()).toContain("needs the asks: their ids");
    expect(await h.run(["snooze", "4", "--lane", "x", "--for", "2h"])).toBe(1);
    expect(await h.run(["snooze", "4"])).toBe(1);
    expect(h.err()).toContain("--until 18:30");
    expect(await h.run(["snooze", "4", "--for", "soon"])).toBe(1);
    expect(h.err()).toContain("20m, 2h, 1h30m or 1d");
    expect(client.calls).toEqual([]);

    expect(await h.run(["snooze", "--lane", "sound", "--for", "20m", "--json"])).toBe(2);
    expect(await h.run(["snooze", "--mine", "--for", "20m"])).toBe(2);
    expect(client.calls.map((c) => c.args[0])).toEqual([
      { project: "test", lane: "sound", minutes: 20 },
      { project: "test", lane: "lane", minutes: 20 },
    ]);
  });

  test("unsnooze brings back what an agent put back, and an old server is named as too old", async () => {
    const client = fakeClient({
      unsnoozeAsks: () => ({
        asks: [makeAsk({ id: 4, question: "Which loop?" })],
        left: [
          {
            ask: makeAsk({ id: 6 }),
            why: "the person put it back themselves; only they bring it back early",
          },
        ],
      }),
      snoozeAsks: () => {
        throw new ShowbyError("not_found", 'There is no operation called "snoozeAsks".');
      },
    });
    const h = harness(client);
    expect(await h.run(["unsnooze", "--lane", "sound", "--project", "game"])).toBe(0);
    expect(client.calls[0]!.args[0]).toEqual({ project: "game", lane: "sound" });
    expect(h.out()).toBe(
      "ask 4 in test/lane is back in the queue now: Which loop?\nask 6 in test/lane is left as it was: the person put it back themselves; only they bring it back early\n",
    );
    expect(await h.run(["snooze", "4", "--for", "1h"])).toBe(2);
    expect(h.err()).toContain("is too old to snooze asks");
  });

  test("ask --snooze-for makes it put back, and a server that ignores it has it withdrawn", async () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    let made = makeAsk({ id: 9, place: "snoozed", snoozedUntil: until, snoozedBy: "agent" });
    const client = fakeClient({
      ask: () => ({ ask: made, replaced: [], warnings: [] }),
      withdraw: () => makeAsk({ id: 9, state: "withdrawn" }),
    });
    const h = harness(client);
    const argv = ["ask", "Loud enough?", "--choice", "Yes", "--choice", "No", "--thing", "t"];
    expect(await h.run([...argv, "--snooze-for", "1h", "--no-wake"])).toBe(0);
    expect(client.calls[0]!.args[0]).toMatchObject({ snoozeMinutes: 60 });
    expect(h.out()).toContain(`ask 9 is open, put back until ${until} by an agent`);
    made = makeAsk({ id: 9 });
    expect(await h.run([...argv, "--snooze-until", "23:59", "--no-wake"])).toBe(2);
    expect(h.err()).toContain("too old to take an ask made put back");
    expect(await h.run([...argv, "--snooze-until", "x", "--snooze-for", "1h"])).toBe(1);
    expect(h.err()).toContain("Give --snooze-until or --snooze-for, not both.");
  });
});
