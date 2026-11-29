// Wrappers that stand between the page and a plugin's code. Every call into a
// plugin, and every callback a plugin hands the page, goes through one of
// these, so a throw is reported instead of breaking the page (X6).
import type { Playback, Unmount } from "@showby/plugin";

export type OnError = (error: unknown) => void;

/** Runs `fn`, reporting a throw and returning `undefined` instead. */
export function attempt<T>(fn: () => T, onError: OnError): T | undefined {
  try {
    return fn();
  } catch (error) {
    onError(error);
    return undefined;
  }
}

/**
 * Calls a plugin's mount function. Always returns an unmount that is safe to
 * call, at most once, even when mounting threw or returned nothing.
 */
export function safeMount<C>(
  mount: (element: HTMLElement, context: C) => Unmount | void,
  element: HTMLElement,
  context: C,
  onError: OnError,
): () => void {
  const result = attempt(() => mount(element, context), onError);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (typeof result === "function") attempt(result, onError);
  };
}

/** Wraps a listener a plugin gave the page, so its throw is reported. */
export function guardListener<A extends unknown[]>(
  listener: (...args: A) => void,
  onError: OnError,
): (...args: A) => void {
  return (...args) => {
    attempt(() => listener(...args), onError);
  };
}

/**
 * Unsubscribe functions a plugin's mount has collected. The page calls
 * `release` after unmounting, so a plugin that forgets to unsubscribe, or
 * fails, stops hearing about the page.
 */
export class Subscriptions {
  private offs = new Set<() => void>();

  track(off: () => void): () => void {
    this.offs.add(off);
    return () => {
      if (this.offs.delete(off)) off();
    };
  }

  release(): void {
    const offs = [...this.offs];
    this.offs.clear();
    for (const off of offs) off();
  }
}

/** A `subscribe` that guards, and tracks, every listener a plugin passes to it. */
export function guardSubscribe<A extends unknown[]>(
  subscribe: (listener: (...args: A) => void) => () => void,
  onError: OnError,
  subscriptions?: Subscriptions,
): (listener: (...args: A) => void) => () => void {
  return (listener) => {
    const off = subscribe(guardListener(listener, onError));
    return subscriptions ? subscriptions.track(off) : off;
  };
}

/**
 * The transport as a plugin sees it: the same state and actions, with every
 * listener and every member the plugin registers guarded.
 */
export function guardPlayback(
  playback: Playback,
  onError: OnError,
  subscriptions?: Subscriptions,
): Playback {
  return {
    get playing() {
      return playback.playing;
    },
    get time() {
      return playback.time;
    },
    get duration() {
      return playback.duration;
    },
    get rate() {
      return playback.rate;
    },
    play: () => playback.play(),
    pause: () => playback.pause(),
    seek: (seconds) => playback.seek(seconds),
    setRate: (rate) => playback.setRate(rate),
    get loop() {
      return playback.loop;
    },
    ...(playback.setLoop ? { setLoop: (loop: boolean) => playback.setLoop?.(loop) } : {}),
    subscribe: guardSubscribe(
      (listener: () => void) => playback.subscribe(listener),
      onError,
      subscriptions,
    ),
    join(member) {
      const off = playback.join({
        get duration() {
          return attempt(() => member.duration, onError) ?? 0;
        },
        get time() {
          return attempt(() => member.time, onError);
        },
        play: guardListener(() => member.play(), onError),
        pause: guardListener(() => member.pause(), onError),
        seek: guardListener((seconds: number) => member.seek(seconds), onError),
        setRate: guardListener((rate: number) => member.setRate(rate), onError),
      });
      return subscriptions ? subscriptions.track(off) : off;
    },
  };
}

/** Plain words for whatever was thrown. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/**
 * Builds a context and mounts a plugin part with it. The returned cleanup
 * unmounts the part and then drops every subscription it left behind.
 */
export function mountPart<C>(
  mount: (element: HTMLElement, context: C) => Unmount | void,
  element: HTMLElement,
  build: (subscriptions: Subscriptions) => C,
  onError: OnError,
): () => void {
  const subscriptions = new Subscriptions();
  const context = attempt(() => build(subscriptions), onError);
  if (context === undefined) return () => subscriptions.release();
  const unmount = safeMount(mount, element, context, onError);
  return () => {
    unmount();
    subscriptions.release();
  };
}
