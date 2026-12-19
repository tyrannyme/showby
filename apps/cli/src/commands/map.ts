import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  FRAME_COLORS,
  type MapEdit,
  MapEdit as MapEditSchema,
  MapName,
  type MapNote,
  type MapRef,
  type MapView,
  ShowbyError,
} from "@showby/protocol";
import { parse, zodMessage } from "../args.ts";
import { bitrateWarning, readyClips } from "../clips.ts";
import { resolveWhere, stateDir, type Where, WHERE_FLAGS } from "../config.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { count } from "../print.ts";
import { connect } from "../session.ts";
import { checkFiles, checkTakes, uploadFiles } from "./ask.ts";
import { saveExact } from "./asks.ts";

export const MAP_HELP = `A map is a shared canvas in the person's Showby: notes of words (Markdown), pictures and clips,
links between notes, and frames that group notes under a title. It is never an ask: nothing is
answered, no one is woken. Edit one when the person tells you to; they see what you changed.`;

export const MAP_USAGE = `showby map list [--deleted] [--json]
showby map show <map> [--json]
showby map files <map> [<id>...] [--out DIR] [--force]
showby map add <map> "<words>" [--frame F] [--near ID | --below ID] [--link ID]...
showby map add <map> --file <picture or clip> ["<caption>"] [--width W] [and the flags above]
showby map edit <map> <id> "<words>" | edit <map> <frame id> ["<title>"] [--color C]
showby map edit <map> <picture id> ["<caption>"] [--width W] [--file <file>]
showby map move <map> <id> (--near ID | --below ID | --frame F | --out | --at X,Y)
showby map link <map> <from id> <to id>
showby map unlink <map> <id> <id> | unlink <map> <link id>
showby map frame <map> "<title>" [<id>...] [--at X,Y] [--color C]
showby map remove <map> <id>...
showby map restore <map> <id>...
showby map apply <map> <file.json | ->
showby map rename <map> <new name>
showby map delete <map> | undelete <map>`;

export const MAP_DETAILS = `<map> is a name, such as boss-fight, in the project (see showby --help), or <project>/<map>.
The first edit that names a map makes it. Every command takes --project P, --lane L and --json.
<id> is a note's, frame's or link's number as show prints it (7 or #7); notes, frames and links
share one count. F is a frame's id or title. File paths are from the current folder.
Places are map units: x grows right, y grows down; show prints each one's "at x,y, w×h".
show     prints every frame with its notes, then the notes in no frame, then what was removed,
         and the map's address on the page, to give the person. Read the map with show before
         changing it: an edit to something another agent or the person changed since you last
         read it is refused (exit 2), and you read it again.
files    saves the map's pictures and clips (or those whose ids are given) exactly as they are,
         and prints each path, so you can open one the person put there. Without --out they go
         under Showby's folder; a different file of the same name is never replaced without --force.
add      a note of words, or a picture or clip. Without --at, Showby puts it in free space,
         never on another note: right of --near, under --below (or right of the first --link
         in the same frame), or as close to that as there is room; with only --frame, right of
         or below the frame's notes. --near and --below put it in that note's frame. To stack
         several notes, put each --below the one before. Notes keep 24 units apart. Changing
         a note's words changes its height. A frame is the box around its notes: it grows and
         shrinks to fit them.
         --at X,Y puts a note in an exact place; reading order follows the places, top to bottom,
         then left to right.
--link   links the new note to that note (repeatable).
edit     replaces a note's words, a frame's title, or a picture's or clip's caption (one line,
         at most 140 characters; "" takes it away) or with --file its file.
--color  a frame's colour, which tints its notes: ${FRAME_COLORS.join(", ")}. A new frame
         takes the next one by itself.
link     draws an arrow from the first note to the second. Linking two notes already linked
         the other way turns their arrow around.
--width  a picture's or clip's width in map units, 120 to 960; it keeps its shape. Widths near
         a column of notes (196, 416, 636) snap to it. A grown picture moves clear of others.
move     next to another note (--near or --below, joining its frame), into a frame (--frame), out of its
         frame (--out), or to a place (--at X,Y, map units; a note keeps its frame, and a frame
         moves with its notes). After an edit, Showby warns when frames or notes overlap.
frame    makes a frame around the notes given; with none, an empty one right of everything,
         at the top, or at --at. Each note added to it after makes it grow.
remove   nothing is deleted: restore brings it back. Removing a note hides its links.
rename   gives the map a new name, not another map's; its old name still finds it.
delete   puts the whole map out of the way, losing nothing: it leaves the list, and showing or
         editing it is refused until undelete brings it back. list --deleted lists them.
apply    several edits in one go: all are made or none. The file holds a JSON array such as
         [{"op":"frame","ref":"m","title":"Music"},
          {"op":"add","ref":"a","text":"Drums per phase","frame":"m"},
          {"op":"add","text":"Choir in phase 3","frame":"m","link":["a"]},
          {"op":"move","id":8,"frame":"Attacks"}, {"op":"remove","id":12}]
         ops: add (text, or file: a picture's or clip's path, caption, w; frame, near or below,
         link, x, y), edit (id, and text, title, or a picture's caption, w or file), move (id,
         near or below, frame or null, x, y), link (from, to), unlink (id, or from and to),
         frame (title, notes, color), remove (id), restore (id); edit takes a frame's color. "ref" names a new item so later edits
         in the same file can use it wherever an id goes: link, near, frame and a frame's notes.
Words are Markdown: lists, **bold**, \`code\`, links. A note holds at most 4000 characters.`;

