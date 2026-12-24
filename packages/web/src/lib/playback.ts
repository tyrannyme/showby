// The one transport per ask. Every viewer with a clock joins it, and files of
// about the same length as the one heard play in step with it; the others wait
// at their start. While playing, the transport's time is the time of one
// member, the lead: the one the person hears, or else the first that can tell
// its own time. Nothing seeks a member the person hears or changes its rate to
// follow a clock: a sound's rate makes the browser stretch it, which crackles.
// A member nobody hears is seeked back to the lead only when it falls far out
// of step, as after a stall. With no member that can tell its time, the
// transport keeps its own clock.
import type { Playback } from "@showby/plugin";

export type Member = Parameters<Playback["join"]>[0];

export interface TransportOptions {
  /** Milliseconds. Injected for tests. */
  now?: () => number;
  /** Calls `tick` repeatedly while playing; returns a stop function. */
  schedule?: (tick: () => void) => () => void;
}

/**
 * A member nobody hears that drifts this far from the lead is seeked back, in
 * seconds. Media elements started together play some tens of milliseconds
 * apart, and seeking a playing element stalls it briefly, so less is left alone.
 */
export const SEEK_DRIFT = 0.3;
/**
 * A pass this short, in seconds, is heard whole: hearing another file while it
 * plays starts it over, so a short sound is never joined partway through.
 */
export const WHOLE_PASS = 3;
/**
 * Two files play in step when the longer is at most this many times the
 * shorter. Takes of one thing differ by a few percent; files further apart
 * than this have no shared moment to compare.
 */
export const SAME_LENGTH = 1.25;
/** A member is left alone this long after a correcting seek, in milliseconds. */
const SEEK_COOLDOWN = 400;

function frameLoop(tick: () => void): () => void {
  let handle = 0;
  const loop = () => {
    tick();
    handle = requestAnimationFrame(loop);
  };
  handle = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(handle);
}

interface Joined {
  member: Member;
  quietUntil: number;
  /** Paused at its start, as a file not in step with the one heard. */
  resting: boolean;
}

function inStep(a: Member, b: Member) {
  return Math.max(a.duration, b.duration) <= Math.min(a.duration, b.duration) * SAME_LENGTH;
}

export class Transport implements Playback {
  #playing = false;
  #rate = 1;
  #loop = true;
  /** The transport time at `#anchorAt` (ms on the clock). */
  #anchorTime = 0;
  #anchorAt = 0;
  #members = new Set<Joined>();
  #stalled = new Set<object>();
  #listeners = new Set<() => void>();
  #stop: (() => void) | undefined;
  #settled = false;
  #version = 0;
  readonly #now: () => number;
  readonly #schedule: (tick: () => void) => () => void;

  constructor(options: TransportOptions = {}) {
    this.#now = options.now ?? (() => performance.now());
    this.#schedule = options.schedule ?? frameLoop;
  }

  get playing() {
    return this.#playing;
  }

  get rate() {
    return this.#rate;
  }

  get loop() {
    return this.#loop;
  }

  /** The longest of the files in step with the one heard. */
  get duration() {
    let longest = 0;
    for (const { member } of this.#group()) {
      if (Number.isFinite(member.duration)) longest = Math.max(longest, member.duration);
    }
    return longest;
  }

  /** True once a file has joined, so it can be seeked and played. */
  get joined() {
    return this.#members.size > 0;
  }

  /** True once a file on screen has come whole. Until then the files off screen neither load nor
   * play, so on a phone's line they take nothing from the one the person looks at. */
  get settled() {
    return this.#settled;
  }

