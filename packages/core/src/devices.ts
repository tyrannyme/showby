// Signed-in devices: sessions, pairings and passkeys. The core stores and
// checks secrets by their hashes; the server does what needs Web Crypto (a
// passkey's signature) and the request's address (a link, a relying party).
import {
  CODE_ALPHABET,
  normalizeCode,
  PAIRING_MINUTES,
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
    token_id INTEGER,
    passkey_id INTEGER,
    from_person INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX sessions_token ON sessions (token_id)`,
  `CREATE INDEX sessions_passkey ON sessions (passkey_id)`,
  `CREATE TABLE pairings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    label TEXT,
    secret_hash TEXT NOT NULL UNIQUE,
    code_hash TEXT UNIQUE,
    token_id INTEGER,
    passkey_id INTEGER,
    from_person INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE pairing_failures (at TEXT NOT NULL)`,
  `CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    credential_id TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    algorithm INTEGER NOT NULL,
    transports TEXT NOT NULL,
    label TEXT NOT NULL,
    scopes TEXT NOT NULL,
    project TEXT,
    lane TEXT,
    sign_count INTEGER NOT NULL,
    token_id INTEGER,
    from_person INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  )`,
  `CREATE TABLE passkey_challenges (
    challenge_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    caller TEXT,
    expires_at TEXT NOT NULL
  )`,
];

/** Wrong short codes allowed, across all callers, before every code is voided. */
export const CODE_FAILURE_LIMIT = 8;
/** How long a passkey challenge lasts. */
export const CHALLENGE_SECONDS = 300;
/** Sign-in challenges anyone may hold at once; past this the oldest goes. */
export const MAX_SIGNIN_CHALLENGES = 100;
/** Pairings outstanding at once; past this the oldest goes. */
const MAX_PAIRINGS = 50;
/** Registration challenges outstanding at once; one per caller as well. */
const MAX_REGISTER_CHALLENGES = 20;
/** A session's last use is written at most this often. */
const TOUCH_MS = 60_000;
/** Revoked and lapsed sessions are kept this long for the record, then dropped. */
const KEEP_ENDED_DAYS = 90;
const CODE_LENGTH = 8;
const USER_ID_KEY = "passkey.user";
const PERSON_MARK_KEY = "person.mark";

interface SessionRow {
  id: number;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  via: SessionVia;
  token_id: number | null;
  passkey_id: number | null;
  from_person: number;
  created_at: string;
  last_used_at: string;
  revoked_at: string | null;
}

interface PairingRow {
  id: number;
  scopes: string;
  project: string | null;
  lane: string | null;
  label: string | null;
  token_id: number | null;
  passkey_id: number | null;
  from_person: number;
  expires_at: string;
}

interface PasskeyRow {
  id: number;
  credential_id: string;
  public_key: string;
  algorithm: number;
  transports: string;
  label: string;
  scopes: string;
  project: string | null;
  lane: string | null;
  sign_count: number;
  token_id: number | null;
  from_person: number;
  created_at: string;
  last_used_at: string | null;
}

/**
 * Where an actor's authority came from: a token, a passkey, or the person's
 * own token. Ending the source ends everything made from it.
 */
interface Source {
  tokenId: number | null;
  passkeyId: number | null;
  person: boolean;
}

/** What a new session may do, and where its authority came from. */
export interface Grant extends Partial<Source> {
  scopes: readonly Scope[];
  /** The project pattern the grant was limited to, if any. */
  project?: string | null;
  lane?: string | null;
  via: SessionVia;
  label: string;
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
}

/** What the server has verified about a new passkey. */
export interface NewPasskey {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  transports: string[];
  label: string;
  signCount: number;
}

/** Device methods the server calls. None of them is an operation. */
export interface DeviceMethods {
  /** Make a session for a grant the server has checked. */
  createSession(grant: Grant): SignedIn;
  /** The actor for a session secret, or null when unknown, revoked or unused too long. */
  authenticateSession(secret: string): Actor | null;
  /** The session's id and label, for `me`. */
  sessionInfo(id: number): { id: number; label: string } | null;
  /** Sign out: revoke a session. */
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
  /** A fresh passkey challenge, base64url. Registration ties it to the caller. */
  passkeyChallenge(kind: "get" | "create", actor?: Actor): string;
  /** Spend a challenge: true once, if it was issued for this kind and caller and has not run out. */
  takeChallenge(challenge: string, kind: "get" | "create", actor?: Actor): boolean;
  /** The id the person's passkeys are made under, base64url, made once. */
  passkeyUserId(): string;
  /** Every stored credential, for `excludeCredentials`. */
  passkeyCredentials(): { id: string; transports: string[] }[];
  passkeyFor(credentialId: string): StoredPasskey | null;
  /** Store a passkey the server verified. It grants the actor's scopes. */
  addPasskey(actor: Actor, passkey: NewPasskey): Passkey;
  /** Sign in with a verified passkey; null when its counter went backwards or it was removed. */
  passkeySignIn(id: number, signCount: number, label: string): SignedIn | null;
  /**
   * The server's person token, by a hash of it. When it differs from the last
   * one seen, everything made from the old one ends: its sessions, pairings
   * and passkeys. Called once at start.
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

/** One key per caller, so a new pairing replaces the caller's unused one. */
function callerKey(actor: Actor): string {
  if (actor.sessionId !== undefined) return `session:${actor.sessionId}`;
  if (actor.tokenId !== undefined) return `token:${actor.tokenId}`;
  return "person";
}

function cleanLabel(label: string): string {
  // oxlint-disable-next-line no-control-regex
  const plain = label.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ");
  return plain.trim().slice(0, 100) || "A browser";
}

function toSession(row: SessionRow, current?: number): Session {
  const session: Session = {
    id: row.id,
    label: row.label,
    scopes: JSON.parse(row.scopes) as Scope[],
    via: row.via,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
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
  };
  if (row.project !== null) passkey.project = row.project;
  if (row.lane !== null) passkey.lane = row.lane;
  if (row.last_used_at !== null) passkey.lastUsedAt = row.last_used_at;
  return passkey;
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

  /** Where an actor's authority came from, so ending that ends what it made. */
  function sourceOf(actor: Actor, now: string): Source {
    if (actor.sessionId !== undefined) {
      const row = sessionRow(actor.sessionId, now);
      return {
        tokenId: row?.token_id ?? null,
        passkeyId: row?.passkey_id ?? null,
        person: row?.from_person === 1,
      };
    }
    return { tokenId: actor.tokenId ?? null, passkeyId: null, person: actor.tokenId === undefined };
  }

  function createSession(grant: Grant): SignedIn {
    return sql.transaction(() => {
      const now = iso();
      const ended = later(now, -KEEP_ENDED_DAYS * DAY_MS);
      sql.run(
        "DELETE FROM sessions WHERE revoked_at < ? OR last_used_at < ?",
        ended,
        later(liveSince(now), -KEEP_ENDED_DAYS * DAY_MS),
      );
      const secret = SESSION_PREFIX + base64url(random(32));
      const scopes = [...new Set(grant.scopes)];
      const id = sql.all<{ id: number }>(
        `INSERT INTO sessions (label, scopes, project, lane, secret_hash, via, token_id, passkey_id, from_person, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        cleanLabel(grant.label),
        JSON.stringify(scopes),
        grant.project ?? null,
        grant.lane ?? null,
        sha256Hex(secret),
        grant.via,
        grant.tokenId ?? null,
        grant.passkeyId ?? null,
        grant.person ? 1 : 0,
        now,
        now,
      )[0]!.id;
      const actor: Actor = { scopes, sessionId: id };
      if (grant.project) actor.project = grant.project;
      if (grant.lane) actor.lane = grant.lane;
      return { secret, actor };
    });
  }

  function endSessions(where: string, value: number, now: string) {
    sql.run(
      `UPDATE sessions SET revoked_at = ? WHERE ${where} = ? AND revoked_at IS NULL`,
      now,
      value,
    );
    // A session that ends takes its unused pairing with it.
    if (where === "id") sql.run("DELETE FROM pairings WHERE caller = ?", `session:${value}`);
    else sql.run(`DELETE FROM pairings WHERE ${where} = ?`, value);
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

  function removePasskey(id: number, now: string): boolean {
    const removed = passkeyRow(id) !== undefined;
    if (removed) {
      sql.run("DELETE FROM passkeys WHERE id = ?", id);
      endSessions("passkey_id", id, now);
    }
    return removed;
  }

  const handlers: DeviceHandlers = {
    listSessions(actor, _input, now) {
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
      const live = sessionRow(input.id, now) !== undefined;
      if (live) endSessions("id", input.id, now);
      return { revoked: live };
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
          hint: "Name the scopes it should have, such as --scope ask.",
        });
      }
      const caller = callerKey(actor);
      const from = sourceOf(actor, now);
      sql.run("DELETE FROM pairings WHERE caller = ? OR expires_at <= ?", caller, now);
      const outstanding = sql.all<{ id: number }>("SELECT id FROM pairings ORDER BY id");
      for (const row of outstanding.slice(0, Math.max(0, outstanding.length - MAX_PAIRINGS + 1))) {
        sql.run("DELETE FROM pairings WHERE id = ?", row.id);
      }
      const secret = base64url(random(24));
      const { code, hash } = makeCode();
      const expiresAt = later(now, PAIRING_MS);
      sql.run(
        `INSERT INTO pairings (caller, scopes, project, lane, label, secret_hash, code_hash, token_id, passkey_id, from_person, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        caller,
        JSON.stringify(scopes),
        actor.project ?? null,
        actor.lane ?? null,
        input?.label ?? null,
        sha256Hex(secret),
        hash,
        from.tokenId,
        from.passkeyId,
        from.person ? 1 : 0,
        now,
        expiresAt,
      );
      // The server puts its own origin in front of the path.
      return { code: `${code.slice(0, 4)}-${code.slice(4)}`, url: `/pair#${secret}`, expiresAt };
    },

    listPasskeys() {
      const rows = sql.all<PasskeyRow>("SELECT * FROM passkeys ORDER BY id");
      return { passkeys: rows.map(toPasskey) };
    },

    removePasskey(_actor, input, now) {
      return { removed: removePasskey(input.id, now) };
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
        const actor: Actor = { scopes: JSON.parse(row.scopes) as Scope[], sessionId: row.id };
        if (row.project !== null) actor.project = row.project;
        if (row.lane !== null) actor.lane = row.lane;
        return actor;
      });
    },

    sessionInfo(id) {
      const row = sessionRow(id, iso());
      return row ? { id: row.id, label: row.label } : null;
    },

    endSession(id) {
      sql.transaction(() => endSessions("id", id, iso()));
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
        const made = createSession({
          scopes,
          project: row.project,
          lane: row.lane,
          via: "pairing",
          label: name,
          tokenId: row.token_id,
          passkeyId: row.passkey_id,
          person: row.from_person === 1,
        });
        emit("device.paired", now, {
          data: { session: made.actor.sessionId, label: name, scopes },
        });
        return made;
      });
    },

    passkeyChallenge(kind, actor) {
      return sql.transaction(() => {
        const now = iso();
        sql.run("DELETE FROM passkey_challenges WHERE expires_at <= ?", now);
        const caller = kind === "create" && actor ? callerKey(actor) : null;
        if (caller) sql.run("DELETE FROM passkey_challenges WHERE caller = ?", caller);
        // Anyone may ask for a sign-in challenge, so the table is capped and
        // the oldest gives way: it cannot be filled, and a real sign-in only
        // needs its challenge to live for the few seconds it takes.
        const cap = kind === "get" ? MAX_SIGNIN_CHALLENGES : MAX_REGISTER_CHALLENGES;
        const held = sql.all<{ challenge_hash: string }>(
          "SELECT challenge_hash FROM passkey_challenges WHERE kind = ? ORDER BY expires_at, rowid",
          kind,
        );
        for (const row of held.slice(0, Math.max(0, held.length - cap + 1))) {
          sql.run("DELETE FROM passkey_challenges WHERE challenge_hash = ?", row.challenge_hash);
        }
        const challenge = base64url(random(32));
        sql.run(
          "INSERT INTO passkey_challenges (challenge_hash, kind, caller, expires_at) VALUES (?, ?, ?, ?)",
          sha256Hex(challenge),
          kind,
          caller,
          later(now, CHALLENGE_SECONDS * 1000),
        );
        return challenge;
      });
    },

    takeChallenge(challenge, kind, actor) {
      return sql.transaction(() => {
        const hash = sha256Hex(challenge);
        const row = sql.all<{ kind: string; caller: string | null; expires_at: string }>(
          "SELECT kind, caller, expires_at FROM passkey_challenges WHERE challenge_hash = ?",
          hash,
        )[0];
        if (!row) return false;
        sql.run("DELETE FROM passkey_challenges WHERE challenge_hash = ?", hash);
        const caller = kind === "create" && actor ? callerKey(actor) : null;
        return row.kind === kind && row.caller === caller && row.expires_at > iso();
      });
    },

    passkeyUserId() {
      return sql.transaction(() => {
        const stored = sql.all<{ value: string }>(
          "SELECT value FROM private WHERE key = ?",
          USER_ID_KEY,
        )[0];
        if (stored) return stored.value;
        const id = base64url(random(16));
        sql.run("INSERT INTO private (key, value) VALUES (?, ?)", USER_ID_KEY, id);
        return id;
      });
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
          }
        : null;
    },

    addPasskey(actor, passkey) {
      return sql.transaction(() => {
        const now = iso();
        if (
          sql.all("SELECT id FROM passkeys WHERE credential_id = ?", passkey.credentialId).length
        ) {
          throw new ShowbyError("conflict", "That passkey is already added.");
        }
        const from = sourceOf(actor, now);
        const id = sql.all<{ id: number }>(
          `INSERT INTO passkeys (credential_id, public_key, algorithm, transports, label, scopes, project, lane, sign_count, token_id, from_person, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          passkey.credentialId,
          passkey.publicKey,
          passkey.algorithm,
          JSON.stringify(passkey.transports),
          cleanLabel(passkey.label),
          JSON.stringify([...new Set(actor.scopes)]),
          actor.project ?? null,
          actor.lane ?? null,
          passkey.signCount,
          from.tokenId,
          from.person ? 1 : 0,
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
          tokenId: row.token_id,
          passkeyId: row.id,
          person: row.from_person === 1,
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
          const now = iso();
          sql.run(
            "UPDATE sessions SET revoked_at = ? WHERE from_person = 1 AND revoked_at IS NULL",
            now,
          );
          sql.run("DELETE FROM pairings WHERE from_person = 1");
          for (const row of sql.all<{ id: number }>(
            "SELECT id FROM passkeys WHERE from_person = 1",
          )) {
            removePasskey(row.id, now);
          }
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
      endSessions("token_id", tokenId, now);
      for (const row of sql.all<{ id: number }>(
        "SELECT id FROM passkeys WHERE token_id = ?",
        tokenId,
      )) {
        removePasskey(row.id, now);
      }
    },
  };
}