const FLAGS = {
  ...WHERE_FLAGS,
  json: { type: "boolean" },
  file: { type: "string" },
  frame: { type: "string" },
  near: { type: "string" },
  below: { type: "string" },
  link: { type: "string", multiple: true },
  at: { type: "string" },
  out: { type: "boolean" },
  deleted: { type: "boolean" },
  width: { type: "string" },
  color: { type: "string" },
} as const;

// files takes --out DIR, where move takes --out alone.
const FILES_FLAGS = { ...FLAGS, out: { type: "string" }, force: { type: "boolean" } } as const;

type Values = Omit<ReturnType<typeof parse<typeof FLAGS>>["values"], "out"> & {
  out?: boolean | string;
  force?: boolean;
};

const usage = (sub: string) =>
  `Run "showby map --help" to see how; such as: ${MAP_USAGE.split("\n").find((l) => l.startsWith(`showby map ${sub}`)) ?? MAP_USAGE.split("\n")[0]}`;

function refOf(value: string, what: string): MapRef {
  const id = /^#?(\d+)$/.exec(value.trim());
  if (id) return Number(id[1]);
  if (what === "a frame" && value.trim()) return value.trim();
  throw new Exit(
    EXIT.error,
    `"${value}" is not ${what}'s id. Ids are numbers, as showby map show prints them, such as 7 or #7.`,
  );
}

function at(value: string): { x: number; y: number } {
  const [x, y, rest] = value.split(",").map((part) => Number(part.trim()));
  if (rest !== undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Exit(
      EXIT.error,
      `--at takes a place as X,Y in map units, such as --at 400,120; got "${value}".`,
    );
  }
  return { x: Math.round(x!), y: Math.round(y!) };
}

function widthOf(value: string | undefined): { w: number } | Record<string, never> {
  if (value === undefined) return {};
  const w = Number(value);
  if (!Number.isFinite(w) || w <= 0) {
    throw new Exit(
      EXIT.error,
      `--width takes a width in map units, such as --width 416; got "${value}".`,
    );
  }
  return { w };
}

/** Where the map is on the person's page, to hand them. */
const address = (server: string, project: string, map: string) =>
  `${server.replace(/\/$/, "")}/maps/${encodeURIComponent(project)}/${encodeURIComponent(map)}`;

/** `<project>/<map>` or a map in the project the checkout gives. */
function whichMap(
  ctx: Context,
  values: Values,
  name: string | undefined,
  sub: string,
): Where & { map: string } {
  if (!name) throw new Exit(EXIT.error, `showby map ${sub} needs a map's name. ${usage(sub)}`);
  const slash = name.indexOf("/");
  const whereNow = resolveWhere(
    ctx,
    slash > 0 ? { ...values, project: name.slice(0, slash) } : values,
  );
  const map = slash > 0 ? name.slice(slash + 1) : name;
  if (!MapName.safeParse(map).success) {
    throw new Exit(
      EXIT.error,
      `"${map}" is not a map name: 1 to 60 characters with no "/" or "*".`,
    );
  }
  return { ...whereNow, map: map.trim() };
}

