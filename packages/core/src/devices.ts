// Signed-in devices: sessions, pairings and passkeys. The core stores and
// checks secrets by their hashes; the server does what needs Web Crypto (a
// passkey's signature, a challenge's HMAC) and the request's address.
//
// Every session, pairing and passkey records its parent: the token, the
// person token, the session or the passkey that made it. Two acts end things:
// - Leaving: a device signs itself out, or its session lapses after 90 days
//   unused. Only that session ends; what it made moves up to its own parent,
//   so the chain stays whole and can still be thrown out from above.
// - Throwing out: signing another device out, removing a passkey, revoking a
//   token, a new person token. That ends it and everything below it, however
//   many levels down.
// Unused pairings end with their maker either way.
import {
  CODE_ALPHABET,
  normalizeCode,
  PAIRING_MINUTES,
  type MadeBy,
  type Passkey,
  type Scope,
  type Session,
  type SessionVia,
  SESSION_IDLE_DAYS,
  SESSION_PREFIX,
  ShowbyError,
  type Actor,
  type EventType,
  type OPERATIONS,
  type Output,
} from "@showby/protocol";
import type { Sql } from "./ports.ts";
import { sha256Hex } from "./sha256.ts";
import { base64url } from "./util.ts";

/**
 * The tables. They are one migration in schema.ts; at a merge only its place
 * in that list changes.
 */
export const DEVICE_TABLES: string[] = [
  `CREATE TABLE sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    secret_hash TEXT NOT NULL UNIQUE,
    via TEXT NOT NULL,
    parent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX sessions_parent ON sessions (parent)`,
  `CREATE TABLE pairings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    label TEXT,
    secret_hash TEXT NOT NULL UNIQUE,
    code_hash TEXT UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX pairings_parent ON pairings (parent)`,
  `CREATE TABLE pairing_failures (at TEXT NOT NULL)`,
  `CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credential_id TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    algorithm INTEGER NOT NULL,
    transports TEXT NOT NULL,
    origin TEXT NOT NULL,
    rp_id TEXT NOT NULL,
    label TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    sign_count INTEGER NOT NULL,
    parent TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  )`,
  `CREATE INDEX passkeys_parent ON passkeys (parent)`,
  `CREATE TABLE spent_challenges (
    nonce TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  )`,
];

/** Wrong short codes allowed, across all callers, before every code is voided. */
export const CODE_FAILURE_LIMIT = 8;
/** Live sessions one parent may have; past this the least recently used is ended. */
export const MAX_SESSIONS_PER_PARENT = 20;
/** Pairings outstanding at once; past this the oldest goes. */
const MAX_PAIRINGS = 20;
/** A session's last use is written at most this often. */
const TOUCH_MS = 60_000;
/** Revoked and lapsed sessions are kept this long for the record, then dropped. */
const KEEP_ENDED_DAYS = 90;
const CODE_LENGTH = 8;
const USER_ID_KEY = "passkey.user";
const PERSON_MARK_KEY = "person.mark";
const CHALLENGE_KEY = "passkey.challenge-key";

/**
 * Who made something: "person" (the person token), "token:<id>",
 * "session:<id>" or "passkey:<id>".
 */
export type Parent = string;

interface SessionRow {
  id: number;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  via: SessionVia;
  parent: Parent;
  created_at: string;
  last_used_at: string;
  revoked_at: string | null;
}

interface PairingRow {
  id: number;
  parent: Parent;
  scopes: string;
  project: string | null;
  lane: string | null;
  label: string | null;
  expires_at: string;
}

interface PasskeyRow {
  id: number;
  credential_id: string;
  public_key: string;
  algorithm: number;
  transports: string;
  origin: string;
  rp_id: string;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  sign_count: number;
  parent: Parent;
  created_at: string;
  last_used_at: string | null;
}

