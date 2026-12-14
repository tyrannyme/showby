import { describe, expect, test } from "bun:test";
import { Transport } from "./playback.ts";

interface Clock {
  now: number;
}

/**
 * A media element on the test's clock. Like a real one, it starts sounding
 * `latency` ms after it is told to play or seeked while playing, then keeps its
 * own time. Every seek and rate change it is given is written down in `calls`.
 */
function fakeMember(
  clock: Clock,
  duration: number,
  { latency = 0, audible = false }: { latency?: number; audible?: boolean } = {},
) {
  let at = 0;
  let since = 0;
  let delay = 0;
  const base = (time: number, wait: number) => {
    at = time;
    since = clock.now;
    delay = wait;
  };
  const member = {
    duration,
    audible,
    playing: false,
    rate: 1,
    calls: [] as string[],
    get time() {
      if (!member.playing) return at;
      const ran = Math.max(0, clock.now - since - delay);
      return Math.min(duration, at + (ran / 1000) * member.rate);
    },
    play() {
      if (member.playing) return;
      member.playing = true;
      base(at, latency);
    },
    pause() {
      if (!member.playing) return;
      base(member.time, 0);
      member.playing = false;
    },
    seek(seconds: number) {
      // As the page's media member does, a seek to where it already is does nothing.
      if (Math.abs(member.time - seconds) <= 0.001) return;
      member.calls.push(`seek ${seconds.toFixed(3)}`);
      base(seconds, member.playing ? latency : 0);
    },
    setRate(rate: number) {
      member.calls.push(`rate ${rate}`);
      base(member.time, Math.max(0, since + delay - clock.now));
      member.rate = rate;
    },
    /** Move its time by hand, as a stall or a slow start would. */
    shift(seconds: number) {
      base(member.time + seconds, 0);
    },
  };
  return member;
}

/** A member that cannot tell its own time, such as a plugin's animation. */
function timeless(duration: number) {
  const member = {
    duration,
    playing: false,
    rate: 1,
    seeks: [] as number[],
    play() {
      member.playing = true;
    },
    pause() {
      member.playing = false;
    },
    seek(seconds: number) {
      member.seeks.push(seconds);
    },
    setRate(rate: number) {
      member.rate = rate;
    },
  };
  return member;
}

function setup() {
  const clock: Clock = { now: 0 };
  const transport = new Transport({ now: () => clock.now, schedule: () => () => {} });
  return {
    clock,
    transport,
    /** Move time on by `ms`, one 60 Hz frame at a time, as the page's frame loop does. */
    run(ms: number) {
      const end = clock.now + ms;
      while (clock.now < end) {
        clock.now = Math.min(end, clock.now + 1000 / 60);
        transport.tick();
      }
    },
  };
}

