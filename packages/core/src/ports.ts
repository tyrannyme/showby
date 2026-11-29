// What a host must provide. The local host fills these with Bun's SQLite and
// the disk; the Cloudflare host with a Durable Object's SQLite and R2.
import type {
  Actor,
  BlobRecord,
  Input,
  OperationName,
  Output,
  PushLogEntry,
  ServerOperationName,
} from "@showby/protocol";
import type { DeviceMethods } from "./devices.ts";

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

/**
 * The rules. One synchronous method per operation; each checks the actor's
 * scope, runs in a transaction, and throws ShowbyError to refuse.
 * `inbox` and `events` return at once here: the server does the waiting.
 */
export type Core = {
  [K in CoreOperationName]: (actor: Actor, input: Input<K>) => Output<K>;
} & DeviceMethods & {
    /** Create or upgrade the tables. Call once before anything else. */
    migrate(): void;
    /** Record a blob the server has stored, so `ask` and `putPlugin` accept it. */
    registerBlob(record: BlobRecord): void;
    getBlob(sha256: string): BlobRecord | null;
    /** The actor for a token secret, or null. Records the token's last use. */
    authenticate(secret: string): Actor | null;
    /** The blob and type behind a take's file, for serving it. */
    fileBlob(
      askId: number,
      index: number,
    ): { blob: string; mime: string; name: string; size: number } | null;
    /**
     * The blob and sniffed type behind a project's icon, with its version, when
     * the actor may read the project's name; null otherwise (J9).
     */
    projectIconBlob(
      actor: Actor,
      project: string,
    ): { blob: string; mime: string; size: number; version: number } | null;
    /** The blob and sniffed type behind a scheme's current backdrop, with its version (T3). */
    backdropBlob(
      scheme: string,
    ): { blob: string; mime: string; size: number; version: number } | null;
    /** The blob and type behind an enabled plugin's file. */
    pluginBlob(pluginId: string, path: string): { blob: string; mime: string; size: number } | null;
    /** The highest event sequence number so far; 0 when none. */
    lastSeq(): number;
    /**
     * A value only the server reads: the VAPID key pair, the notifier's state.
     * No operation exposes these. Null when unset.
     */
    getPrivate(key: string): string | null;
    /** Store a private value; null removes it. */
    setPrivate(key: string, value: string | null): void;
    /** Devices that may be told about `scope`, leaving out any whose subscription is gone. */
    pushTargets(scope: "answer" | "review"): PushTarget[];
    /** The device with this endpoint, gone or not, or null. */
    pushTarget(endpoint: string): (PushTarget & { failed: boolean }) | null;
    /** What the push service said: "sent" records the time, "gone" marks the device failed. */
    recordPush(id: number, outcome: "sent" | "gone"): void;
    /** When the earliest "not now" ends, or null when nothing is snoozed. */
    nextSnoozeEnd(): string | null;
    /** Add a line to the notification log, keeping the newest PUSH_LOG_KEEP. */
    logPush(entry: Omit<PushLogEntry, "id" | "at">): void;
  };

/** An actor holding every scope: the person, or anyone in open mode. */
export const PERSON: Actor = { scopes: ["ask", "review", "answer", "watch", "admin"] };