  settle() {
    if (this.#settled) return;
    this.#settled = true;
    this.#emit();
  }

  /** True while a member waits for data to play on (its media's `waiting`). */
  get stalled() {
    return this.#stalled.size > 0;
  }

  /** A member's media waits for data (`waiting`), or plays on again. */
  stall(member: object, waiting: boolean) {
    const was = this.stalled;
    if (waiting) this.#stalled.add(member);
    else this.#stalled.delete(member);
    if (this.stalled !== was) this.#emit();
  }

  /** Grows on every change listeners hear of; a stable snapshot for React. */
  get version() {
    return this.#version;
  }

  get time() {
    if (!this.#playing) return this.#anchorTime;
    return this.#lead()?.time ?? this.#clock();
  }

  play() {
    if (this.#playing) return;
    const duration = this.duration;
    if (duration > 0 && this.#anchorTime >= duration) this.#anchorTime = 0;
    this.#anchor(this.#anchorTime);
    this.#playing = true;
    this.#drive(this.#anchorTime);
    this.#stop = this.#schedule(() => this.tick());
    this.#emit();
  }

  pause() {
    if (!this.#playing) return;
    const time = this.#clamp(this.time);
    this.#playing = false;
    this.#stop?.();
    this.#stop = undefined;
    this.#anchor(time);
    for (const joined of this.#members) {
      joined.member.pause();
      if (!joined.resting) this.#seekMember(joined, time);
    }
    this.#emit();
  }

  toggle() {
    if (this.#playing) this.pause();
    else this.play();
  }

  seek(seconds: number) {
    const time = this.#clamp(seconds);
    this.#anchor(time);
    this.#drive(time);
    this.#emit();
  }

  /**
   * The person now hears another file. One that was resting, not in step with
   * the file left, starts from its start, heard whole. One that played muted in
   * step would sound from wherever the pass is; a short pass starts over
   * instead, since a sound joined partway loses its attack and seems faster. A
   * long pass keeps its place, to compare the same moment.
   */
  refocus() {
    const heard = this.#heard();
    if (!heard) return;
    const restart = heard.resting || (this.#playing && this.duration <= WHOLE_PASS);
    const time = restart ? 0 : this.#clamp(this.time);
    this.#anchor(time);
    this.#drive(time, restart);
    this.#emit();
  }

  setRate(rate: number) {
    const time = this.time;
    this.#rate = rate;
    this.#anchor(time);
    for (const { member } of this.#members) member.setRate(rate);
    this.#emit();
  }

  setLoop(loop: boolean) {
    this.#loop = loop;
    this.#emit();
  }

  subscribe(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  join(member: Member) {
    // Taken as resting, so it starts at the shared time if it is in step.
    const joined: Joined = { member, quietUntil: 0, resting: true };
    this.#members.add(joined);
    member.setRate(this.#rate);
    // One that comes playing would run on with the playhead standing still.
    if (!this.#playing) member.pause();
    this.#drive(this.time, false);
    this.#emit();
    return () => {
      if (!this.#members.delete(joined)) return;
      member.pause();
      this.#emit();
    };
  }

  /** Advance: handle the end, bring back a member nobody hears that fell far out of step, and tell listeners. */
  tick() {
    if (!this.#playing) return;
    const duration = this.duration;
    const lead = this.#lead();
    const time = lead?.time ?? this.#clock();
    if (duration > 0 && time >= duration) {
      if (this.#loop) {
        this.seek(0);
        return;
      }
      this.pause();
      this.seek(duration);
      return;
    }
    // Carry on from here on the transport's own clock if the lead ends or leaves.
    if (lead) this.#anchor(time);
    const now = this.#now();
    for (const joined of this.#members) {
      if (joined === lead?.joined || joined.member.audible || joined.resting) continue;
      const own = joined.member.time;
      if (own === undefined || time >= joined.member.duration) continue;
      if (Math.abs(own - time) <= SEEK_DRIFT || now < joined.quietUntil) continue;
      this.#seekMember(joined, time);
      joined.quietUntil = now + SEEK_COOLDOWN;
    }
    this.#emit();
  }

  /** Stop the clock and let go of every member. */
  dispose() {
    this.#stop?.();
    this.#stop = undefined;
    this.#playing = false;
    this.#members.clear();
    this.#stalled.clear();
    this.#listeners.clear();
  }

  #anchor(time: number) {
    this.#anchorTime = time;
    this.#anchorAt = this.#now();
  }

  /** The transport's own clock, for when no member leads. */
  #clock() {
    return this.#anchorTime + ((this.#now() - this.#anchorAt) / 1000) * this.#rate;
  }

  /** The member heard: the first unmuted one, or else the first. */
  #heard(): Joined | undefined {
    let first: Joined | undefined;
    for (const joined of this.#members) {
      if (joined.member.audible) return joined;
      first ??= joined;
    }
    return first;
  }

  /** The members in step with the one heard, itself included. */
  #group(): Joined[] {
    const heard = this.#heard();
    return [...this.#members].filter((joined) => heard && inStep(joined.member, heard.member));
  }

  /**
   * Start the members in step with the one heard at `time`, and rest the others
   * at their start. Without `all`, only those resting till now are seeked and
   * started; the others play on untouched.
   */
  #drive(time: number, all = true) {
    const group = this.#group();
    for (const joined of this.#members) {
      if (!group.includes(joined)) {
        joined.member.pause();
        joined.member.seek(0);
        joined.resting = true;
      } else if (all || joined.resting) {
        joined.resting = false;
        this.#seekMember(joined, time);
        if (this.#playing && time < joined.member.duration) joined.member.play();
      }
    }
  }

  /**
   * The member the time comes from: the first one heard that can tell its time,
   * or else the first that can. A member at its own end, or resting, leads no more.
   */
  #lead(): { joined: Joined; time: number } | undefined {
    let first: { joined: Joined; time: number } | undefined;
    for (const joined of this.#members) {
      if (joined.resting) continue;
      const time = joined.member.time;
      if (time === undefined || time >= joined.member.duration) continue;
      if (joined.member.audible) return { joined, time };
      first ??= { joined, time };
    }
    return first;
  }

  #clamp(seconds: number) {
    const duration = this.duration;
    const upper = duration > 0 ? duration : 0;
    return Math.max(0, Math.min(upper, Number.isFinite(seconds) ? seconds : 0));
  }

  #seekMember(joined: Joined, time: number) {
    joined.member.seek(Math.min(time, joined.member.duration));
  }

  #emit() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
}

/** Runs `then` once a file has joined the transport, at once if one has. */
export function whenJoined(transport: Transport, then: () => void) {
  if (transport.joined) return then();
  const off = transport.subscribe(() => {
    if (!transport.joined) return;
    off();
    then();
  });
}

/** Pauses the transports as the app goes to the background. On the window's way down, so it is
 * before each element is parked (lib/media-park.ts) and the playhead keeps its place. */
export function pauseWhenAway(transports: Transport[]) {
  const away = () => {
    if (document.visibilityState === "hidden") for (const each of transports) each.pause();
  };
  window.addEventListener("visibilitychange", away, true);
  return () => window.removeEventListener("visibilitychange", away, true);
}

/** Transports of which one plays at a time: one starting pauses the others. */
export function oneAtATime(transports: Transport[]) {
  const offs = transports.map((transport) =>
    transport.subscribe(() => {
      if (!transport.playing) return;
      for (const other of transports) if (other !== transport) other.pause();
    }),
  );
  return () => offs.forEach((off) => off());
}

/** The rates the transport steps through with the rate keys. */
export const RATES = [0.25, 0.5, 1, 1.5, 2] as const;

export function stepRate(rate: number, by: number): number {
  const index = RATES.findIndex((value) => value >= rate);
  const from = index < 0 ? RATES.length - 1 : index;
  return RATES[Math.max(0, Math.min(RATES.length - 1, from + by))]!;
}
