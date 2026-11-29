// Project icons (J9): a small picture per project, shown wherever it is named.
// An agent may set one and is encouraged to; the person may replace or remove
// it, and an agent never replaces the person's. Every change is a row, so the
// old bytes stay in the record and the history shows each change.
import {
  type Actor,
  type BlobRecord,
  type EventType,
  ICON_MAX_BYTES,
  ICON_TYPES,
  type Output,
  PATHS,
  type ProjectIcon,
  ShowbyError,
} from "@showby/protocol";
import type { Sql } from "./ports.ts";
import { matchesPattern } from "./util.ts";

export type IconType = (typeof ICON_TYPES)[number];

/** The migration that adds the icon history. */
export const ICON_TABLES = [
  `CREATE TABLE project_icons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL,
    blob TEXT,
    mime TEXT,
    size INTEGER,
    set_by TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX project_icons_project ON project_icons (project, id)`,
];

/** The limits, said the same way wherever an icon is refused. */
export const ICON_LIMITS = "An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB.";

/** An SVG's root element, after any XML declaration, comments and a doctype without a subset. */
const SVG_ROOT = /^(?:\s+|<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!doctype\s+svg[^>[]*>)*<svg[\s>/]/i;

/** A project icon's type from its bytes alone, or undefined when it is not one Showby accepts. */
export function iconType(bytes: Uint8Array): IconType | undefined {
  const is = (offset: number, ...values: number[]) =>
    values.every((value, i) => bytes[offset + i] === value);
  if (is(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (is(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  let text: string;
  try {
    // Streaming, so a character cut off at the end of the slice is not an error.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes.subarray(0, 4096),
      {
        stream: true,
      },
    );
  } catch {
    return undefined;
  }
  return SVG_ROOT.test(text.replace(/^﻿/, "")) ? "image/svg+xml" : undefined;
}

interface IconRow {
  id: number;
  project: string;
  /** Null when the person removed the icon. */
  blob: string | null;
  mime: string | null;
  size: number | null;
  set_by: "person" | "agent";
  at: string;
}

type Emit = (type: EventType, at: string, extra?: { project?: string; data?: unknown }) => void;

/** What a project's icon looks like in a summary. */
export interface IconFields {
  icon?: ProjectIcon;
  iconRemovedAt?: string;
}

/** A caller who may read every project's name: the person, a reviewer, a watcher. */
function readsAllProjects(actor: Actor): boolean {
  return actor.scopes.some((scope) => scope !== "ask");
}

/** A token limited to a project pattern sees only matching projects (J7). */
function canSeeProject(actor: Actor, project: string): boolean {
  return actor.project === undefined || matchesPattern(actor.project, project);
}

function toIcon(row: IconRow): ProjectIcon {
  return { url: PATHS.projectIcon(row.project, row.id), setBy: row.set_by, at: row.at };
}

function fieldsOf(row: IconRow | undefined): IconFields {
  if (!row) return {};
  return row.blob === null ? { iconRemovedAt: row.at } : { icon: toIcon(row) };
}

export function createIcons(deps: {
  sql: Sql;
  emit: Emit;
  getBlob: (sha256: string) => BlobRecord | null;
}) {
  const { sql, emit } = deps;

  function current(project: string): IconRow | undefined {
    return sql.all<IconRow>(
      "SELECT * FROM project_icons WHERE project = ? ORDER BY id DESC LIMIT 1",
      project,
    )[0];
  }

  /** The project, if it exists and the caller may see it; otherwise it does not exist. */
  function requireProject(actor: Actor, name: string): string {
    const found = sql.all<{ name: string }>("SELECT name FROM projects WHERE name = ?", name)[0];
    if (!found || !canSeeProject(actor, name)) {
      throw new ShowbyError(
        "not_found",
        `There is no project "${name}". A project exists from its first ask.`,
        {
          hint: "Ask in it first, or run: showby try --project <name>. Then set its icon.",
        },
      );
    }
    return found.name;
  }

  function result(project: string): Output<"setProjectIcon"> {
    const row = current(project);
    return row?.blob ? { project, icon: toIcon(row) } : { project };
  }

  function record(
    project: string,
    icon: { blob: string; mime: string; size: number } | null,
    setBy: "person" | "agent",
    now: string,
    previous: IconRow | undefined,
  ) {
    const inserted = sql.all<{ id: number }>(
      "INSERT INTO project_icons (project, blob, mime, size, set_by, at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      project,
      icon?.blob ?? null,
      icon?.mime ?? null,
      icon?.size ?? null,
      setBy,
      now,
    );
    emit("project.icon", now, {
      project,
      data: {
        icon: icon ? { blob: icon.blob, mime: icon.mime, version: inserted[0]!.id } : null,
        by: setBy,
        was: previous?.blob ?? null,
      },
    });
  }

  const handlers = {
    setProjectIcon(
      actor: Actor,
      input: { project: string; blob: string; by?: "person" | "agent" },
      now: string,
    ) {
      const person = actor.scopes.includes("answer");
      if (input.by === "person" && !person) {
        throw new ShowbyError("forbidden", "Only the person sets an icon as the person's choice.", {
          hint: 'Leave out "by", and the icon is set as an agent\'s choice.',
        });
      }
      const project = requireProject(actor, input.project);
      const blob = deps.getBlob(input.blob);
      if (!blob) {
        throw new ShowbyError("missing_blob", "The icon's bytes were never uploaded.", {
          hint: "Upload the file first (PUT /api/blobs/<sha256>), or run: showby project icon <file>",
        });
      }
      const type = ICON_TYPES.find((each) => each === blob.mime);
      if (!type || blob.size > ICON_MAX_BYTES) {
        const what = !type
          ? "That file is not a picture Showby takes as an icon."
          : `That file is ${Math.ceil(blob.size / 1024)} KB.`;
        throw new ShowbyError("invalid", `${what} ${ICON_LIMITS}`, {
          hint: "Use the project's own icon, logo or favicon if it fits, or draw a simple square SVG.",
        });
      }
      const setBy = input.by ?? (person ? "person" : "agent");
      const was = current(project);
      if (was?.blob && was.set_by === "person" && setBy === "agent") {
        throw new ShowbyError(
          "conflict",
          `The person chose the icon of "${project}", so an agent may not replace it.`,
          { hint: "Leave it as it is. The person can change it on the page." },
        );
      }
      if (was?.blob !== blob.sha256 || was.set_by !== setBy) {
        record(project, { blob: blob.sha256, mime: type, size: blob.size }, setBy, now, was);
      }
      return result(project);
    },

    clearProjectIcon(actor: Actor, input: { project: string }, now: string) {
      const project = requireProject(actor, input.project);
      const was = current(project);
      // Removing records that the person wants none, even when there was none.
      if (!was || was.blob !== null) record(project, null, "person", now, was);
      return result(project);
    },
  };

  return {
    handlers,

    /** The icon fields of every project that has had an icon, by name. */
    fieldsByProject(): Map<string, IconFields> {
      const out = new Map<string, IconFields>();
      for (const row of sql.all<IconRow>(
        "SELECT * FROM project_icons WHERE id IN (SELECT MAX(id) FROM project_icons GROUP BY project)",
      )) {
        out.set(row.project, fieldsOf(row));
      }
      return out;
    },

    /** Whether a project has an icon, for an agent that just asked there. */
    status(project: string): "agent" | "person" | "none" | "removed" {
      const row = current(project);
      if (!row) return "none";
      if (row.blob === null) return "removed";
      return row.set_by;
    },

    /**
     * The bytes behind a project's icon, for anyone who may read the project's
     * name: every scope but "ask" reads every name, and "ask" reads the names
     * of the projects it may ask in. Null otherwise, as if there were none.
     */
    iconFile(
      actor: Actor,
      project: string,
    ): { blob: string; mime: IconType; size: number; version: number } | null {
      const reads =
        readsAllProjects(actor) || (actor.scopes.includes("ask") && canSeeProject(actor, project));
      if (!reads) return null;
      const row = current(project);
      const mime = ICON_TYPES.find((each) => each === row?.mime);
      if (!row?.blob || !mime || row.size === null) return null;
      return { blob: row.blob, mime, size: row.size, version: row.id };
    },
  };
}
