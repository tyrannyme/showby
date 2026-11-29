// The one transport per ask (R2). Every viewer with a clock joins it; the
// transport keeps its own clock and drives the members, so several files play
// in step. Members that report their own time are nudged back when they drift.
import type { Playback } from "@showby/plugin";

export type Member = Parameters<Playback["join"]>[0];

export interface TransportOptions {
  /** Milliseconds. Injected for tests. */
  now?: () => number;
  /** Calls `tick` repeatedly while playing; returns a stop function. */
  schedule?: (tick: () => void) => () => void;
}

/**
 * Drift above this is corrected with a seek, in seconds. Seeking a playing
 * element stalls it briefly, so smaller drift is caught up by the rate instead.
 */
export const SEEK_DRIFT = 0.3;
/** Drift above this (about half a frame) is corrected by nudging the rate. */
export const NUDGE_DRIFT = 0.015;
/** How much the rate may be nudged, as a fraction. */
const NUDGE = 0.1;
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
  /** The rate last given to the member, nudges included. */
  rate: number;
  quietUntil: number;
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

  get duration() {
    let longest = 0;
    for (const { member } of this.#members) {
      if (Number.isFinite(member.duration)) longest = Math.max(longest, member.duration);
    }
    return longest;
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
    return this.#anchorTime + ((this.#now() - this.#anchorAt) / 1000) * this.#rate;
  }

  play() {
    if (this.#playing) return;
    const duration = this.duration;
    if (duration > 0 && this.#anchorTime >= duration) this.#anchorTime = 0;
    this.#anchor(this.#anchorTime);
    this.#playing = true;
    for (const joined of this.#members) {
      this.#seekMember(joined, this.#anchorTime);
      if (this.#anchorTime < joined.member.duration) joined.member.play();
    }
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
      this.#seekMember(joined, time);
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
    for (const joined of this.#members) {
      this.#seekMember(joined, time);
      if (this.#playing && time < joined.member.duration) joined.member.play();
    }
    this.#emit();
  }

  setRate(rate: number) {
    const time = this.time;
    this.#rate = rate;
    this.#anchor(time);
    for (const joined of this.#members) this.#rateMember(joined, rate);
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
    const joined: Joined = { member, rate: this.#rate, quietUntil: 0 };
    this.#members.add(joined);
    const time = this.time;
    member.setRate(this.#rate);
    this.#seekMember(joined, time);
    if (this.#playing && time < member.duration) member.play();
    this.#emit();
    return () => {
      if (!this.#members.delete(joined)) return;
      member.pause();
      this.#emit();
    };
  }

  /** Advance: handle the end, correct drift, and tell listeners. */
  tick() {
    if (!this.#playing) return;
    const duration = this.duration;
    if (duration > 0 && this.time >= duration) {
      if (this.#loop) {
        this.seek(0);
        return;
      }
      this.pause();
      this.seek(duration);
      return;
    }
    const time = this.time;
    const now = this.#now();
    for (const joined of this.#members) {
      const own = joined.member.time;
      if (own === undefined || time >= joined.member.duration) continue;
      const drift = own - time;
      if (Math.abs(drift) > SEEK_DRIFT) {
        if (now < joined.quietUntil) continue;
        this.#seekMember(joined, time);
        joined.quietUntil = now + SEEK_COOLDOWN;
        this.#rateMember(joined, this.#rate);
      } else if (Math.abs(drift) > NUDGE_DRIFT) {
        // Ahead: slow down a little; behind: speed up a little.
        const nudge = Math.round(Math.max(-NUDGE, Math.min(NUDGE, drift)) * 100) / 100;
        this.#rateMember(joined, this.#rate * (1 - nudge));
      } else if (joined.rate !== this.#rate) {
        this.#rateMember(joined, this.#rate);
      }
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

  #clamp(seconds: number) {
    const duration = this.duration;
    const upper = duration > 0 ? duration : 0;
    return Math.max(0, Math.min(upper, Number.isFinite(seconds) ? seconds : 0));
  }

  #seekMember(joined: Joined, time: number) {
    joined.member.seek(Math.min(time, joined.member.duration));
  }

  #rateMember(joined: Joined, rate: number) {
    if (joined.rate === rate) return;
    joined.rate = rate;
    joined.member.setRate(rate);
  }

  #emit() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
}

/** The rates the transport steps through with the rate keys. */
export const RATES = [0.25, 0.5, 1, 1.5, 2] as const;

export function stepRate(rate: number, by: number): number {
  const index = RATES.findIndex((value) => value >= rate);
  const from = index < 0 ? RATES.length - 1 : index;
  return RATES[Math.max(0, Math.min(RATES.length - 1, from + by))]!;
}
