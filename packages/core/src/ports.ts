// What a host must provide. The local host fills these with Bun's SQLite and
// the disk; the Cloudflare host with a Durable Object's SQLite and R2.
import type { Actor, OperationName, ServerOperationName } from "@showby/protocol";

export type SqlValue = string | number | null;

/**
 * A synchronous SQLite connection. Both hosts have one, which lets every rule
 * run inside one transaction with no awaits in the middle.
 */
export interface Sql {
  /** Run a query and return its rows. Placeholders are `?`. */
  all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[];
  /** Run a statement for its effect. One statement per call. */
  run(query: string, ...params: SqlValue[]): void;
  /** Run `fn` atomically. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T;
}

/** Where the bytes of takes and plugins live, keyed by SHA-256. */
export interface Blobs {
  head(sha256: string): Promise<{ size: number } | null>;
  /** Store a stream. Must leave nothing behind if the stream fails. */
  put(sha256: string, body: ReadableStream<Uint8Array>): Promise<{ size: number }>;
  /** Read all of a blob, or `length` bytes from `offset`. */
  get(
    sha256: string,
    range?: { offset: number; length?: number },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  /**
   * Remove a blob, if the host can. Optional: the server only uses it to drop
   * the parts of an upload once they are joined. Removing a missing blob is
   * not an error.
   */
  delete?(sha256: string): Promise<void>;
}

/** A device to send a push message to, with the keys to encrypt it. */
export interface PushTarget {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** What the device is told about, from the token that subscribed it. */
  scopes: ("answer" | "review")[];
  /** The name the person knows it by. */
  label: string;
}

export interface CoreDeps {
  sql: Sql;
  now: () => Date;
  /** Random bytes for token secrets. Defaults to crypto.getRandomValues. */
  random?: (bytes: number) => Uint8Array;
}

/** The operations the core implements: all but the few the server answers itself. */
export type CoreOperationName = Exclude<OperationName, ServerOperationName>;

/** An actor holding every scope: the person, or anyone in open mode. */
export const PERSON: Actor = { scopes: ["ask", "review", "answer", "watch", "admin"] };
