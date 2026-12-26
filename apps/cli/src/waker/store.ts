// Wakes are files, so they survive restarts. The command stays here.
//
//   wakes/<key>.json                 waiting for its letter
//   wakes/running/<pid>~<key>.json   claimed by a waker, by atomic rename
//   wakes/done/<key>.json            its command ran and exited 0
//   wakes/failed/<key>.json          its command kept failing
//   wakes/dropped/<key>.json         its ask was withdrawn, or another wake follows it
//   wakes/holds/<key>.json           a hold's wake, which makes a wake for each ask it holds
//   wakes/askers/<key>               the session that reads an ask's answer: the thread its wake
//                                    sends to, or else the one that asked
//   wakes/readers/<session>/<lane>.json  each lane a session reads, with the token to read it
//   wakes/rung/<key>.json            the asks a session's doorbell covers until it reads them
//   wakes/rung/<key>.looked          when `showby answers` last listed that session's held asks
//
// Nothing is deleted but a hold's wake, which is a setting. A claim left by a waker that died goes back to waiting.
// Files are owner-only, since a wake may keep the token its agent asked with.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DEFAULT_PROJECT, type Letter } from "@showby/protocol";
import { tryLock } from "../host/lock.ts";

export interface Wake {
  server: string;
  project: string;
  lane: string;
  askId: number;
  command: string;
  cwd: string;
  createdAt: string;
  /** The SHOWBY_TOKEN the agent asked with; removed once the wake is settled. */
  token?: string;
  attempts?: number;
  /** Not before this time, after a failure. */
  nextAt?: string;
  /** Its answer's letter, kept once it arrives; the wake is then ready to run. */
  letter?: Letter;
  /** The last letter this ask's wake ran for: only a later one makes it ready again. */
  after?: number;
  /** When its letter arrived; a batch waits for its answers to stop coming. */
  readyAt?: string;
  lastExitCode?: number;
  finishedAt?: string;
  /** Earlier asks this wake followed before they were superseded, oldest first. */
  followed?: number[];
  /** Why it was moved to dropped. */
  droppedReason?: string;
  /** Made by a hold's wake for an ask it held: the pattern. It runs at once, with no letter. */
  held?: string;
  /** The session that asked; a batch never holds two sessions' answers. */
  session?: string;
  /** Showby built it to ring the session: it rings once while the session has anything unread. */
  doorbell?: boolean;
  /** Settled without ringing, since its session still had something unread it was rung for. */
  silent?: boolean;
  /** Why a doorbell has not rung yet, such as "the thread's open question"; checked again at nextAt. */
  waitingFor?: string;
}

/** Wakes whoever holds `pattern` when one of its asks is held. */
export interface HoldWake {
  server: string;
  pattern: string;
  command: string;
  cwd: string;
  createdAt: string;
  token?: string;
  /** The session that held; `showby answers` there lists the asks it holds. */
  session?: string;
  /** Showby built it to ring the session, as an ask's doorbell. */
  doorbell?: boolean;
}