describe("Transport", () => {
  test("a sound plays untouched: the clock follows it, however late it starts", () => {
    const { clock, transport, run } = setup();
    // Measured in Chrome: an <audio> element sounds about 100 ms after play().
    const sound = fakeMember(clock, 4.4, { latency: 120, audible: true });
    transport.join(sound);
    transport.setLoop(false);
    sound.calls.length = 0;

    transport.play();
    run(100);
    const waiting = transport.time;
    run(1020);
    const second = transport.time;
    while (transport.playing) run(1000 / 60);

    // No rate change and no seek, from the first frame to the end.
    expect(sound.calls).toEqual([]);
    // The playhead waits for the sound to start, then shows where it is.
    expect(waiting).toBe(0);
    expect(second).toBeCloseTo(1, 1);
    expect(transport.time).toBe(4.4);
  });

  test("a file nobody hears is left alone a little out of step, and seeked back only when far out", () => {
    const { clock, transport, run } = setup();
    const heard = fakeMember(clock, 10, { latency: 100, audible: true });
    // Starts 40 ms after the one heard, as files started together do.
    const muted = fakeMember(clock, 10, { latency: 140 });
    transport.join(heard);
    transport.join(muted);
    heard.calls.length = 0;
    muted.calls.length = 0;

    transport.play();
    run(2000);
    expect(heard.time - muted.time).toBeCloseTo(0.04, 3);
    expect(muted.calls).toEqual([]);

    // Half a second behind, as after a stall: seeked back to the one heard, once.
    muted.shift(-0.5);
    run(1000 / 60);
    expect(muted.calls).toEqual([`seek ${heard.time.toFixed(3)}`]);
    run(1000);
    expect(muted.calls).toHaveLength(1);
    expect(heard.calls).toEqual([]);
  });

  test("the file heard leads: when focus moves, the clock follows the new one and never corrects it", () => {
    const { clock, transport, run } = setup();
    const a = fakeMember(clock, 10, { audible: true });
    const b = fakeMember(clock, 10);
    transport.join(a);
    transport.join(b);
    transport.play();
    run(1000);
    a.calls.length = 0;
    b.calls.length = 0;

    a.audible = false;
    b.audible = true;
    // b falls behind while heard; a, no longer heard, is the one brought back to it.
    b.shift(-0.5);
    run(1000 / 60);
    expect(transport.time).toBeCloseTo(b.time, 3);
    expect(a.calls).toHaveLength(1);
    run(2000);
    expect(b.calls).toEqual([]);
    expect(Math.abs(a.time - b.time)).toBeLessThan(0.001);
  });

  test("when the file the clock follows ends, a longer one carries it on to the end", () => {
    const { clock, transport, run } = setup();
    const short = fakeMember(clock, 2, { audible: true });
    const long = fakeMember(clock, 5);
    transport.join(short);
    transport.join(long);
    transport.setLoop(false);
    transport.play();
    run(3000);
    expect(transport.playing).toBe(true);
    expect(transport.time).toBeCloseTo(3, 1);
    while (transport.playing) run(1000 / 60);
    expect(transport.time).toBe(5);
    expect(long.calls.filter((call) => call.startsWith("seek"))).toEqual([]);
  });

  test("with no member that tells its time, the transport keeps its own clock and drives them together", () => {
    const { clock, transport } = setup();
    const a = timeless(6);
    const b = timeless(4);
    transport.join(a);
    transport.join(b);
    expect(transport.duration).toBe(6);

    transport.play();
    expect(a.playing && b.playing).toBe(true);
    clock.now += 1500;
    expect(transport.time).toBeCloseTo(1.5);

    transport.pause();
    expect(a.playing || b.playing).toBe(false);
    expect(a.seeks.at(-1)).toBeCloseTo(1.5);
    expect(b.seeks.at(-1)).toBeCloseTo(1.5);

    transport.seek(5);
    expect(a.seeks.at(-1)).toBe(5);
    // A shorter member waits at its own end.
    expect(b.seeks.at(-1)).toBe(4);
  });

  test("rate changes keep the clock continuous", () => {
    const { clock, transport } = setup();
    const a = timeless(10);
    transport.join(a);
    transport.play();
    clock.now += 1000;
    transport.setRate(2);
    expect(a.rate).toBe(2);
    clock.now += 1000;
    expect(transport.time).toBeCloseTo(3);
  });

  test("a rate change reaches the file heard, which the clock then follows at that rate", () => {
    const { clock, transport, run } = setup();
    const sound = fakeMember(clock, 10, { audible: true });
    transport.join(sound);
    transport.play();
    run(1000);
    transport.setRate(2);
    expect(sound.rate).toBe(2);
    run(1000);
    expect(transport.time).toBeCloseTo(3, 1);
  });

  test("loops at the end by default, stops when looping is off", () => {
    const { clock, transport, run } = setup();
    const a = fakeMember(clock, 2, { audible: true });
    transport.join(a);
    transport.play();
    run(2100);
    expect(transport.playing).toBe(true);
    expect(transport.time).toBeLessThan(0.2);

    transport.setLoop(false);
    run(2100);
    expect(transport.playing).toBe(false);
    expect(transport.time).toBe(2);
  });

  test("a member joining late starts at the shared time", () => {
    const { clock, transport, run } = setup();
    transport.join(fakeMember(clock, 8, { audible: true }));
    transport.play();
    run(3000);
    const late = fakeMember(clock, 8);
    transport.join(late);
    expect(late.time).toBeCloseTo(3, 1);
    expect(late.playing).toBe(true);
  });

  test("listeners hear changes and can unsubscribe; the version stays put while playing and grows on each change, so React can read it", () => {
    const { clock, transport } = setup();
    let heard = 0;
    const stop = transport.subscribe(() => heard++);
    transport.join(timeless(3));
    transport.seek(1);
    stop();
    transport.seek(2);
    expect(heard).toBe(2);
    transport.play();
    const playing = transport.version;
    clock.now += 500;
    // The time moves on its own; the version must not, or the page re-renders forever.
    expect(transport.version).toBe(playing);
    transport.tick();
    expect(transport.version).toBeGreaterThan(playing);
  });

  test("hearing another file restarts a short pass, and keeps a long one's place", () => {
    const { clock, transport, run } = setup();
    const today = fakeMember(clock, 0.347, { audible: true });
    const next = fakeMember(clock, 0.347);
    transport.join(today);
    transport.join(next);
    transport.play();
    run(250);
    transport.refocus();
    expect(transport.time).toBe(0);
    expect(next.time).toBe(0);

    const long = setup();
    const song = fakeMember(long.clock, 180, { audible: true });
    long.transport.join(song);
    long.transport.play();
    long.run(5000);
    long.transport.refocus();
    expect(long.transport.time).toBeCloseTo(5, 1);

    // Paused, nothing moves: the next play starts where the person left it.
    transport.pause();
    run(100);
    const left = transport.time;
    transport.refocus();
    expect(transport.time).toBe(left);
  });
});
