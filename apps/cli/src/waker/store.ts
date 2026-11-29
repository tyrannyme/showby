// Wakes are files, so they survive restarts (B3). The command stays here (B5).
//
//   wakes/<key>.json                 waiting for its letter
//   wakes/running/<pid>~<key>.json   claimed by a waker, by atomic rename
//   wakes/done/<key>.json            its command ran and exited 0
//   wakes/failed/<key>.json          its command kept failing
//   wakes/dropped/<key>.json         its ask was withdrawn, or another wake follows it
//
// Nothing is deleted. A claim left by a waker that died goes back to waiting.
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DEFAULT_PROJECT, type Letter } from "@showby/protocol";

export interface Wake {
  server: string;
  project: string;
  /** The lane within the project. */
  lane: string;
  askId: number;
  command: string;
  cwd: string;
  createdAt: string;
  /** Failed runs so far. */
  attempts?: number;
  /** Not before this time, after a failure. */
  nextAt?: string;
  /** The letter that triggered it, kept so a retry does not depend on the inbox. */
  letter?: Letter;
  lastExitCode?: number;
  finishedAt?: string;
  /** Earlier asks this wake followed before they were superseded, oldest first. */
  followed?: number[];
  /** Why it was moved to dropped. */
  droppedReason?: string;
}

export function wakesDir(stateDir: string): string {
  return join(stateDir, "wakes");
}

export function wakeKey(server: string, askId: number): string {
  const digest = createHash("sha256").update(server).digest("hex").slice(0, 12);
  return `${digest}-${askId}`;
}

function writeAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

function readWake(path: string): Wake | undefined {
  try {
    const wake = JSON.parse(readFileSync(path, "utf8")) as Wake;
    return typeof wake.project === "string" ? wake : { ...wake, ...splitLane(wake.lane) };
  } catch {
    return undefined;
  }
}

/**
 * A wake written before projects names only a lane such as "game/main". It is
 * split at its first slash as the server's data was; with no slash, the lane
 * belongs to the default project.
 */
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

export function addWake(stateDir: string, wake: Wake): string {
  const dir = wakesDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${wakeKey(wake.server, wake.askId)}.json`);
  writeAtomic(path, wake);
  return path;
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
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const wake = readWake(join(dir, name));
      return wake ? [{ key: name.slice(0, -".json".length), wake }] : [];
    });
}

export function isWaiting(stateDir: string, key: string): boolean {
  return existsSync(join(wakesDir(stateDir), `${key}.json`));
}

/** A claimed wake: only the waker that renamed it holds this. */
export interface Claim {
  key: string;
  path: string;
  wake: Wake;
}

export function claim(stateDir: string, key: string): Claim | undefined {
  const dir = wakesDir(stateDir);
  mkdirSync(join(dir, "running"), { recursive: true });
  const path = join(dir, "running", `${process.pid}~${key}.json`);
  try {
    renameSync(join(dir, `${key}.json`), path);
  } catch {
    return undefined; // another waker got there first, or it is already done
  }
  const wake = readWake(path);
  if (!wake) return undefined;
  return { key, path, wake };
}

/**
 * Moves a claimed wake to done, failed, dropped, or back to waiting, with its
 * updated record. `key` re-keys it, for a wake that now follows another ask.
 */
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
  if (to !== "waiting") mkdirSync(join(dir, to), { recursive: true });
  writeAtomic(held.path, held.wake);
  renameSync(held.path, target);
}

export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Puts back claims whose waker is gone, so they run again. */
export function recover(stateDir: string): number {
  const running = join(wakesDir(stateDir), "running");
  let names: string[];
  try {
    names = readdirSync(running);
  } catch {
    return 0;
  }
  let count = 0;
  for (const name of names) {
    const match = /^(\d+)~(.+\.json)$/.exec(name);
    if (!match?.[1] || !match[2] || isAlive(Number(match[1]))) continue;
    try {
      renameSync(join(running, name), join(wakesDir(stateDir), match[2]));
      count++;
    } catch {
      // another waker recovered it
    }
  }
  return count;
}

const LOCK = "waker.lock";

/** The pid of a live waker holding the lock, if any. */
export function lockHolder(stateDir: string): number | undefined {
  try {
    const pid = Number(readFileSync(join(stateDir, LOCK), "utf8").trim());
    return isAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** Takes the waker lock if free. Returns a release function, or undefined if held. */
export function takeLock(stateDir: string): (() => void) | undefined {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, LOCK);
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = openSync(path, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(path, "utf8").trim() === String(process.pid)) unlinkSync(path);
        } catch {
          // already gone
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lockHolder(stateDir) !== undefined) return undefined;
      try {
        unlinkSync(path); // left by a waker that died
      } catch {
        // someone else cleared it
      }
    }
  }
  return undefined;
}
