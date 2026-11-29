// The empty queue (T3): a backdrop per scheme and the person's own words. Only
// the person sets them, since it is their page. Every change is a row, so a
// replaced picture's bytes stay in the record and the history shows each change.
import {
  BACKDROP_DEFAULTS,
  BACKDROP_LIMITS,
  BACKDROP_MAX_BYTES,
  BACKDROP_TYPES,
  type Backdrop,
  type BackdropOptions,
  type BackdropScheme,
  type BlobRecord,
  type EmptyPage,
  type EventType,
  PATHS,
  ShowbyError,
} from "@showby/protocol";
import type { Sql } from "./ports.ts";

export type BackdropType = (typeof BACKDROP_TYPES)[number];

/** The migration that adds backdrops and the person's words. */
export const BACKDROP_TABLES = [
  `CREATE TABLE backdrops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scheme TEXT NOT NULL,
    blob TEXT,
    mime TEXT,
    size INTEGER,
    fit TEXT,
    anchor TEXT,
    pixels TEXT,
    scrim REAL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX backdrops_scheme ON backdrops (scheme, id)`,
  `CREATE TABLE empty_words (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    headline TEXT,
    line TEXT,
    at TEXT NOT NULL
  )`,
];

/** A backdrop's type from its bytes alone, or undefined when it is not one Showby accepts. */
export function backdropType(bytes: Uint8Array): BackdropType | undefined {
  const is = (offset: number, ...values: number[]) =>
    values.every((value, i) => bytes[offset + i] === value);
  const ascii = (offset: number, text: string) =>
    is(offset, ...Array.from(text, (c) => c.charCodeAt(0)));
  if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (is(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  // An ISO media file whose brands name AVIF: "ftyp", the major brand, then compatible ones.
  if (ascii(4, "ftyp")) {
    const box = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
    const end = Math.min(box, bytes.length);
    for (let at = 8; at + 4 <= end; at += 4) {
      if (at === 12) continue; // the minor version
      if (ascii(at, "avif") || ascii(at, "avis")) return "image/avif";
    }
  }
  return undefined;
}

interface BackdropRow {
  id: number;
  scheme: BackdropScheme;
  /** Null when the person removed it. */
  blob: string | null;
  mime: string | null;
  size: number | null;
  fit: string | null;
  anchor: string | null;
  pixels: string | null;
  scrim: number | null;
  at: string;
}

interface WordsRow {
  id: number;
  headline: string | null;
  line: string | null;
  at: string;
}

type Emit = (type: EventType, at: string, extra?: { data?: unknown }) => void;

const SCHEMES: readonly BackdropScheme[] = ["dark", "light"];

function schemesOf(scheme: "dark" | "light" | "both"): readonly BackdropScheme[] {
  return scheme === "both" ? SCHEMES : [scheme];
}

function optionsOf(row: BackdropRow): BackdropOptions {
  return {
    fit: (row.fit as BackdropOptions["fit"] | null) ?? BACKDROP_DEFAULTS.fit,
    anchor: (row.anchor as BackdropOptions["anchor"] | null) ?? BACKDROP_DEFAULTS.anchor,
    pixels: (row.pixels as BackdropOptions["pixels"] | null) ?? BACKDROP_DEFAULTS.pixels,
    scrim: row.scrim,
  };
}

function toBackdrop(row: BackdropRow): Backdrop {
  return {
    ...optionsOf(row),
    url: PATHS.backdrop(row.scheme, row.id),
    mime: row.mime!,
    size: row.size!,
    at: row.at,
  };
}

/** A new value for one of the words, or the one kept when none was given. */
function pick(given: string | null | undefined, kept: string | null | undefined) {
  return given === undefined ? (kept ?? null) : given || null;
}

export function createBackdrops(deps: {
  sql: Sql;
  emit: Emit;
  getBlob: (sha256: string) => BlobRecord | null;
}) {
  const { sql, emit } = deps;

  function current(scheme: BackdropScheme): BackdropRow | undefined {
    return sql.all<BackdropRow>(
      "SELECT * FROM backdrops WHERE scheme = ? ORDER BY id DESC LIMIT 1",
      scheme,
    )[0];
  }

  function words(): WordsRow | undefined {
    return sql.all<WordsRow>("SELECT * FROM empty_words ORDER BY id DESC LIMIT 1")[0];
  }

  function page(): EmptyPage {
    const out: EmptyPage = {};
    for (const scheme of SCHEMES) {
      const row = current(scheme);
      if (row?.blob) out[scheme] = toBackdrop(row);
    }
    const said = words();
    if (said?.headline) out.headline = said.headline;
    if (said?.line) out.line = said.line;
    return out;
  }

  function record(
    scheme: BackdropScheme,
    picture: { blob: string; mime: string; size: number } | null,
    options: BackdropOptions | null,
    now: string,
    previous: BackdropRow | undefined,
  ) {
    const inserted = sql.all<{ id: number }>(
      `INSERT INTO backdrops (scheme, blob, mime, size, fit, anchor, pixels, scrim, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      scheme,
      picture?.blob ?? null,
      picture?.mime ?? null,
      picture?.size ?? null,
      options?.fit ?? null,
      options?.anchor ?? null,
      options?.pixels ?? null,
      options?.scrim ?? null,
      now,
    );
    emit("empty.changed", now, {
      data: {
        scheme,
        backdrop: picture
          ? { blob: picture.blob, mime: picture.mime, version: inserted[0]!.id, ...options }
          : null,
        was: previous?.blob ?? null,
      },
    });
  }

  /** The uploaded picture, if it is one Showby takes as a backdrop. */
  function uploaded(sha256: string): { blob: string; mime: BackdropType; size: number } {
    const blob = deps.getBlob(sha256);
    if (!blob) {
      throw new ShowbyError("missing_blob", "The picture's bytes were never uploaded.", {
        hint: "Upload the file first (PUT /api/blobs/<sha256>), or run: showby backdrop set <file>",
      });
    }
    const type = BACKDROP_TYPES.find((each) => each === blob.mime);
    if (!type || blob.size > BACKDROP_MAX_BYTES) {
      const what = !type
        ? "That file is not a picture Showby takes as a backdrop."
        : `That file is ${(blob.size / 1024 / 1024).toFixed(1)} MB.`;
      throw new ShowbyError("invalid", `${what} ${BACKDROP_LIMITS}`, {
        hint: "Export it as a PNG, JPEG or WebP, smaller if it is too large, and try again.",
      });
    }
    return { blob: blob.sha256, mime: type, size: blob.size };
  }

  const handlers = {
    emptyPage() {
      return page();
    },

    setBackdrop(
      _actor: unknown,
      input: Partial<BackdropOptions> & { scheme: "dark" | "light" | "both"; blob?: string },
      now: string,
    ) {
      const { scheme, blob, ...changes } = input;
      if (blob !== undefined) {
        const chosen = uploaded(blob);
        // "both" is one picture for both schemes: the dark one, which the light scheme falls back to.
        const target: BackdropScheme = scheme === "light" ? "light" : "dark";
        const was = current(target);
        const options = { ...BACKDROP_DEFAULTS, ...changes };
        record(target, chosen, options, now, was);
        if (scheme === "both") {
          const light = current("light");
          if (light?.blob) record("light", null, null, now, light);
        }
        return page();
      }
      const rows = schemesOf(scheme)
        .map(current)
        .filter((row): row is BackdropRow => !!row?.blob);
      if (rows.length === 0) {
        throw new ShowbyError(
          "not_found",
          `There is no backdrop${scheme === "both" ? "" : ` for the ${scheme} scheme`} to change.`,
          { hint: "Choose a picture first: showby backdrop set <file>" },
        );
      }
      for (const row of rows) {
        const options = { ...optionsOf(row), ...changes };
        const same = JSON.stringify(options) === JSON.stringify(optionsOf(row));
        if (!same) {
          record(
            row.scheme,
            { blob: row.blob!, mime: row.mime!, size: row.size! },
            options,
            now,
            row,
          );
        }
      }
      return page();
    },

    clearBackdrop(_actor: unknown, input: { scheme: "dark" | "light" | "both" }, now: string) {
      for (const scheme of schemesOf(input.scheme)) {
        const was = current(scheme);
        if (was?.blob) record(scheme, null, null, now, was);
      }
      return page();
    },

    setEmptyWords(
      _actor: unknown,
      input: { headline?: string | null; line?: string | null },
      now: string,
    ) {
      const said = words();
      const headline = pick(input.headline, said?.headline);
      const line = pick(input.line, said?.line);
      if (headline !== (said?.headline ?? null) || line !== (said?.line ?? null)) {
        sql.run(
          "INSERT INTO empty_words (headline, line, at) VALUES (?, ?, ?)",
          headline,
          line,
          now,
        );
        emit("empty.changed", now, { data: { words: { headline, line } } });
      }
      return page();
    },
  };

  return {
    handlers,

    /** The bytes behind a scheme's current backdrop, with its version; null when there is none. */
    backdropFile(
      scheme: string,
    ): { blob: string; mime: BackdropType; size: number; version: number } | null {
      const which = SCHEMES.find((each) => each === scheme);
      if (!which) return null;
      const row = current(which);
      const mime = BACKDROP_TYPES.find((each) => each === row?.mime);
      if (!row?.blob || !mime || row.size === null) return null;
      return { blob: row.blob, mime, size: row.size, version: row.id };
    },
  };
}

/** The latest answered asks, the latest answer first. */
export function lastAnsweredIds(sql: Sql, limit: number): number[] {
  return sql
    .all<{ id: number }>(
      `SELECT a.id FROM asks a JOIN verdicts v ON v.id = a.verdict_id
       WHERE a.state = 'answered' ORDER BY v.at DESC, v.id DESC LIMIT ?`,
      limit,
    )
    .map((row) => row.id);
}
