// Motion (docs/architecture.md, "Motion"): which input made a change (the
// keyboard path is instant), whether less motion was asked for, and the CSS
// tokens in styles.css for the few animations made in script.

/** What last drove the page: a key (or a screen reader, or a switch), a mouse or pen, a finger. */
export type InputKind = "keyboard" | "pointer" | "touch";

export function inputOf(event: {
  type: string;
  pointerType?: string;
  detail?: number;
}): InputKind | null {
  switch (event.type) {
    case "keydown":
      return "keyboard";
    case "pointerdown":
      return event.pointerType === "touch" ? "touch" : "pointer";
    case "click":
      // A click no pointer made (detail 0): a key on a button, a screen reader or a switch.
      return event.detail === 0 ? "keyboard" : null;
    default:
      return null;
  }
}

// Until the person does anything, assume the keyboard: nothing moves.
let lastKind: InputKind = "keyboard";

/** Call before anything else listens. <html data-input> lets CSS keep pointer-only motion off the keyboard path. */
export function watchInput() {
  const root = document.documentElement;
  root.dataset.input = lastKind;
  const take = (event: Event) => {
    const kind = inputOf(event as PointerEvent);
    if (kind && kind !== lastKind) root.dataset.input = lastKind = kind;
  };
  for (const type of ["keydown", "pointerdown", "click"]) {
    addEventListener(type, take, { capture: true, passive: true });
  }
}

export function lastInput(): InputKind {
  return lastKind;
}

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export type Duration = "fast" | "base" | "slow";

/** The tokens' values, should the stylesheet not be there to read (as in tests). */
const FALLBACK_MS: Record<Duration, number> = { fast: 120, base: 160, slow: 240 };

/** "120ms" or "0.12s" as milliseconds. */
export function parseDuration(text: string): number | null {
  const match = /^\s*(-?[\d.]+)(ms|s)\s*$/.exec(text);
  const value = Number(match?.[1]);
  if (!match || !Number.isFinite(value)) return null;
  return match[2] === "s" ? value * 1000 : value;
}

function token(name: string): string {
  if (typeof document === "undefined") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function motionMs(name: Duration): number {
  return parseDuration(token(`--motion-${name}`)) ?? FALLBACK_MS[name];
}

export function motionEase(name: "out" | "drawer"): string {
  const fallback =
    name === "out" ? "cubic-bezier(0.23, 1, 0.32, 1)" : "cubic-bezier(0.32, 0.72, 0, 1)";
  return token(`--ease-${name}`) || fallback;
}

/** Waiting words and the busy look wait this long, so a quick answer never flashes them. */
export const WAIT_MS = 300;

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** On once something has been active for `ms`; off the moment it stops. */
export function delayedFlag(ms: number, onChange: (on: boolean) => void, timers = realTimers) {
  let timer: unknown = null;
  let on = false;
  const stop = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  return {
    update(active: boolean) {
      if (active) {
        if (on || timer !== null) return;
        timer = timers.set(() => {
          timer = null;
          on = true;
          onChange(true);
        }, ms);
        return;
      }
      stop();
      if (on) {
        on = false;
        onChange(false);
      }
    },
    dispose: stop,
    get on() {
      return on;
    },
  };
}

/** A sheet closes once dragged past this share of its height... */
export const DISMISS_SHARE = 0.25;
/** ...or when flicked faster than this, in px/ms. */
export const FLICK_SPEED = 0.11;
/** Dragged the wrong way, it moves this much of the finger's distance. */
export const FRICTION = 0.15;

/** `dy` is toward the sheet's edge; negative is away from it. */
export function dragOffset(dy: number): number {
  return dy < 0 ? dy * FRICTION : dy;
}

/** The finger's speed at release is measured over this last stretch of the drag. */
export const RELEASE_WINDOW_MS = 100;

/** In px/ms over the drag's last stretch, so a slow drag that stops before letting go is no flick. */
export function releaseSpeed(moves: { y: number; t: number }[]): number {
  const last = moves.at(-1);
  if (!last) return 0;
  const first = moves.find((move) => move.t >= last.t - RELEASE_WINDOW_MS) ?? last;
  const ms = last.t - first.t;
  return ms > 0 ? (last.y - first.y) / ms : 0;
}

export function shouldDismiss({
  distance,
  size,
  speed,
}: {
  distance: number;
  size: number;
  speed: number;
}): boolean {
  if (distance <= 0) return false;
  return distance >= size * DISMISS_SHARE || speed > FLICK_SPEED;
}
