// Signing in another device from this one (D1, D3, D4): the panel that shows
// a QR code, a short code and a link, and the facts about signed-in devices
// and passkeys the Devices settings show. Pure, so it is tested without a
// browser.
import { PAIRING_MINUTES, type Pairing, type ShowbyEvent } from "@showby/protocol";

export type PairingState =
  | { phase: "idle" }
  | { phase: "starting" }
  /** Shown and waiting; `deadline` is this device's clock, so a skewed one does not cut it short. */
  | { phase: "waiting"; pairing: Pairing; deadline: number }
  /** Another device used it. */
  | { phase: "used"; label: string }
  /** Ten minutes passed unused. */
  | { phase: "lapsed" }
  | { phase: "failed"; error: unknown };

export type PairingEvent =
  | { type: "start" }
  | { type: "started"; pairing: Pairing; now: number }
  | { type: "paired"; label: string }
  | { type: "tick"; now: number }
  | { type: "failed"; error: unknown }
  | { type: "close" };

export const PAIRING_MS = PAIRING_MINUTES * 60_000;

export function stepPairing(state: PairingState, event: PairingEvent): PairingState {
  switch (event.type) {
    case "start":
      return { phase: "starting" };
    case "close":
      return { phase: "idle" };
    case "started":
      // A late answer to a start that was closed or replaced is dropped.
      return state.phase === "starting"
        ? { phase: "waiting", pairing: event.pairing, deadline: event.now + PAIRING_MS }
        : state;
    case "failed":
      return state.phase === "starting" ? { phase: "failed", error: event.error } : state;
    case "paired":
      return state.phase === "waiting" ? { phase: "used", label: event.label } : state;
    case "tick":
      return state.phase === "waiting" && event.now >= state.deadline ? { phase: "lapsed" } : state;
  }
}

/** Whole seconds until the code runs out; 0 when it is not waiting. */
export function secondsLeft(state: PairingState, now: number): number {
  if (state.phase !== "waiting") return 0;
  return Math.max(0, Math.ceil((state.deadline - now) / 1000));
}

/** 581 -> "9:41". */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The name of the device a `device.paired` event signed in, or null for any other event. */
export function pairedLabel(event: Pick<ShowbyEvent, "type" | "data">): string | null {
  if (event.type !== "device.paired") return null;
  const label = (event.data as { label?: unknown } | undefined)?.label;
  return typeof label === "string" && label.trim() ? label : "A new device";
}

/**
 * A QR matrix as one SVG path of whole modules, offset by a quiet zone.
 * Runs of dark modules in a row become one rectangle, so it stays small.
 */
export function qrPath(matrix: readonly (readonly boolean[])[], quiet = 4): string {
  let d = "";
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      let end = x;
      while (end < row.length && row[end]) end++;
      d += `M${x + quiet} ${y + quiet}h${end - x}v1h${x - end}z`;
      x = end;
    }
  });
  return d;
}

// ---------------------------------------------------------------- devices and passkeys

/**
 * Fields the server is adding to sessions and passkeys: how many other live
 * devices and passkeys end with this one, and where it came from. Read through
 * these helpers, which take their absence as "not known".
 */
export interface Lineage {
  descendants?: unknown;
  madeBy?: unknown;
}

/** How many other devices and passkeys would end with this one; 0 when not known. */
export function descendantsOf(row: Lineage): number {
  const n = row.descendants;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
}

/** Where it came from, in a few words, such as "from Chrome on Mac"; null when not known. */
export function madeByWords(row: Lineage): string | null {
  const made = row.madeBy;
  if (typeof made === "string" && made.trim()) return `from ${made}`;
  if (!made || typeof made !== "object") return null;
  const { kind, label, name } = made as { kind?: unknown; label?: unknown; name?: unknown };
  const named =
    typeof label === "string" && label.trim() ? label : typeof name === "string" ? name : "";
  if (kind === "person") return "from the person token";
  if (kind === "token") return named ? `from the token ${named}` : "from a token";
  if (kind === "passkey") return named ? `from the passkey ${named}` : "from a passkey";
  if (kind === "session") {
    const left = (made as { state?: unknown }).state;
    const gone = left === "left" ? ", now signed out" : left === "lapsed" ? ", now lapsed" : "";
    return named ? `from ${named}${gone}` : "from another device";
  }
  return named ? `from ${named}` : null;
}