export function wakesDir(stateDir: string): string {
  return join(stateDir, "wakes");
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

export function wakeKey(server: string, askId: number): string {
  return `${digest(server)}-${askId}`;
}

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

function attempt<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

const readWake = (path: string): Wake | undefined =>
  attempt(() => {
    const wake = JSON.parse(readFileSync(path, "utf8")) as Wake;
    return typeof wake.project === "string" ? wake : { ...wake, ...splitLane(wake.lane) };
  }, undefined);

/** A wake from before projects names a lane like "game/main": split at its first slash, or default. */
export function splitLane(lane: string): { project: string; lane: string } {
  const slash = lane.indexOf("/");
  const project = slash > 0 ? lane.slice(0, slash) : "";
  if (
    slash > 0 &&
    slash < lane.length - 1 &&
    project.length <= 100 &&
    !project.includes("*") &&
    project.trim() === project
  ) {
    return { project, lane: lane.slice(slash + 1) };
  }
  return { project: DEFAULT_PROJECT, lane };
}

/** A held ask's wake is keyed apart from the wake of the agent that asked. */
export function keyOf(wake: Pick<Wake, "server" | "askId" | "held">): string {
  return `${wakeKey(wake.server, wake.askId)}${wake.held === undefined ? "" : "-held"}`;
}

export function addWake(stateDir: string, wake: Wake): string {
  const dir = wakesDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${keyOf(wake)}.json`);
  writeAtomic(path, wake);
  return path;
}

const askerPath = (stateDir: string, server: string, askId: number) =>
  join(wakesDir(stateDir), "askers", wakeKey(server, askId));

/** Remembers the session that reads an ask's answer, and that it reads the ask's lane. */
export function rememberReader(
  stateDir: string,
  server: string,
  ask: { id: number; project: string; lane: string },
  session: string,
  token?: string,
) {
  mkdirSync(join(wakesDir(stateDir), "askers"), { recursive: true });
  writeAtomic(askerPath(stateDir, server, ask.id), session);
  // One file per lane and token, so asks made at once never overwrite each other's.
  const lane: ReaderLane = { project: ask.project, lane: ask.lane, ...(token ? { token } : {}) };
  const dir = readersDir(stateDir, server, session);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, `${digest(JSON.stringify(lane))}.json`), lane);
}

/** A lane a session reads its answers in, and the token its ask was made with, if its own. */
export interface ReaderLane {
  project: string;
  lane: string;
  token?: string;
}

const readersDir = (stateDir: string, server: string, session: string) =>
  join(wakesDir(stateDir), "readers", `${digest(server)}-${digest(session)}`);

/** Every lane a session asked in, or was asked for in, on this machine. */
export function readerLanes(stateDir: string, server: string, session: string): ReaderLane[] {
  const dir = readersDir(stateDir, server, session);
  return attempt(() => readdirSync(dir), [])
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => attempt(() => [JSON.parse(readFileSync(join(dir, name), "utf8"))], []));
}

/** The session that reads an ask's answer on this machine, if one is known. */
export function readerOf(stateDir: string, server: string, askId: number): string | undefined {
  return attempt(
    () => JSON.parse(readFileSync(askerPath(stateDir, server, askId), "utf8")),
    undefined,
  );
}

/** An ask a session was rung for, or covered by its ring while it had not read; and since when. */
export interface RungAsk {
  askId: number;
  project: string;
  lane: string;
  at: string;
  /** The letter it was rung for; one after it is not what the session was told of. */
  letter?: number;
}

const rungPath = (stateDir: string, server: string, session: string, what: "json" | "looked") =>
  join(wakesDir(stateDir), "rung", `${digest(server)}-${digest(session)}.${what}`);

/** When a session's doorbell last rang, and the asks it covers until the session reads them. */
export interface Rung {
  at?: string;
  asks: RungAsk[];
}

/** Only the waker writes it. */
export function rungFor(stateDir: string, server: string, session: string): Rung {
  return attempt(
    () => JSON.parse(readFileSync(rungPath(stateDir, server, session, "json"), "utf8")) as Rung,
    { asks: [] },
  );
}

export function setRung(stateDir: string, server: string, session: string, rung: Rung) {
  mkdirSync(join(wakesDir(stateDir), "rung"), { recursive: true });
  writeAtomic(rungPath(stateDir, server, session, "json"), rung);
}

/** `showby answers` listed the session's held asks then: those it was rung for before are read.
 * A file of its own, so it never races the waker's. */
export function setLooked(stateDir: string, server: string, session: string, at: string): void {
  mkdirSync(join(wakesDir(stateDir), "rung"), { recursive: true });
  writeAtomic(rungPath(stateDir, server, session, "looked"), at);
}

export function lookedAt(stateDir: string, server: string, session: string): string | undefined {
  return attempt(
    () => JSON.parse(readFileSync(rungPath(stateDir, server, session, "looked"), "utf8")),
    undefined,
  );
}

const holdPath = (stateDir: string, server: string, pattern: string) =>
  join(wakesDir(stateDir), "holds", `${digest(server)}-${digest(pattern)}.json`);

export function setHoldWake(stateDir: string, hold: HoldWake): string {
  mkdirSync(join(wakesDir(stateDir), "holds"), { recursive: true });
  const path = holdPath(stateDir, hold.server, hold.pattern);
  writeAtomic(path, hold);
  return path;
}

export function removeHoldWake(stateDir: string, server: string, pattern: string): boolean {
  return attempt(() => (rmSync(holdPath(stateDir, server, pattern)), true), false);
}

export function listHoldWakes(stateDir: string): HoldWake[] {
  const dir = join(wakesDir(stateDir), "holds");
  return attempt(() => readdirSync(dir), [])
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) =>
      attempt(() => [JSON.parse(readFileSync(join(dir, name), "utf8")) as HoldWake], []),
    );
}

export interface Stored {
  key: string;
  wake: Wake;
}

export function listWaiting(stateDir: string): Stored[] {
  return readFolder(wakesDir(stateDir));
}

export function listFinished(stateDir: string, folder: "done" | "failed" | "dropped"): Stored[] {
  return readFolder(join(wakesDir(stateDir), folder));
}

function readFolder(dir: string): Stored[] {
  return attempt(() => readdirSync(dir), [])
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const wake = readWake(join(dir, name));
      return wake ? [{ key: name.slice(0, -".json".length), wake }] : [];
    });
}

function runningPath(dir: string, key: string): string {
  return join(dir, "running", `${process.pid}~${key}.json`);
}

/** The lock holder recovered all other claims. A finished command still owns its answer. */
export function hasWake(stateDir: string, key: string): boolean {
  const dir = wakesDir(stateDir);
  const file = `${key}.json`;
  return (
    existsSync(join(dir, file)) ||
    existsSync(runningPath(dir, key)) ||
    existsSync(join(dir, "done", file)) ||
    existsSync(join(dir, "failed", file))
  );
}

/** The newest finished wake of `key`, whichever way it finished. */
export function lastFinished(stateDir: string, key: string): Wake | undefined {
  const wakes = (["done", "failed", "dropped"] as const).flatMap((folder) => {
    const dir = join(wakesDir(stateDir), folder);
    return attempt(() => readdirSync(dir), [])
      .filter((name) => name === `${key}.json` || name.startsWith(`${key}~`))
      .flatMap((name) => readWake(join(dir, name)) ?? []);
  });
  // Not localeCompare: the compiled binary leaves it out.
  let last: Wake | undefined;
  for (const wake of wakes)
    if (!last || (wake.finishedAt ?? "") > (last.finishedAt ?? "")) last = wake;
  return last;
}

/** The wake waits for its ask's next letter: what it held, and its tries at it, are over. */
export function waitAgain(wake: Wake): void {
  wake.after = Math.max(wake.after ?? 0, wake.letter?.id ?? 0);
  for (const key of [
    ...(["letter", "readyAt", "attempts", "nextAt", "waitingFor", "lastExitCode"] as const),
    ...(["finishedAt", "silent", "droppedReason"] as const),
  ])
    delete wake[key];
}

export interface Claim {
  key: string;
  path: string;
  wake: Wake;
}

export function claim(stateDir: string, key: string): Claim | undefined {
  const dir = wakesDir(stateDir);
  mkdirSync(join(dir, "running"), { recursive: true });
  const path = runningPath(dir, key);
  try {
    renameSync(join(dir, `${key}.json`), path);
  } catch {
    return undefined; // another waker got there first, or it is already done
  }
  const wake = readWake(path);
  if (!wake) return undefined;
  return { key, path, wake };
}

/** `key` re-keys it, for a wake that now follows another ask. */
export function settle(
  stateDir: string,
  held: Claim,
  to: "done" | "failed" | "dropped" | "waiting",
  key = held.key,
): void {
  const dir = wakesDir(stateDir);
  let target = to === "waiting" ? join(dir, `${key}.json`) : join(dir, to, `${key}.json`);
  // A finished record is never overwritten, even by a later wake for the same ask.
  if (to !== "waiting" && existsSync(target)) target = join(dir, to, `${key}~${Date.now()}.json`);
  if (to !== "waiting") {
    mkdirSync(join(dir, to), { recursive: true });
    delete held.wake.token; // nothing there is ever deleted
  }
  writeAtomic(held.path, held.wake);
  renameSync(held.path, target);
}

/** Only the waker holding the lock may recover claims, so all of them are left by dead wakers. */
export function recover(stateDir: string): number {
  const running = join(wakesDir(stateDir), "running");
  let count = 0;
  for (const name of attempt(() => readdirSync(running), [])) {
    const key = /^\d+~(.+\.json)$/.exec(name)?.[1];
    if (!key) continue;
    try {
      renameSync(join(running, name), join(wakesDir(stateDir), key));
      count++;
    } catch {
      // gone already
    }
  }
  return count;
}

/** One waker per state directory. The lock is the operating system's, so it is never stale. */
export function lockWaker(stateDir: string): (() => void) | undefined {
  mkdirSync(wakesDir(stateDir), { recursive: true });
  const lock = tryLock(join(wakesDir(stateDir), "waker.lock"));
  return lock && (() => lock.release());
}

export function wakerRunning(stateDir: string): boolean {
  const release = lockWaker(stateDir);
  release?.();
  return release === undefined;
}
