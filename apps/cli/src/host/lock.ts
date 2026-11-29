// One Showby per data directory, and open mode only on loopback.
import { Database } from "bun:sqlite";
import { join } from "node:path";

/**
 * Hold an exclusive SQLite lock on <dataDir>/showby.lock for as long as this
 * process serves. The operating system drops the lock if the process dies, so
 * there is never a stale lock to clean up, on any platform.
 */
export function acquireLock(dataDir: string): { release(): void } {
  const db = new Database(join(dataDir, "showby.lock"), { create: true });
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("PRAGMA journal_mode = DELETE");
    db.run("BEGIN EXCLUSIVE");
  } catch {
    db.close();
    throw new Error(
      `Another Showby is already serving ${dataDir}. Stop it first, or pass --data with a different directory.`,
    );
  }
  return {
    release() {
      try {
        db.run("ROLLBACK");
      } catch {
        // Nothing to roll back.
      }
      db.close();
    },
  };
}

/** A hostname that only this machine can reach. */
export function isLoopback(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name === "::1" || name === "0:0:0:0:0:0:0:1") return true;
  if (/^127(\.\d{1,3}){3}$/.test(name)) return true;
  if (/^::ffff:127(\.\d{1,3}){3}$/.test(name)) return true;
  return false;
}

/** Refuse open mode anywhere but loopback (W5). */
export function checkBinding(options: { hostname: string; remote: boolean }): void {
  if (options.remote || isLoopback(options.hostname)) return;
  throw new Error(
    `Showby will not listen on ${options.hostname} without tokens. To serve other machines, pass --remote and set SHOWBY_PERSON_TOKEN to a secret of at least 24 characters.`,
  );
}

/** The host part of a URL for `hostname`, with brackets for IPv6. */
export function urlHost(hostname: string): string {
  return hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
}
