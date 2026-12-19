// Maps: a shared canvas of notes, links and frames that the person and their agents both edit.
// A map is never an ask: it is not in the queue, has no price, writes no letter and wakes no one.
import { z } from "zod";
import { LaneName, ProjectName, Sha256 } from "./model.ts";

export const MAPS = {
  /** A note's words, in characters. */
  wordsMax: 4000,
  /** A frame's title, in characters. */
  titleMax: 80,
  /** Notes, frames and links a map may hold, removed ones included, since nothing is deleted. */
  itemsMax: 2000,
  /** Maps one project may have. */
  perProject: 100,
  /** Edits in one call; they succeed or fail together. */
  editsMax: 200,
  /** A note's width in map units: words, and a picture or clip. */
  noteWidth: 196,
  mediaWidth: 240,
  /** The least room kept between a placed note and any other. */
  gap: 24,
  /** Room inside a frame around its notes. */
  framePad: 20,
  /** Room in a frame above its notes: the title's row, then the row for a top note's change mark. */
  frameTop: 56,
  /** A picture's or clip's caption, in characters. */
  captionMax: 140,
  /** The narrowest and widest a picture or clip may be made. */
  mediaMin: 120,
  mediaMax: 960,
} as const;

/** Widths a picture or clip snaps to, so it lines up with columns of notes: one, two or three notes wide. */
const SNAPS = [MAPS.noteWidth, MAPS.mediaWidth, 416, 504, 636, 768];

/** A picture's or clip's width as asked, kept within the limits and snapped to a column's width when near one. */
export function mediaWidth(w: number): number {
  const kept = Math.round(Math.min(MAPS.mediaMax, Math.max(MAPS.mediaMin, w)));
  const snap = SNAPS.find((s) => Math.abs(s - kept) <= 12);
  return snap ?? kept;
}

/**
 * The colours a frame may have, in the order new frames take them. Each is a calm hue the page
 * tints the frame's notes with; none differs from another only by red against green.
 */
export const FRAME_COLORS = ["blue", "teal", "rose", "ochre", "violet", "slate", "sienna"] as const;
export const FrameColor = z.enum(FRAME_COLORS);
export type FrameColor = z.infer<typeof FrameColor>;

/** 1 to 60 characters with no "/" and no "*", printed `<project>/<map>`. */
export const MapName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^/*]+$/, 'A map name has no "/" and no "*".');

/** Who added or changed something: "person", or the agent's `<project>/<lane>`. */
export const MapBy = z.string();

export const MapFile = z.object({
  name: z.string(),
  blob: Sha256,
  mime: z.string(),
  kind: z.enum(["picture", "clip"]),
  size: z.number().int().nonnegative(),
  duration: z.number().nonnegative().optional(),
  poster: Sha256.optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});
export type MapFile = z.infer<typeof MapFile>;

const Stamp = z.object({ by: MapBy, at: z.string(), rev: z.number().int() });

const ItemBase = z.object({
  id: z.number().int(),
  added: Stamp,
  changed: Stamp,
  removed: z.literal(true).optional(),
});

export const MapNote = ItemBase.extend({
  kind: z.literal("note"),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  /** Markdown, for a note of words. */
  text: z.string().optional(),
  file: MapFile.optional(),
  /** A picture's or clip's line of words, shown under it. */
  caption: z.string().optional(),
  frame: z.number().int().optional(),
});
export type MapNote = z.infer<typeof MapNote>;