/** What a session made by pasting a token may do, and who made it. */
export interface Grant {
  scopes: readonly Scope[];
  /** The project pattern the grant was limited to, if any. */
  project?: string | null;
  lane?: string | null;
  via: SessionVia;
  label: string;
  parent: Parent;
}

/** A new session: its secret, for the cookie only, and who it acts as. */
export interface SignedIn {
  secret: string;
  actor: Actor;
}

/** A stored passkey, as the server needs it to check a signature. */
export interface StoredPasskey {
  id: number;
  publicKey: string;
  algorithm: number;
  signCount: number;
  /** The exact origin it was added at, and its relying party id. */
  origin: string;
  rpId: string;
}

/** What the server has verified about a new passkey. */
export interface NewPasskey {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  transports: string[];
  label: string;
  signCount: number;
  origin: string;
  rpId: string;
}

/** Device methods the server calls. None of them is an operation. */
export interface DeviceMethods {
  /** Make a session for a grant the server has checked. */
  createSession(grant: Grant): SignedIn;
  /** The actor for a session secret, or null when unknown, revoked or unused too long. */
  authenticateSession(secret: string): Actor | null;
  /** The session's id and label, for `me`; null once it has ended or lapsed. */
  sessionInfo(id: number): { id: number; label: string } | null;
  /** True while a token is not revoked. */
  tokenLive(id: number): boolean;
  /** Sign out: the session leaves, and what it made moves up to its own parent. */
  endSession(id: number): void;
  /**
   * Spend a pairing's link secret or short code on a new session, or null.
   * The device's own label wins, then the one the pairing was made with.
   */
  redeemPairing(
    request: { secret?: string; code?: string },
    label: string | undefined,
    fallback: string,
  ): SignedIn | null;
  /** The key passkey challenges are signed with, base64url, made once. */
  challengeKey(): string;
  /** Mark a challenge's nonce used: true the first time, false ever after (until it expires). */
  spendChallenge(nonce: string, expiresAt: string): boolean;
  /** The id the person's passkeys are made under, base64url, made once. */
  passkeyUserId(): string;
  /** Every stored credential, for `excludeCredentials`. */
  passkeyCredentials(): { id: string; transports: string[] }[];
  passkeyFor(credentialId: string): StoredPasskey | null;
  /** Store a passkey the server verified. It grants the actor's scopes and limits. */
  addPasskey(actor: Actor, passkey: NewPasskey): Passkey;
  /** Sign in with a verified passkey; null when its counter went backwards or it was removed. */
  passkeySignIn(id: number, signCount: number, label: string): SignedIn | null;
  /**
   * The server's person token, by a hash of it. When it differs from the last
   * one seen, everything made from the old one ends. Called once at start.
   */
  adoptPersonToken(mark: string): void;
}

type DeviceOperation =
  | "listSessions"
  | "revokeSession"
  | "renameSession"
  | "startPairing"
  | "listPasskeys"
  | "removePasskey";
type DeviceHandlers = {
  [K in DeviceOperation]: (
    actor: Actor,
    input: ReturnType<(typeof OPERATIONS)[K]["input"]["parse"]>,
    now: string,
  ) => Output<K>;
};

export interface DeviceDeps {
  sql: Sql;
  now: () => Date;
  random: (bytes: number) => Uint8Array;
  emit: (type: EventType, at: string, extra?: { data?: unknown }) => void;
}

/** Who an actor is, as the parent of what it makes. */
export function parentOf(actor: Actor): Parent {
  if (actor.sessionId !== undefined) return `session:${actor.sessionId}`;
  if (actor.tokenId !== undefined) return `token:${actor.tokenId}`;
  return "person";
}

function cleanLabel(label: string): string {
  // oxlint-disable-next-line no-control-regex
  const plain = label.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ");
  return plain.trim().slice(0, 100) || "A browser";
}

