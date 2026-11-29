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

/** What is thrown out: a signed-in device, a passkey or a token. */
export type ThrownKind = "device" | "passkey" | "token";

/** How many live devices, passkeys and tokens sit below something, by kind. */
export interface Below {
  devices: number;
  passkeys: number;
  tokens: number;
}

const count = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "a", "a and b", "a, b and c". */
function listed(parts: string[]): string {
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * The others that go with something, in words: by kind when `below` adds up
 * to `n` ("2 other devices and 1 token"), otherwise all together ("3 other
 * devices, passkeys and tokens"). "other" goes on the thrown-out thing's own kind.
 */
export function othersWords(n: number, what: ThrownKind, below?: Below, other = true): string {
  if (below && below.devices + below.passkeys + below.tokens === n) {
    const word = (kind: ThrownKind) => (other && kind === what ? "other " : "");
    return listed(
      [
        below.devices &&
          plural(below.devices, `${word("device")}device`, `${word("device")}devices`),
        below.passkeys &&
          plural(below.passkeys, `${word("passkey")}passkey`, `${word("passkey")}passkeys`),
        below.tokens && plural(below.tokens, `${word("token")}token`, `${word("token")}tokens`),
      ].filter((part): part is string => !!part),
    );
  }
  const word = other ? "other " : "";
  return n === 1 ? `1 ${word}device, passkey or token` : `${n} ${word}devices, passkeys and tokens`;
}

/**
 * The question asked before throwing out something that takes others with
 * it; null to do it at once. `takesThisDevice` says this device is among them.
 */
export function endingQuestion(
  what: ThrownKind,
  row: Lineage,
  takesThisDevice = false,
  below?: Below,
): string | null {
  const n = descendantsOf(row);
  if (n === 0) return null;
  const self = takesThisDevice ? " This device is one of them, so it will be signed out too." : "";
  if (what === "device" && stateOf(row) !== "live") {
    return `Sign out everything from it? ${othersWords(n, what, below, false)} made from it will end.${self}`;
  }
  const others = othersWords(n, what, below);
  if (what === "device") return `Sign it out? ${others} made from it will end too.${self}`;
  if (what === "passkey") return `Remove it? ${others} made with it will end too.${self}`;
  return `Revoke it? ${others} made with it will end too.${self}`;
}

/**
 * What a throw-out did, from the server's answer, in one line: "Signed out. 2
 * other devices and 1 token ended with it, and 1 plugin was switched off."
 * Zero counts are left unsaid.
 */
export function throwOutWords(
  what: ThrownKind,
  result: { ended?: unknown; pluginsOff?: unknown },
  below?: Below,
): string {
  const done = what === "device" ? "Signed out" : what === "passkey" ? "Removed" : "Revoked";
  const ended = count(result.ended);
  const off = count(result.pluginsOff);
  const plugins = off > 0 ? `${plural(off, "plugin was", "plugins were")} switched off` : "";
  if (ended === 0) return plugins ? `${done}, and ${plugins}.` : `${done}.`;
  const others = othersWords(ended, what, below);
  return `${done}. ${others} ended with it${plugins ? `, and ${plugins}` : ""}.`;
}

interface Linked {
  id: number;
  madeBy?: unknown;
  state?: unknown;
}

type NodeKind = "session" | "passkey" | "token";

interface Rows {
  sessions: readonly Linked[];
  passkeys: readonly Linked[];
  tokens?: readonly Linked[];
}

function rowsOf(rows: Rows, kind: NodeKind): readonly Linked[] {
  return kind === "session"
    ? rows.sessions
    : kind === "passkey"
      ? rows.passkeys
      : (rows.tokens ?? []);
}

function makerOf(row: Linked | undefined): { kind: NodeKind; id: number } | null {
  const made = row?.madeBy as { kind?: unknown; id?: unknown } | undefined;
  return made &&
    (made.kind === "session" || made.kind === "passkey" || made.kind === "token") &&
    typeof made.id === "number"
    ? { kind: made.kind, id: made.id }
    : null;
}

/**
 * True when throwing out `target` would end the device `current`: `target`
 * is `current` or is found walking up from `current` through what made it.
 */
export function endsDevice(
  target: { kind: NodeKind; id: number },
  current: number | undefined,
  rows: Rows,
): boolean {
  if (current === undefined) return false;
  let at: { kind: NodeKind; id: number } | null = { kind: "session", id: current };
  const seen = new Set<string>();
  while (at && !seen.has(`${at.kind}:${at.id}`)) {
    if (at.kind === target.kind && at.id === target.id) return true;
    seen.add(`${at.kind}:${at.id}`);
    const { kind, id } = at;
    at = makerOf(rowsOf(rows, kind).find((row) => row.id === id));
  }
  return false;
}

/**
 * The live devices, passkeys and tokens listed below `target`, however deep,
 * through devices that left or lapsed, by kind. It reads only the lists the
 * page has, so it is used only when it agrees with the server's count.
 */
export function belowOf(target: { kind: NodeKind; id: number }, rows: Rows): Below {
  const below: Below = { devices: 0, passkeys: 0, tokens: 0 };
  const seen = new Set<string>();
  const walk = (kind: NodeKind, id: number) => {
    if (seen.has(`${kind}:${id}`)) return;
    seen.add(`${kind}:${id}`);
    for (const each of ["session", "passkey", "token"] as const) {
      for (const row of rowsOf(rows, each)) {
        const maker = makerOf(row);
        if (maker?.kind !== kind || maker.id !== id) continue;
        if (each === "session") below.devices += stateOf(row) === "live" ? 1 : 0;
        else if (each === "passkey") below.passkeys++;
        else below.tokens++;
        walk(each, row.id);
      }
    }
  };
  walk(target.kind, target.id);
  return below;
}

// ---------------------------------------------------------------- tokens and plugins

/**
 * Who made a token or installed a plugin, after "made" or "installed":
 * "by Chrome on Android", "with the person token". Null when not known.
 */
export function makerWords(madeBy: unknown): string | null {
  if (!madeBy || typeof madeBy !== "object") return null;
  const { kind, label, state } = madeBy as { kind?: unknown; label?: unknown; state?: unknown };
  const named = typeof label === "string" && label.trim() ? label : "";
  if (kind === "person") return "with the person token";
  if (kind === "token") return named ? `with the token ${named}` : "with a token";
  if (kind === "passkey") return named ? `with the passkey ${named}` : "with a passkey";
  if (kind !== "session") return null;
  if (!named) return "by a device";
  if (state === "left") return `by ${named}, now signed out`;
  if (state === "lapsed") return `by ${named}, now lapsed`;
  if (state === undefined) return `by ${named}, since thrown out`;
  return `by ${named}`;
}

/**
 * The name of a device that was thrown out after installing or last changing
 * a plugin, or null. Only a device maker tells this apart: the server names
 * it and leaves out its state once it is thrown out.
 */
export function thrownOutMaker(madeBy: unknown): string | null {
  if (!madeBy || typeof madeBy !== "object") return null;
  const { kind, label, state } = madeBy as { kind?: unknown; label?: unknown; state?: unknown };
  return kind === "session" && typeof label === "string" && label.trim() && state === undefined
    ? label
    : null;
}

// ---------------------------------------------------------------- what a new device may do

/**
 * The scopes to ask for a new device (D1): the caller's own without `ask`,
 * and without `admin` unless the person lets it change settings too.
 */
export function pairingScopes<S extends string>(
  scopes: readonly S[],
  changeSettings: boolean,
): S[] {
  return scopes.filter((scope) => scope !== "ask" && (changeSettings || scope !== "admin"));
}

/** Whether to offer "Let it change settings too": only a device with admin has it to give. */
export function offersSettings(scopes: readonly string[]): boolean {
  return scopes.includes("admin");
}