/** A frame's box follows its notes; an empty one keeps its own place. */
export const MapFrame = ItemBase.extend({
  kind: z.literal("frame"),
  title: z.string(),
  /** Given when the frame is made, the next in `FRAME_COLORS`; a frame from before colours has one by its place among the map's frames. */
  color: FrameColor,
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type MapFrame = z.infer<typeof MapFrame>;

/** An arrow from one note to another. */
export const MapLink = ItemBase.extend({
  kind: z.literal("link"),
  from: z.number().int(),
  to: z.number().int(),
});
export type MapLink = z.infer<typeof MapLink>;

export type MapItem = MapNote | MapFrame | MapLink;

/** A change an agent made since the person last looked. Links are not listed: a new one is drawn bright. */
export const MapChange = z.object({
  item: z.number().int(),
  what: z.enum(["new", "moved", "edited", "removed"]),
  /** The agent that changed it last. */
  by: MapBy,
  at: z.string(),
  /** Looking at this change moves the person's marker here. */
  rev: z.number().int(),
  /** A moved note's place, and frame, when the person last looked. */
  from: z.object({ x: z.number(), y: z.number(), frame: z.number().int().optional() }).optional(),
});
export type MapChange = z.infer<typeof MapChange>;

export const MapView = z.object({
  /** The map's number, for its files' addresses. */
  id: z.number().int(),
  project: z.string(),
  name: z.string(),
  /** Changes only grow this; an edit sends the one it read, to be refused if something it touches changed since. */
  rev: z.number().int(),
  /** The person's marker: changes after it are not yet seen. */
  seen: z.number().int(),
  /** When the person last marked changes seen. */
  seenAt: z.string().optional(),
  notes: z.array(MapNote),
  frames: z.array(MapFrame),
  links: z.array(MapLink),
  changes: z.array(MapChange),
});
export type MapView = z.infer<typeof MapView>;

export const MapSummary = z.object({
  id: z.number().int(),
  project: z.string(),
  name: z.string(),
  notes: z.number().int(),
  frames: z.number().int(),
  links: z.number().int(),
  rev: z.number().int(),
  /** Changes by agents the person has not seen. */
  unseen: z.number().int(),
  changedAt: z.string(),
  changedBy: MapBy,
  /** Who deleted the map and when; only `listMaps` with `deleted` lists such a map. */
  deleted: z.object({ by: MapBy, at: z.string() }).optional(),
});
export type MapSummary = z.infer<typeof MapSummary>;

/** A note, frame or link: its id, or a name an earlier edit of the same call gave with `ref`. A frame may also go by its title. */
export const MapRef = z.union([z.number().int().positive(), z.string().trim().min(1).max(80)]);
export type MapRef = z.infer<typeof MapRef>;

const Ref = z.string().trim().min(1).max(40).optional();
const Coord = z.number().finite().min(-1e6).max(1e6);
const Words = z.string().trim().min(1).max(MAPS.wordsMax);
const Title = z.string().trim().min(1).max(MAPS.titleMax);
/** Empty takes the caption away. */
const Caption = z.string().trim().max(MAPS.captionMax);
/** A picture's or clip's width in map units; its height follows its shape. */
const Width = z.number().finite().positive().max(1e5);
/** One of `FRAME_COLORS`; the core refuses any other name, saying which there are. */
const Color = z.string().trim().toLowerCase().max(40);

export const MapFileInput = z.object({
  name: z.string().trim().min(1).max(200),
  blob: Sha256,
  poster: Sha256.optional(),
  /** The picture's or clip's pixels, so its note has its shape. */
  width: z.number().int().positive().max(100000).optional(),
  height: z.number().int().positive().max(100000).optional(),
});
export type MapFileInput = z.infer<typeof MapFileInput>;

/**
 * One change to a map. Without `x` and `y`, the core places a note right of `near`, under
 * `below`, beside what it links to, or in `frame`, in free space and never on another note.
 */
export const MapEdit = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    ref: Ref,
    text: Words.optional(),
    file: MapFileInput.optional(),
    caption: Caption.optional(),
    w: Width.optional(),
    frame: MapRef.optional(),
    near: MapRef.optional(),
    below: MapRef.optional(),
    link: z.array(MapRef).max(20).optional(),
    x: Coord.optional(),
    y: Coord.optional(),
  }),
  /** A note's words, a frame's title or colour, or a note's picture or clip, its file's name (title), caption or width. */
  z.object({
    op: z.literal("edit"),
    id: MapRef,
    text: Words.optional(),
    title: Title.optional(),
    color: Color.optional(),
    file: MapFileInput.optional(),
    caption: Caption.optional(),
    w: Width.optional(),
  }),
  /** A note to a place, beside another, or into a frame (`frame: null` takes it out); a frame with its notes. */
  z.object({
    op: z.literal("move"),
    id: MapRef,
    x: Coord.optional(),
    y: Coord.optional(),
    near: MapRef.optional(),
    below: MapRef.optional(),
    frame: MapRef.nullable().optional(),
  }),
  /** An arrow from `from` to `to`; linking two notes already linked the other way turns that link around. */
  z.object({ op: z.literal("link"), ref: Ref, from: MapRef, to: MapRef }),
  /** A link by its id, or the link between two notes. */
  z.object({
    op: z.literal("unlink"),
    id: MapRef.optional(),
    from: MapRef.optional(),
    to: MapRef.optional(),
  }),
  /** A frame around notes, which leave any frame they were in; with none, an empty frame in free space. */
  z.object({
    op: z.literal("frame"),
    ref: Ref,
    title: Title,
    /** Without one, the next colour in `FRAME_COLORS`. */
    color: Color.optional(),
    notes: z.array(MapRef).max(MAPS.itemsMax).optional(),
    x: Coord.optional(),
    y: Coord.optional(),
  }),
  z.object({ op: z.literal("remove"), id: MapRef }),
  z.object({ op: z.literal("restore"), id: MapRef }),
]);
export type MapEdit = z.infer<typeof MapEdit>;

export const MapPlace = z.object({ project: ProjectName, map: MapName });

/** Deleting a map, or bringing it back, by the agent whose lane it names, or else the person. */
export const DeleteMapInput = MapPlace.extend({ lane: LaneName.optional() });

/** A new name for a map, not another map's in the project, deleted ones included. */
export const RenameMapInput = DeleteMapInput.extend({ to: MapName });

export const EditMapInput = MapPlace.extend({
  /** The map's `rev` when the editor read it. Without it, nothing is checked. */
  rev: z.number().int().nonnegative().optional(),
  /** The agent's lane within the project: the edit is that agent's. Without it, the person's. */
  lane: LaneName.optional(),
  edits: z.array(MapEdit).min(1).max(MAPS.editsMax),
});
export type EditMapInput = z.input<typeof EditMapInput>;

export const EditMapResult = z.object({
  map: MapView,
  /** The item each edit made or touched, in order. */
  ids: z.array(z.number().int()),
});