function toActor(row: {
  id: number;
  scopes: string;
  project: string | null;
  lane: string | null;
}): Actor {
  const actor: Actor = { scopes: JSON.parse(row.scopes) as Scope[], sessionId: row.id };
  if (row.project !== null) actor.project = row.project;
  if (row.lane !== null) actor.lane = row.lane;
  return actor;
}

function later(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PAIRING_MS = PAIRING_MINUTES * 60_000;

/** Sessions in use were used after this: not revoked, and used within SESSION_IDLE_DAYS. */
function liveSince(now: string): string {
  return later(now, -SESSION_IDLE_DAYS * DAY_MS);
}

export function createDevices(deps: DeviceDeps): {
  handlers: DeviceHandlers;
  methods: DeviceMethods;
  /** A token was revoked: end everything that came from it. */
  revokeToken(tokenId: number, now: string): void;
} {
  const { sql, random, emit } = deps;
  const iso = () => deps.now().toISOString();

  function sessionRow(id: number, now: string): SessionRow | undefined {
    return sql.all<SessionRow>(
      "SELECT * FROM sessions WHERE id = ? AND revoked_at IS NULL AND last_used_at > ?",
      id,
      liveSince(now),
    )[0];
  }

  function toSession(row: SessionRow, current?: number): Session {
    const session: Session = {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopes) as Scope[],
      via: row.via,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
      madeBy: madeBy(row.parent),
      descendants: descendants(`session:${row.id}`),
    };
    if (row.project !== null) session.project = row.project;
    if (row.lane !== null) session.lane = row.lane;
    if (row.id === current) session.current = true;
    return session;
  }

  function toPasskey(row: PasskeyRow): Passkey {
    const passkey: Passkey = {
      id: row.id,
      label: row.label,
      scopes: JSON.parse(row.scopes) as Scope[],
      createdAt: row.created_at,
      madeBy: madeBy(row.parent),
      descendants: descendants(`passkey:${row.id}`),
    };
    if (row.project !== null) passkey.project = row.project;
    if (row.lane !== null) passkey.lane = row.lane;
    if (row.last_used_at !== null) passkey.lastUsedAt = row.last_used_at;
    return passkey;
  }

  /** A parent key in words for the listings. */
  function madeBy(parent: Parent): MadeBy {
    const [kind, value] = parent.split(":") as [MadeBy["kind"], string | undefined];
    if (kind === "person" || value === undefined) return { kind: "person" };
    const id = Number(value);
    const table = kind === "token" ? "tokens" : kind === "session" ? "sessions" : "passkeys";
    const column = kind === "token" ? "name" : "label";
    const label = sql.all<{ label: string }>(
      `SELECT ${column} AS label FROM ${table} WHERE id = ?`,
      id,
    )[0]?.label;
    return label === undefined ? { kind, id } : { kind, id, label };
  }

  /** Live sessions and passkeys below `parent`, however deep. */
  function descendants(parent: Parent): number {
    let count = 0;
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM sessions WHERE parent = ? AND revoked_at IS NULL",
      parent,
    )) {
      count += 1 + descendants(`session:${row.id}`);
    }
    for (const row of sql.all<{ id: number }>("SELECT id FROM passkeys WHERE parent = ?", parent)) {
      count += 1 + descendants(`passkey:${row.id}`);
    }
    return count;
  }

  /**
   * A session leaves: it ends, its unused pairings end, and the sessions and
   * passkeys it made move up to its own parent.
   */
  function leaveSession(id: number, now: string) {
    const row = sql.all<{ parent: Parent }>(
      "SELECT parent FROM sessions WHERE id = ? AND revoked_at IS NULL",
      id,
    )[0];
    if (!row) return;
    const key = `session:${id}`;
    sql.run("UPDATE sessions SET revoked_at = ? WHERE id = ?", now, id);
    sql.run("DELETE FROM pairings WHERE parent = ?", key);
    sql.run(
      "UPDATE sessions SET parent = ? WHERE parent = ? AND revoked_at IS NULL",
      row.parent,
      key,
    );
    sql.run("UPDATE passkeys SET parent = ? WHERE parent = ?", row.parent, key);
  }

  /**
   * Sessions unused for SESSION_IDLE_DAYS leave, as if they had signed out, so
   * nothing below them is lost or left hanging from a session nobody can see.
   * Each one's parent is read as it leaves, so the order does not matter.
   */
  function sweepLapsed(now: string) {
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM sessions WHERE revoked_at IS NULL AND last_used_at <= ? ORDER BY id",
      liveSince(now),
    )) {
      leaveSession(row.id, now);
    }
  }

  /** Throw out everything `parent` made: its pairings, sessions and passkeys, and theirs. */
  function endChildren(parent: Parent, now: string) {
    sql.run("DELETE FROM pairings WHERE parent = ?", parent);
    for (const row of sql.all<{ id: number }>(
      "SELECT id FROM sessions WHERE parent = ? AND revoked_at IS NULL",
      parent,
    )) {
      endSession(row.id, now);
    }
    for (const row of sql.all<{ id: number }>("SELECT id FROM passkeys WHERE parent = ?", parent)) {
      dropPasskey(row.id, now);
    }
  }

  /** Throw a session out, with everything below it. */
  function endSession(id: number, now: string) {
    sql.run("UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now, id);
    endChildren(`session:${id}`, now);
  }

  function dropPasskey(id: number, now: string): boolean {
    const found = sql.all("SELECT id FROM passkeys WHERE id = ?", id).length > 0;
    if (found) {
      sql.run("DELETE FROM passkeys WHERE id = ?", id);
      endChildren(`passkey:${id}`, now);
    }
    return found;
  }

  function createSession(grant: Grant): SignedIn {
    return sql.transaction(() => {
      const now = iso();
      // Lapsed sessions leave first, so pruning old rows never cuts a chain.
      sweepLapsed(now);
      sql.run(
        "DELETE FROM sessions WHERE revoked_at < ? OR last_used_at < ?",
        later(now, -KEEP_ENDED_DAYS * DAY_MS),
        later(liveSince(now), -KEEP_ENDED_DAYS * DAY_MS),
      );
      // One parent may hold only so many sessions; the least used leave.
      const live = sql.all<{ id: number }>(
        "SELECT id FROM sessions WHERE parent = ? AND revoked_at IS NULL AND last_used_at > ? ORDER BY last_used_at, id",
        grant.parent,
        liveSince(now),
      );
      for (const row of live.slice(0, Math.max(0, live.length - MAX_SESSIONS_PER_PARENT + 1))) {
        leaveSession(row.id, now);
      }
      const secret = SESSION_PREFIX + base64url(random(32));
      const scopes = [...new Set(grant.scopes)];
      const id = sql.all<{ id: number }>(
        `INSERT INTO sessions (label, scopes, project, lane, secret_hash, via, parent, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        cleanLabel(grant.label),
        JSON.stringify(scopes),
        grant.project ?? null,
        grant.lane ?? null,
        sha256Hex(secret),
        grant.via,
        grant.parent,
        now,
        now,
      )[0]!.id;
      return {
        secret,
        actor: toActor({
          id,
          scopes: JSON.stringify(scopes),
          project: grant.project ?? null,
          lane: grant.lane ?? null,
        }),
      };
    });
  }

  function makeCode(): { code: string; hash: string } {
    for (;;) {
      let code = "";
      while (code.length < CODE_LENGTH) {
        // Rejection sampling keeps every character equally likely.
        for (const byte of random(16)) {
          if (byte < 248 && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % 31];
        }
      }
      const hash = sha256Hex(code);
      if (sql.all("SELECT id FROM pairings WHERE code_hash = ?", hash).length === 0) {
        return { code, hash };
      }
    }
  }

  /** Count a wrong code; past the limit, void every outstanding code. */
  function countFailure(now: string) {
    sql.run("DELETE FROM pairing_failures WHERE at <= ?", later(now, -PAIRING_MS));
    sql.run("INSERT INTO pairing_failures (at) VALUES (?)", now);
    const failures = sql.all<{ n: number }>("SELECT COUNT(*) AS n FROM pairing_failures")[0]!.n;
    if (failures >= CODE_FAILURE_LIMIT) {
      sql.run("UPDATE pairings SET code_hash = NULL");
      sql.run("DELETE FROM pairing_failures");
    }
  }

  function passkeyRow(id: number): PasskeyRow | undefined {
    return sql.all<PasskeyRow>("SELECT * FROM passkeys WHERE id = ?", id)[0];
  }

  function privateValue(key: string, make: () => string): string {
    return sql.transaction(() => {
      const stored = sql.all<{ value: string }>("SELECT value FROM private WHERE key = ?", key)[0];
      if (stored) return stored.value;
      const value = make();
      sql.run("INSERT INTO private (key, value) VALUES (?, ?)", key, value);
      return value;
    });
  }

  const handlers: DeviceHandlers = {
    listSessions(actor, _input, now) {
      sweepLapsed(now);
      const rows = sql.all<SessionRow>(
        "SELECT * FROM sessions WHERE revoked_at IS NULL AND last_used_at > ? ORDER BY id",
        liveSince(now),
      );
      return { sessions: rows.map((row) => toSession(row, actor.sessionId)) };
    },

    revokeSession(actor, input, now) {
      if (input.id !== actor.sessionId && !actor.scopes.includes("admin")) {
        throw new ShowbyError(
          "forbidden",
          "Only an admin may sign out another device. Any device may sign itself out.",
          { hint: "Sign out on that device, or use one signed in with the admin scope." },
        );
      }
      sweepLapsed(now);
      if (!sessionRow(input.id, now)) return { revoked: false, ended: 0 };
      // Signing itself out is leaving; signing another out is throwing it out.
      if (input.id === actor.sessionId) {
        leaveSession(input.id, now);
        return { revoked: true, ended: 0 };
      }
      const ended = descendants(`session:${input.id}`);
      endSession(input.id, now);
      return { revoked: true, ended };
    },

    renameSession(actor, input, now) {
      const id = input.id ?? actor.sessionId;
      if (id === undefined) {
        throw new ShowbyError("invalid", "Only a signed-in browser has a session to rename.", {
          hint: "Pass the id of the session to rename.",
        });
      }
      const own = id === actor.sessionId;
      const personLevel = actor.scopes.includes("answer") || actor.scopes.includes("review");
      if (!actor.scopes.includes("admin") && !(own && personLevel)) {
        throw new ShowbyError(
          "forbidden",
          own
            ? "This device may not rename itself: that needs the answer or review scope."
            : "Only an admin may rename another device.",
        );
      }
      if (!sessionRow(id, now)) {
        throw new ShowbyError("not_found", `There is no signed-in device ${id}.`);
      }
      sql.run("UPDATE sessions SET label = ? WHERE id = ?", cleanLabel(input.label), id);
      return toSession(sessionRow(id, now)!, actor.sessionId);
    },

    startPairing(actor, input, now) {
      const scopes = input?.scopes
        ? [...new Set(input.scopes)]
        : actor.scopes.filter((scope) => scope !== "ask");
      const missing = scopes.filter((scope) => !actor.scopes.includes(scope));
      if (missing.length > 0) {
        throw new ShowbyError(
          "forbidden",
          `A new device can only get scopes you hold, and you do not hold ${missing.join(", ")}.`,
          { hint: `Ask for some of: ${actor.scopes.join(", ")}.` },
        );
      }
      if (scopes.length === 0) {
        throw new ShowbyError("invalid", "A device signed in this way could do nothing.", {
          hint: "Name the scopes it should have, such as --scope answer.",
        });
      }
      const parent = parentOf(actor);
      sql.run("DELETE FROM pairings WHERE parent = ? OR expires_at <= ?", parent, now);
      const outstanding = sql.all<{ id: number }>("SELECT id FROM pairings ORDER BY id");
      for (const row of outstanding.slice(0, Math.max(0, outstanding.length - MAX_PAIRINGS + 1))) {
        sql.run("DELETE FROM pairings WHERE id = ?", row.id);
      }
      const secret = base64url(random(24));
      const { code, hash } = makeCode();
      const expiresAt = later(now, PAIRING_MS);
      sql.run(
        `INSERT INTO pairings (parent, scopes, project, lane, label, secret_hash, code_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        parent,
        JSON.stringify(scopes),
        actor.project ?? null,
        actor.lane ?? null,
        input?.label ?? null,
        sha256Hex(secret),
        hash,
        now,
        expiresAt,
      );
      // The server puts its own origin in front of the path.
      return { code: `${code.slice(0, 4)}-${code.slice(4)}`, url: `/pair#${secret}`, expiresAt };
    },

    listPasskeys(_actor, _input, now) {
      sweepLapsed(now);
      const rows = sql.all<PasskeyRow>("SELECT * FROM passkeys ORDER BY id");
      return { passkeys: rows.map(toPasskey) };
    },

    removePasskey(_actor, input, now) {
      sweepLapsed(now);
      const ended = descendants(`passkey:${input.id}`);
      const removed = dropPasskey(input.id, now);
      return { removed, ended: removed ? ended : 0 };
    },
  };

  const methods: DeviceMethods = {
    createSession,

    authenticateSession(secret) {
      if (!secret.startsWith(SESSION_PREFIX)) return null;
      return sql.transaction(() => {
        const now = iso();
        const row = sql.all<SessionRow>(
          "SELECT * FROM sessions WHERE secret_hash = ? AND revoked_at IS NULL AND last_used_at > ?",
          sha256Hex(secret),
          liveSince(now),
        )[0];
        if (!row) return null;
        if (Date.parse(now) - Date.parse(row.last_used_at) >= TOUCH_MS) {
          sql.run("UPDATE sessions SET last_used_at = ? WHERE id = ?", now, row.id);
        }
        return toActor(row);
      });
    },

    sessionInfo(id) {
      const row = sessionRow(id, iso());
      return row ? { id: row.id, label: row.label } : null;
    },

    tokenLive(id) {
      return sql.all("SELECT id FROM tokens WHERE id = ? AND revoked_at IS NULL", id).length > 0;
    },

    endSession(id) {
      sql.transaction(() => leaveSession(id, iso()));
    },

    redeemPairing(request, label, fallback) {
      return sql.transaction(() => {
        const now = iso();
        sql.run("DELETE FROM pairings WHERE expires_at <= ?", now);
        let row: PairingRow | undefined;
        if (request.secret !== undefined) {
          row = sql.all<PairingRow>(
            "SELECT * FROM pairings WHERE secret_hash = ?",
            sha256Hex(request.secret),
          )[0];
          if (!row) return null;
        } else {
          // Every wrong code is hashed and looked up the same way, so a wrong,
          // spent, expired or voided code takes the same path and answer.
          const code = normalizeCode(request.code ?? "");
          row = sql.all<PairingRow>(
            "SELECT * FROM pairings WHERE code_hash = ?",
            sha256Hex(code),
          )[0];
          if (!row) {
            countFailure(now);
            return null;
          }
        }
        // Using either secret spends both.
        sql.run("DELETE FROM pairings WHERE id = ?", row.id);
        const scopes = JSON.parse(row.scopes) as Scope[];
        const name = cleanLabel(label ?? row.label ?? fallback);
        // The new device belongs to whoever made the pairing, and ends with it.
        const made = createSession({
          scopes,
          project: row.project,
          lane: row.lane,
          via: "pairing",
          label: name,
          parent: row.parent,
        });
        emit("device.paired", now, {
          data: { session: made.actor.sessionId, label: name, scopes },
        });
        return made;
      });
    },

    challengeKey() {
      return privateValue(CHALLENGE_KEY, () => base64url(random(32)));
    },

    spendChallenge(nonce, expiresAt) {
      return sql.transaction(() => {
        const now = iso();
        if (expiresAt <= now) return false;
        sql.run("DELETE FROM spent_challenges WHERE expires_at <= ?", now);
        if (sql.all("SELECT nonce FROM spent_challenges WHERE nonce = ?", nonce).length > 0) {
          return false;
        }
        sql.run("INSERT INTO spent_challenges (nonce, expires_at) VALUES (?, ?)", nonce, expiresAt);
        return true;
      });
    },

    passkeyUserId() {
      return privateValue(USER_ID_KEY, () => base64url(random(16)));
    },

    passkeyCredentials() {
      return sql
        .all<{ credential_id: string; transports: string }>(
          "SELECT credential_id, transports FROM passkeys ORDER BY id",
        )
        .map((row) => ({ id: row.credential_id, transports: JSON.parse(row.transports) }));
    },

    passkeyFor(credentialId) {
      const row = sql.all<PasskeyRow>(
        "SELECT * FROM passkeys WHERE credential_id = ?",
        credentialId,
      )[0];
      return row
        ? {
            id: row.id,
            publicKey: row.public_key,
            algorithm: row.algorithm,
            signCount: row.sign_count,
            origin: row.origin,
            rpId: row.rp_id,
          }
        : null;
    },

    addPasskey(actor, passkey) {
      return sql.transaction(() => {
        const now = iso();
        if (actor.sessionId !== undefined && !sessionRow(actor.sessionId, now)) {
          throw new ShowbyError("unauthorized", "This device is no longer signed in.");
        }
        if (
          sql.all("SELECT id FROM passkeys WHERE credential_id = ?", passkey.credentialId).length
        ) {
          throw new ShowbyError("conflict", "That passkey is already added.");
        }
        const id = sql.all<{ id: number }>(
          `INSERT INTO passkeys (credential_id, public_key, algorithm, transports, origin, rp_id, label, scopes, project, lane, sign_count, parent, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          passkey.credentialId,
          passkey.publicKey,
          passkey.algorithm,
          JSON.stringify(passkey.transports),
          passkey.origin,
          passkey.rpId,
          cleanLabel(passkey.label),
          JSON.stringify([...new Set(actor.scopes)]),
          actor.project ?? null,
          actor.lane ?? null,
          passkey.signCount,
          parentOf(actor),
          now,
        )[0]!.id;
        return toPasskey(passkeyRow(id)!);
      });
    },

    passkeySignIn(id, signCount, label) {
      return sql.transaction(() => {
        const row = passkeyRow(id);
        if (!row) return null;
        // A counter that does not go up means the key may have been copied.
        if ((row.sign_count !== 0 || signCount !== 0) && signCount <= row.sign_count) return null;
        const now = iso();
        sql.run(
          "UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?",
          signCount,
          now,
          id,
        );
        return createSession({
          scopes: JSON.parse(row.scopes) as Scope[],
          project: row.project,
          lane: row.lane,
          via: "passkey",
          label,
          parent: `passkey:${row.id}`,
        });
      });
    },

    adoptPersonToken(mark) {
      sql.transaction(() => {
        const stored = sql.all<{ value: string }>(
          "SELECT value FROM private WHERE key = ?",
          PERSON_MARK_KEY,
        )[0]?.value;
        if (stored === mark) return;
        if (stored !== undefined) {
          sweepLapsed(iso());
          endChildren("person", iso());
        }
        sql.run(
          "INSERT INTO private (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          PERSON_MARK_KEY,
          mark,
        );
      });
    },
  };

  return {
    handlers,
    methods,
    revokeToken(tokenId, now) {
      sweepLapsed(now);
      endChildren(`token:${tokenId}`, now);
    },
  };
}