// The map's rev this lane last read, so an edit to something changed since is refused. It is kept
// by name and by the map's id, so a read survives the map being renamed.
const READS = "map-reads.json";
function reads(ctx: Context): Record<string, number> {
  try {
    return JSON.parse(readFileSync(join(stateDir(ctx), READS), "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}
function remember(ctx: Context, key: string, rev: number) {
  const all = { ...reads(ctx), [key]: rev };
  try {
    mkdirSync(stateDir(ctx), { recursive: true });
    writeFileSync(join(stateDir(ctx), READS), `${JSON.stringify(all, null, 2)}\n`);
  } catch {
    // Without somewhere to keep it, edits are not checked against a read; they still work.
  }
}

const box = (i: { x: number; y: number; w: number; h: number }) =>
  `at ${Math.round(i.x)},${Math.round(i.y)}, ${Math.round(i.w)}×${Math.round(i.h)}`;
const by = (who: string) => (who === "person" ? "you" : who);
const live = (map: MapView) => {
  const notes = new Map(map.notes.filter((n) => !n.removed).map((n) => [n.id, n]));
  const frames = new Map(map.frames.filter((f) => !f.removed).map((f) => [f.id, f]));
  const links = map.links.filter((l) => !l.removed && notes.has(l.from) && notes.has(l.to));
  return { notes, frames, links };
};

/** Where a note is, in words: "right of #7", from the nearest note in the same frame. */
function besideWords(note: MapNote, others: MapNote[]): string | undefined {
  const cx = (n: MapNote) => n.x + n.w / 2;
  const cy = (n: MapNote) => n.y + n.h / 2;
  const near = others
    .filter((o) => o.id !== note.id && o.frame === note.frame)
    .sort(
      (a, b) =>
        Math.hypot(cx(a) - cx(note), cy(a) - cy(note)) -
        Math.hypot(cx(b) - cx(note), cy(b) - cy(note)),
    )[0];
  if (!near) return undefined;
  const dx = cx(note) - cx(near);
  const dy = cy(note) - cy(near);
  const side =
    Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right of" : "left of") : dy > 0 ? "below" : "above";
  const gap = Math.max(Math.abs(dx) - (note.w + near.w) / 2, Math.abs(dy) - (note.h + near.h) / 2);
  return `${gap > 200 ? "far " : ""}${side} #${near.id}`;
}

function noteLines(note: MapNote, map: MapView, all: MapNote[], removed = false): string[] {
  const { links, frames } = live(map);
  // Arrows out of the note, then into it.
  const linked = [
    ...links.filter((l) => l.from === note.id).map((l) => `→ #${l.to}`),
    ...links.filter((l) => l.to === note.id).map((l) => `← #${l.from}`),
  ];
  const head = note.file
    ? [
        `${note.file.kind} ${note.file.name}${note.file.duration ? ` (${Math.round(note.file.duration)} s)` : ""}${note.caption ? `: ${note.caption}` : ""}`,
      ]
    : (note.text ?? "").split("\n");
  const id = `#${note.id}`.padEnd(5);
  const meta = [
    removed ? `removed by ${by(note.changed.by)}` : `by ${by(note.added.by)}`,
    !removed && note.changed.by !== note.added.by ? `changed by ${by(note.changed.by)}` : undefined,
    removed && note.frame !== undefined ? `was in ${frames.get(note.frame)?.title}` : undefined,
    removed ? undefined : besideWords(note, all),
    linked.length > 0 ? `linked ${linked.join(", ")}` : undefined,
    box(note),
  ].filter(Boolean);
  return [
    `  ${id}${head[0]}`,
    ...head.slice(1).map((l) => `       ${l}`),
    `       ${meta.join(" · ")}`,
  ];
}

export function printMap(map: MapView): string[] {
  const { notes, frames, links } = live(map);
  const all = [...notes.values()];
  const reading = (a: MapNote, b: MapNote) => (Math.abs(a.y - b.y) < 40 ? a.x - b.x : a.y - b.y);
  const out = [
    `${map.project}/${map.name}: ${count(notes.size, "note")}, ${count(frames.size, "frame")}, ${count(links.length, "link")}`,
    `"you" is the person. Notes are listed in reading order within each frame.`,
  ];
  const order = [...frames.values()].sort((a, b) =>
    Math.abs(a.y - b.y) < 40 ? a.x - b.x : a.y - b.y,
  );
  for (const frame of order) {
    const inside = all.filter((n) => n.frame === frame.id).sort(reading);
    out.push(
      "",
      `Frame #${frame.id} "${frame.title}"${frame.color ? `, ${frame.color}` : ""}, ${count(inside.length, "note")} · ${box(frame)}`,
    );
    for (const note of inside) out.push(...noteLines(note, map, all));
  }
  const loose = all.filter((n) => n.frame === undefined).sort(reading);
  if (loose.length > 0) {
    out.push("", "In no frame");
    for (const note of loose) out.push(...noteLines(note, map, all));
  }
  const gone = map.notes.filter((n) => n.removed);
  const goneFrames = map.frames.filter((f) => f.removed);
  if (gone.length + goneFrames.length > 0) {
    out.push("", `Removed (bring back with: showby map restore ${map.project}/${map.name} <id>)`);
    for (const f of goneFrames) out.push(`  #${f.id}`.padEnd(7) + `frame "${f.title}"`);
    for (const note of gone) out.push(...noteLines(note, map, all, true));
  }
  if (all.length === 0 && frames.size === 0) out.push("", "Nothing on it yet.");
  if (all.some((n) => n.file)) {
    out.push(
      "",
      `To open its pictures and clips, save them: showby map files ${map.project}/${map.name} [<id>...]`,
    );
  }
  const warnings = crowded(map);
  if (warnings.length > 0) out.push("", ...warnings);
  return out;
}

type Box = { id: number; x: number; y: number; w: number; h: number };
const meet = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Frames or notes that overlap, which a placed note never makes but --at may. */
export function crowded(map: MapView): string[] {
  const { notes, frames } = live(map);
  const out = [
    ["Frames", [...frames.values()]],
    ["Notes", [...notes.values()]],
  ].flatMap(([what, list]) =>
    (list as Box[]).flatMap((a, i) =>
      (list as Box[])
        .slice(i + 1)
        .filter((b) => meet(a, b))
        .map((b) => `${what as string} #${a.id} and #${b.id} overlap.`),
    ),
  );
  if (out.length === 0) return [];
  return [
    ...out,
    `Move one of each pair: showby map move ${map.project}/${map.name} <id> --at X,Y (show prints each one's place and size).`,
  ];
}

function describe(edit: MapEdit, id: number, map: MapView, refs: Map<string, number>): string {
  const ref = (r: MapRef) => `#${typeof r === "number" ? r : (refs.get(r) ?? r.replace(/^#/, ""))}`;
  const note = map.notes.find((n) => n.id === id);
  const frame = map.frames.find((f) => f.id === id);
  const inFrame = (n?: MapNote) =>
    n?.frame === undefined
      ? "in no frame"
      : `in "${map.frames.find((f) => f.id === n.frame)?.title}"`;
  const beside =
    note &&
    besideWords(
      note,
      map.notes.filter((n) => !n.removed),
    );
  const place = [inFrame(note), beside, note && box(note)].filter(Boolean).join(", ");
  switch (edit.op) {
    case "add":
      return `added note #${id} ${place}${edit.link?.length ? `, linked → ${edit.link.map(ref).join(", ")}` : ""}`;
    case "edit":
      if (frame)
        return [
          edit.title !== undefined && `renamed frame #${id} to "${frame.title}"`,
          edit.color !== undefined && `made frame #${id} ${frame.color}`,
        ]
          .filter(Boolean)
          .join("; ");
      return (
        [
          edit.file && `gave #${id} a new file`,
          edit.caption !== undefined &&
            (edit.caption ? `captioned #${id} "${edit.caption}"` : `took #${id}'s caption away`),
          edit.w !== undefined && `made #${id} ${note?.w} wide, now ${place}`,
        ]
          .filter(Boolean)
          .join("; ") || `changed note #${id}`
      );
    case "move":
      return frame ? `moved frame #${id} with its notes` : `moved note #${id}, now ${place}`;
    case "link": {
      const l = map.links.find((each) => each.id === id);
      return `linked #${l?.from} → #${l?.to} (link #${id})`;
    }
    case "unlink":
      return `removed link #${id}`;
    case "frame":
      return `made frame #${id} "${frame?.title}"${frame?.color ? `, ${frame.color}` : ""}, around ${count(map.notes.filter((n) => n.frame === id).length, "note")}`;
    case "remove":
      return `removed #${id}; bring it back with: showby map restore ${map.project}/${map.name} ${id}`;
    case "restore":
      return `brought back #${id}`;
  }
}

async function files(ctx: Context, client: Parameters<typeof uploadFiles>[0], names: string[]) {
  const paths = checkFiles(ctx.cwd, names);
  const probes = await checkTakes(paths);
  for (const [i, path] of paths.entries()) {
    const kind = probes[i]!.mime?.split("/")[0];
    if (kind !== "image" && kind !== "video") {
      throw new Exit(
        EXIT.refused,
        `${basename(path)} is not a picture or a clip, which is all a map shows. Show it in an ask (showby ask), or put its words in a note.`,
      );
    }
    const warning = bitrateWarning(basename(path), Bun.file(path).size, probes[i]!);
    if (warning) line(ctx.stderr, warning);
  }
  const clips = await readyClips(paths, probes, ctx.stderr);
  const up = await uploadFiles(client, clips.paths, [], ctx.stderr, true).finally(clips.done);
  return up.map(({ input }, i) => {
    const { width, height } = probes[i]!;
    return {
      name: input.name,
      blob: input.blob,
      ...(input.poster ? { poster: input.poster } : {}),
      ...(width && height ? { width, height } : {}),
    };
  });
}

function oneOf(values: Values, sub: string, names: (keyof Values)[]) {
  const given = names.filter((n) => values[n] !== undefined);
  if (given.length > 1) {
    throw new Exit(
      EXIT.error,
      `showby map ${sub} takes one of ${names.map((n) => `--${n}`).join(", ")}, not ${given.map((n) => `--${n}`).join(" and ")}.`,
    );
  }
}

export async function mapCommand(argv: string[], ctx: Context): Promise<number> {
  const [sub, ...rest] = argv;
  const { values, positionals } = parse(
    `map ${sub ?? ""}`.trim(),
    rest,
    sub === "files" ? FILES_FLAGS : FLAGS,
  ) as { values: Values; positionals: string[] };
  if (sub === "list") {
    const project = values.project ? resolveWhere(ctx, values).project : undefined;
    const { client } = await connect(ctx);
    const { maps } = await client.listMaps({
      ...(project ? { project } : {}),
      ...(values.deleted ? { deleted: true } : {}),
    });
    if (values.json) return json(ctx.stdout, { maps });
    if (values.deleted) {
      if (maps.length === 0) line(ctx.stdout, `No deleted maps${project ? ` in ${project}` : ""}.`);
      for (const m of maps) {
        line(
          ctx.stdout,
          `${m.project}/${m.name}: ${count(m.notes, "note")}; deleted by ${by(m.deleted!.by)} at ${m.deleted!.at}; bring it back with: showby map undelete ${m.project}/${m.name}`,
        );
      }
      return EXIT.done;
    }
    if (maps.length === 0) {
      const gone = (await client.listMaps({ ...(project ? { project } : {}), deleted: true })).maps
        .length;
      line(
        ctx.stdout,
        gone > 0
          ? `No maps${project ? ` in ${project}` : ""}, but ${count(gone, "deleted one")}; list them with: showby map list --deleted`
          : `No maps${project ? ` in ${project}` : ""} yet. The first edit that names one makes it, such as: showby map add plan "First note"`,
      );
    }
    for (const m of maps) {
      line(
        ctx.stdout,
        `${m.project}/${m.name}: ${count(m.notes, "note")}, ${count(m.frames, "frame")}, ${count(m.links, "link")}; last changed by ${by(m.changedBy)} at ${m.changedAt}`,
      );
    }
    return EXIT.done;
  }
  const commands = [
    "show",
    "files",
    "add",
    "edit",
    "move",
    "link",
    "unlink",
    "frame",
    "remove",
    "restore",
    "apply",
    "rename",
    "delete",
    "undelete",
  ];
  if (!sub || !commands.includes(sub)) {
    throw new Exit(
      EXIT.error,
      `${sub ? `"${sub}" is not a map command` : "showby map needs a command"}. The commands are list, ${commands.join(", ")}. Run "showby map --help".`,
    );
  }
  const [name, ...args] = positionals;
  const where = whichMap(ctx, values, name, sub);
  const place = { project: where.project, map: where.map };
  const { client, server } = await connect(ctx);
  const key = `${server.url} ${where.project}/${where.map} ${where.lane}`;
  const byId = (id: number) => `${server.url} map ${id} ${where.lane}`;
  const url = (map: string) => address(server.url, where.project, map);

  if (sub === "rename") {
    const [to, ...extra] = args;
    if (to === undefined || extra.length > 0 || !MapName.safeParse(to).success) {
      throw new Exit(
        EXIT.error,
        `showby map rename needs one new name: 1 to 60 characters with no "/" or "*". ${usage(sub)}`,
      );
    }
    const map = await client.renameMap({ ...place, lane: where.lane, to: to.trim() });
    if (values.json) return json(ctx.stdout, { ...map, url: url(map.name) });
    line(
      ctx.stdout,
      `Renamed ${where.project}/${where.map} to ${map.project}/${map.name}; the old name still finds it.`,
      `at ${url(map.name)}`,
    );
    return EXIT.done;
  }

  if (sub === "files") {
    const map = await client.getMap(place);
    const named = `${map.project}/${map.name}`;
    const media = args.length
      ? args.map((arg) => {
          const id = refOf(arg, "a picture's");
          const note = map.notes.find((n) => n.id === id);
          if (!note?.file) {
            throw new Exit(
              EXIT.refused,
              `#${id} on ${named} is not a picture or clip. Read the map to see what is there: showby map show ${named}`,
            );
          }
          return note;
        })
      : map.notes.filter((n) => n.file && !n.removed);
    if (media.length === 0) {
      throw new Exit(
        EXIT.refused,
        `${named} has no pictures or clips; its notes' words are all there is (showby map show ${named}).`,
      );
    }
    const dir =
      typeof values.out === "string"
        ? resolve(ctx.cwd, values.out)
        : join(stateDir(ctx), "files", `map-${map.id}`);
    const paths = await saveExact(
      dir,
      media.map((n) => ({ ...n.file!, read: () => client.readMapFile(map.id, n.id) })),
      values.force,
      `the file on ${named}`,
    );
    const saved = media.map((n, i) => ({
      id: n.id,
      path: paths[i]!,
      name: n.file!.name,
      kind: n.file!.kind,
      blob: n.file!.blob,
      ...(n.caption ? { caption: n.caption } : {}),
    }));
    if (values.json) return json(ctx.stdout, { map: named, dir, files: saved });
    line(ctx.stdout, `saved ${count(saved.length, "file")} of map ${named} as they are:`);
    for (const file of saved) line(ctx.stdout, `  #${file.id}: ${file.path}`);
    return EXIT.done;
  }

  if (sub === "delete" || sub === "undelete") {
    const deleting = sub === "delete";
    const input = { ...place, lane: where.lane };
    const map = await (deleting ? client.deleteMap(input) : client.undeleteMap(input));
    if (values.json) return json(ctx.stdout, map);
    const named = `${where.project}/${where.map}`;
    line(
      ctx.stdout,
      deleting
        ? `Deleted ${named}, losing nothing; bring it back with: showby map undelete ${named}`
        : `Brought back ${named} with its ${count(map.notes, "note")}; delete it again with: showby map delete ${named}`,
    );
    return EXIT.done;
  }

  if (sub === "show") {
    const map = await client.getMap(place).catch((error: unknown) => {
      if (error instanceof ShowbyError && error.code === "not_found" && !values.json) {
        throw new Exit(
          EXIT.refused,
          `There is no map ${where.project}/${where.map} yet. Its first edit makes it, such as: showby map add ${where.project}/${where.map} "First note"`,
        );
      }
      throw error;
    });
    remember(ctx, key, map.rev);
    remember(ctx, byId(map.id), map.rev);
    if (values.json) return json(ctx.stdout, { ...map, url: url(map.name) });
    if (map.name !== where.map) line(ctx.stdout, `${where.map} is now called ${map.name}.`);
    line(ctx.stdout, ...printMap(map), "", `On the page: ${url(map.name)}`);
    return EXIT.done;
  }

  const edits: MapEdit[] = [];
  const need = (n: number, what: string) => {
    if (args.length < n)
      throw new Exit(EXIT.error, `showby map ${sub} needs ${what}. ${usage(sub)}`);
  };
  switch (sub) {
    case "add": {
      oneOf(values, sub, ["near", "below", "at"]);
      const [words, ...extra] = args;
      if (extra.length > 0)
        throw new Exit(
          EXIT.error,
          `Put the note's words in one pair of quotes: showby map add ${name} "${args.join(" ")}"`,
        );
      if (words === undefined && values.file === undefined) {
        throw new Exit(
          EXIT.error,
          `showby map add needs the note's words, or --file. ${usage(sub)}`,
        );
      }
      if (values.width !== undefined && values.file === undefined) {
        throw new Exit(EXIT.error, "Only a picture or clip has a width; a note of words is 196.");
      }
      const file =
        values.file === undefined ? undefined : (await files(ctx, client, [values.file]))[0];
      edits.push({
        op: "add",
        // With a file, the words are its caption.
        ...(words === undefined ? {} : file ? { caption: words } : { text: words }),
        ...(file ? { file, ...widthOf(values.width) } : {}),
        ...(values.frame === undefined ? {} : { frame: refOf(values.frame, "a frame") }),
        ...(values.near === undefined ? {} : { near: refOf(values.near, "a note") }),
        ...(values.below === undefined ? {} : { below: refOf(values.below, "a note") }),
        ...(values.link ? { link: values.link.map((l) => refOf(l, "a note")) } : {}),
        ...(values.at === undefined ? {} : at(values.at)),
      });
      break;
    }
    case "edit": {
      need(1, "the id of what to change");
      const id = refOf(args[0]!, "a note");
      if (args.length > 2)
        throw new Exit(
          EXIT.error,
          `Put the new words in one pair of quotes: showby map edit ${name} ${args[0]} "${args.slice(1).join(" ")}"`,
        );
      const text = args[1];
      const media = values.file !== undefined || values.width !== undefined;
      const map = media ? undefined : await client.getMap(place);
      if (map && !(values.color !== undefined && map.frames.some((f) => f.id === id)))
        need(2, "the new words, in quotes");
      const file =
        values.file === undefined ? undefined : (await files(ctx, client, [values.file]))[0];
      if (media || map?.notes.some((n) => n.id === id && n.file)) {
        edits.push({
          op: "edit",
          id,
          ...(text === undefined ? {} : { caption: text }),
          ...(file ? { file } : {}),
          ...widthOf(values.width),
        });
      } else if (map?.frames.some((f) => f.id === id)) {
        edits.push({
          op: "edit",
          id,
          ...(text === undefined ? {} : { title: text }),
          ...(values.color === undefined ? {} : { color: values.color }),
        });
      } else edits.push({ op: "edit", id, text: text! });
      break;
    }
    case "move": {
      need(1, "the id of what to move");
      oneOf(values, sub, ["near", "below", "frame", "out", "at"]);
      const id = refOf(args[0]!, "a note");
      if (
        values.near === undefined &&
        values.below === undefined &&
        values.frame === undefined &&
        !values.out &&
        values.at === undefined
      ) {
        throw new Exit(
          EXIT.error,
          `Say where #${id} goes: --near ID, --below ID, --frame F, --out or --at X,Y. ${usage(sub)}`,
        );
      }
      edits.push({
        op: "move",
        id,
        ...(values.near === undefined ? {} : { near: refOf(values.near, "a note") }),
        ...(values.below === undefined ? {} : { below: refOf(values.below, "a note") }),
        ...(values.frame === undefined ? {} : { frame: refOf(values.frame, "a frame") }),
        ...(values.out ? { frame: null } : {}),
        ...(values.at === undefined ? {} : at(values.at)),
      });
      break;
    }
    case "link":
      need(2, "two notes' ids");
      edits.push({ op: "link", from: refOf(args[0]!, "a note"), to: refOf(args[1]!, "a note") });
      break;
    case "unlink":
      need(1, "a link's id, or two notes' ids");
      edits.push(
        args.length === 1
          ? { op: "unlink", id: refOf(args[0]!, "a link") }
          : { op: "unlink", from: refOf(args[0]!, "a note"), to: refOf(args[1]!, "a note") },
      );
      break;
    case "frame": {
      need(1, "the frame's title, in quotes");
      const [title, ...ids] = args;
      edits.push({
        op: "frame",
        title: title!,
        ...(ids.length > 0 ? { notes: ids.map((i) => refOf(i, "a note")) } : {}),
        ...(values.at === undefined ? {} : at(values.at)),
        ...(values.color === undefined ? {} : { color: values.color }),
      });
      break;
    }
    case "remove":
    case "restore":
      need(1, `the id of what to ${sub}`);
      for (const arg of args) edits.push({ op: sub, id: refOf(arg, "a note") });
      break;
    case "apply": {
      need(1, "a file of edits, or - to read them from stdin");
      const text =
        args[0] === "-"
          ? await new Response(Bun.stdin.stream()).text()
          : await Bun.file(checkFiles(ctx.cwd, [args[0]!])[0]!).text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw new Exit(
          EXIT.error,
          `The edits are not JSON (${(error as Error).message}). Give a JSON array of edits, as "showby map --help" shows.`,
        );
      }
      for (const [i, each] of (Array.isArray(parsed) ? parsed : [parsed]).entries()) {
        // A file named by its path goes up first, as add --file sends it.
        if (
          each &&
          typeof each === "object" &&
          typeof (each as { file?: unknown }).file === "string"
        ) {
          const [up] = await files(ctx, client, [(each as { file: string }).file]);
          (each as { file: unknown }).file = up;
        }
        const checked = MapEditSchema.safeParse(each);
        if (!checked.success) {
          throw new Exit(
            EXIT.error,
            `Edit ${i + 1} does not read: ${zodMessage(checked.error)}. See "showby map --help" for each op's fields.`,
          );
        }
        edits.push(checked.data);
      }
      if (edits.length === 0) throw new Exit(EXIT.error, "The file holds no edits.");
      break;
    }
  }

  const saved = reads(ctx);
  // Read under its old name before a rename, the read is found by the map's id.
  const read =
    saved[key] ??
    (await client
      .getMap(place)
      .then((m) => saved[byId(m.id)])
      .catch(() => undefined));
  const me = `${where.project}/${where.lane}`;
  const result = await client.editMap({
    ...place,
    lane: where.lane,
    edits,
    ...(read === undefined ? {} : { rev: read }),
  });
  // Still checked against the last read, unless nobody else changed anything since it.
  const others = Math.max(
    0,
    ...[...result.map.notes, ...result.map.frames, ...result.map.links]
      .filter((i) => i.changed.by !== me)
      .map((i) => i.changed.rev),
  );
  if (read === undefined || others <= read) {
    remember(ctx, key, result.map.rev);
    remember(ctx, byId(result.map.id), result.map.rev);
  }
  if (values.json) return json(ctx.stdout, { ...result, url: url(result.map.name) });
  const refs = new Map(
    edits.flatMap((e, i) => ("ref" in e && e.ref !== undefined ? [[e.ref, result.ids[i]!]] : [])),
  );
  line(ctx.stdout, ...edits.map((edit, i) => describe(edit, result.ids[i]!, result.map, refs)));
  for (const warning of crowded(result.map)) line(ctx.stderr, warning);
  line(ctx.stdout, `on ${where.project}/${result.map.name}, as ${me}: ${url(result.map.name)}`);
  return EXIT.done;
}