/** "a code or link" etc.: how a device signed in. */
export function viaWords(via: string): string {
  if (via === "pairing") return "with a code or link";
  if (via === "passkey") return "with a passkey";
  if (via === "token") return "with a token";
  return via;
}

/**
 * How a device got in and from what, in one phrase: "with the person token",
 * "with the token orchestrator", "with the passkey Pixel", "with a code or
 * link from Chrome on Mac".
 */
export function howWords(row: Lineage & { via: string }): string {
  const made = row.madeBy as { kind?: unknown } | undefined;
  if (row.via === "token" && made?.kind === "person") return "with the person token";
  if (row.via === made?.kind) {
    return madeByWords(row)!.replace(/^from /, "with ");
  }
  const from = madeByWords(row);
  return from ? `${viaWords(row.via)} ${from}` : viaWords(row.via);
}

/**
 * Whether a listed device is still signed in. A device that signed itself
 * out ("left") or went unused for 90 days ("lapsed") stays listed while
 * devices or passkeys made from it are live. Rows without the field are live.
 */
export type RowState = "live" | "left" | "lapsed";

export function stateOf(row: object): RowState {
  const state = (row as { state?: unknown }).state;
  return state === "left" || state === "lapsed" ? state : "live";
}

/** A few words for a device that is no longer signed in; null for a live one. */
export function stateWords(state: RowState): string | null {
  if (state === "left") return "Signed out";
  if (state === "lapsed") return "Lapsed after 90 days unused";
  return null;
}

/** "1 other device or passkey", "3 other devices and passkeys". */
export function othersWords(n: number, other = true): string {
  const word = other ? "other " : "";
  return n === 1 ? `1 ${word}device or passkey` : `${n} ${word}devices and passkeys`;
}

/**
 * The question asked before throwing out something that takes others with
 * it; null to do it at once. `takesThisDevice` says this device is among them.
 */
export function endingQuestion(
  what: "device" | "passkey",
  row: Lineage,
  takesThisDevice = false,
): string | null {
  const n = descendantsOf(row);
  if (n === 0) return null;
  const self = takesThisDevice ? " This device is one of them, so it will be signed out too." : "";
  if (stateOf(row) !== "live") {
    return `Sign out everything from it? ${othersWords(n, false)} signed in from it will end.${self}`;
  }
  const others = othersWords(n);
  return what === "device"
    ? `Sign it out? ${others} signed in from it will end too.${self}`
    : `Remove it? ${others} signed in with it will end too.${self}`;
}

/** What a sign-out or a removal ended, from the server's `ended`, in one line. */
export function endedWords(what: "device" | "passkey", ended: unknown): string {
  const n = typeof ended === "number" && ended > 0 ? ended : 0;
  const done = what === "device" ? "Signed out" : "Removed";
  return n === 0 ? `${done}.` : `${done}, with ${othersWords(n)}.`;
}

interface Linked {
  id: number;
  madeBy?: unknown;
}

/**
 * True when throwing out `target` would end the device `current`: `target`
 * is `current` or is found walking up from `current` through what made it.
 */
export function endsDevice(
  target: { kind: "session" | "passkey"; id: number },
  current: number | undefined,
  rows: { sessions: readonly Linked[]; passkeys: readonly Linked[] },
): boolean {
  if (current === undefined) return false;
  let at: { kind: string; id: number } | null = { kind: "session", id: current };
  const seen = new Set<string>();
  while (at && !seen.has(`${at.kind}:${at.id}`)) {
    if (at.kind === target.kind && at.id === target.id) return true;
    seen.add(`${at.kind}:${at.id}`);
    const list = at.kind === "session" ? rows.sessions : rows.passkeys;
    const made = list.find((row) => row.id === at!.id)?.madeBy as
      | { kind?: unknown; id?: unknown }
      | undefined;
    at =
      made && (made.kind === "session" || made.kind === "passkey") && typeof made.id === "number"
        ? { kind: made.kind, id: made.id }
        : null;
  }
  return false;
}
