import { describe, expect, test } from "bun:test";
import { Transport } from "./playback.ts";

/** A member with its own clock that we move by hand. */
function fakeMember(duration: number) {
  const member = {
    duration,
    time: 0,
    rate: 1,
    playing: false,
    seeks: [] as number[],
    play() {
      member.playing = true;
    },
    pause() {
      member.playing = false;
    },
    seek(seconds: number) {
      member.time = seconds;
      member.seeks.push(seconds);
    },
    setRate(rate: number) {
      member.rate = rate;
    },
  };
  return member;
}

function setup() {
  let now = 0;
  const transport = new Transport({ now: () => now, schedule: () => () => {} });
  return {
    transport,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("Transport", () => {
  test("R2: play, pause and seek drive every member together", () => {
    const { transport, advance } = setup();
    const a = fakeMember(6);
    const b = fakeMember(4);
    transport.join(a);
    transport.join(b);
    expect(transport.duration).toBe(6);

    transport.play();
    expect(a.playing && b.playing).toBe(true);
    advance(1500);
    expect(transport.time).toBeCloseTo(1.5);

    transport.pause();
    expect(a.playing || b.playing).toBe(false);
    expect(a.time).toBeCloseTo(1.5);
    expect(b.time).toBeCloseTo(1.5);

    transport.seek(5);
    expect(a.time).toBe(5);
    // A shorter member waits at its own end.
    expect(b.time).toBe(4);
  });

  test("R2: rate changes keep the clock continuous", () => {
    const { transport, advance } = setup();
    const a = fakeMember(10);
    transport.join(a);
    transport.play();
    advance(1000);
    transport.setRate(2);
    expect(a.rate).toBe(2);
    advance(1000);
    expect(transport.time).toBeCloseTo(3);
  });

  test("R2: a member that drifts far is seeked back", () => {
    const { transport, advance } = setup();
    const a = fakeMember(10);
    transport.join(a);
    transport.play();
    advance(2000);
    a.time = 1.5; // half a second behind
    transport.tick();
    expect(a.time).toBeCloseTo(2);
  });

  test("R2: a member that drifts a little is nudged, then restored", () => {
    const { transport, advance } = setup();
    const a = fakeMember(10);
    transport.join(a);
    transport.play();
    advance(2000);
    a.time = 2.04; // ahead by about one frame
    transport.tick();
    expect(a.rate).toBeLessThan(1);
    a.time = transport.time;
    transport.tick();
    expect(a.rate).toBe(1);
  });

  test("R2: loops at the end by default, stops when looping is off", () => {
    const { transport, advance } = setup();
    const a = fakeMember(2);
    transport.join(a);
    transport.play();
    advance(2100);
    transport.tick();
    expect(transport.playing).toBe(true);
    expect(transport.time).toBeCloseTo(0);

    transport.setLoop(false);
    advance(2100);
    transport.tick();
    expect(transport.playing).toBe(false);
    expect(transport.time).toBe(2);
  });

  test("R2: a member joining late starts at the shared time", () => {
    const { transport, advance } = setup();
    transport.join(fakeMember(8));
    transport.play();
    advance(3000);
    const late = fakeMember(8);
    transport.join(late);
    expect(late.time).toBeCloseTo(3);
    expect(late.playing).toBe(true);
  });

  test("listeners hear changes and can unsubscribe", () => {
    const { transport } = setup();
    let heard = 0;
    const stop = transport.subscribe(() => heard++);
    transport.join(fakeMember(3));
    transport.seek(1);
    stop();
    transport.seek(2);
    expect(heard).toBe(2);
  });
});

describe("the transport's version", () => {
  test("R2: stays put while playing and grows on each change, so React can read it", () => {
    const { transport, advance } = setup();
    transport.join(fakeMember(4));
    transport.play();
    const playing = transport.version;
    advance(500);
    // The time moves on its own; the version must not, or the page re-renders forever.
    expect(transport.version).toBe(playing);
    transport.tick();
    expect(transport.version).toBeGreaterThan(playing);
  });
});
