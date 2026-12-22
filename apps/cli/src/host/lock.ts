import { Database } from "bun:sqlite";
import { join } from "node:path";

/** A database nobody refers to is closed when garbage is collected, which would drop its lock. */
const held = new Set<Database>();

/**
 * Holds `path` locked until released. The operating system drops the lock if
 * the process dies, so it is never stale. Undefined when another holds it.
 */
export function tryLock(path: string): { release(): void } | undefined {
  const db = new Database(path, { create: true });
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("PRAGMA journal_mode = DELETE");
    db.run("BEGIN EXCLUSIVE");
  } catch {
    db.close();
    return undefined;
  }
  held.add(db);
  return {
    release() {
      held.delete(db);
      try {
        db.run("ROLLBACK");
      } catch {
        // Nothing to roll back.
      }
      db.close();
    },
  };
}

export function acquireLock(dataDir: string): { release(): void } {
  const lock = tryLock(join(dataDir, "showby.lock"));
  if (!lock) {
    throw new Error(
      `Another Showby is already serving ${dataDir}. Stop it first, or pass --data with a different directory.`,
    );
  }
  return lock;
}

export function isLoopback(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name === "::1" || name === "0:0:0:0:0:0:0:1") return true;
  if (/^127(\.\d{1,3}){3}$/.test(name)) return true;
  if (/^::ffff:127(\.\d{1,3}){3}$/.test(name)) return true;
  return false;
}

export function checkBinding(options: { hostname: string; remote: boolean }): void {
  if (options.remote || isLoopback(options.hostname)) return;
  throw new Error(
    `Showby will not listen on ${options.hostname} without tokens. To serve other machines, pass --remote and set SHOWBY_PERSON_TOKEN to a secret of at least 24 characters.`,
  );
}

export function urlHost(hostname: string): string {
  return hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
}
