// The empty queue made the person's own (T3): a backdrop picture for each
// scheme, their own words, and the rules that keep the words readable over it.
// The backdrop shows only when nothing waits; a take is always judged against
// the neutral room. Pure, so the page, the command line and the tests share it.
import { z } from "zod";
import { contrastRatio, over, type Rgba } from "./colour.ts";

/** The largest backdrop, in bytes. */
export const BACKDROP_MAX_BYTES = 8 * 1024 * 1024;
/** The types a backdrop may be, always decided by sniffing its bytes. No SVG. */
export const BACKDROP_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;
/** The limits, said the same way wherever a backdrop is refused. */
export const BACKDROP_LIMITS = "A backdrop is a PNG, JPEG, WebP, AVIF or GIF file of at most 8 MB.";

/** Where a cropped or contained picture is held: the centre, an edge or a corner. */
export const BACKDROP_ANCHORS = [
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;
export type BackdropAnchor = (typeof BACKDROP_ANCHORS)[number];
export type BackdropFit = "cover" | "contain";
/** `auto` decides from the picture's size and the area it fills (pixelsDefault). */
export type BackdropPixels = "auto" | "crisp" | "smooth";

export const BackdropScheme = z.enum(["dark", "light"]);
export type BackdropScheme = z.infer<typeof BackdropScheme>;

/** How a backdrop is shown. Choosing a file is enough: every option has a default. */
export const BackdropOptions = z.object({
  fit: z.enum(["cover", "contain"]),
  anchor: z.enum(BACKDROP_ANCHORS),
  pixels: z.enum(["auto", "crisp", "smooth"]),
  /**
   * How strongly the room's stage colour is laid under the words, from 0 to 1.
   * Null lets the page work it out from the picture, so the words read at 4.5:1.
   */
  scrim: z.number().min(0).max(1).nullable(),
});
export type BackdropOptions = z.infer<typeof BackdropOptions>;

export const BACKDROP_DEFAULTS: BackdropOptions = {
  fit: "cover",
  anchor: "center",
  pixels: "auto",
  scrim: null,
};

export const Backdrop = BackdropOptions.extend({
  /** Where to fetch it, with its version in it, so a changed picture is never served stale. */
  url: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
  at: z.string(),
});
export type Backdrop = z.infer<typeof Backdrop>;

/** The words on the empty queue when the person has set none. */
export const EMPTY_HEADLINE = "Nothing waits for you.";
export const EMPTY_LINE = "New asks appear here as agents send them.";
export const EMPTY_HEADLINE_MAX = 80;
export const EMPTY_LINE_MAX = 160;

/** One line of plain text, or null (or empty) for the built-in words. */
const Words = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep it to ${max} characters or fewer.`)
    .regex(/^[^\n\r]*$/, "Use one line, without line breaks.")
    .nullable();

export const EmptyWordsInput = z.object({
  headline: Words(EMPTY_HEADLINE_MAX).optional(),
  line: Words(EMPTY_LINE_MAX).optional(),
});

/** The person's empty queue: a backdrop per scheme, and their words when set. */
export const EmptyPage = z.object({
  dark: Backdrop.optional(),
  /** Without one, the light scheme uses the dark picture. */
  light: Backdrop.optional(),
  headline: z.string().optional(),
  line: z.string().optional(),
});
export type EmptyPage = z.infer<typeof EmptyPage>;

export const SetBackdropInput = BackdropOptions.partial().extend({
  /** "both" sets the dark picture and lets the light scheme use it too. */
  scheme: z.enum(["dark", "light", "both"]).default("both"),
  /** An uploaded picture. Leave it out to change only the options of the current one. */
  blob: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

/** The picture for a scheme: its own, or else the dark one, which serves both. */
export function backdropFor(page: EmptyPage | undefined, scheme: BackdropScheme) {
  if (!page) return undefined;
  return scheme === "light" ? (page.light ?? page.dark) : page.dark;
}

export interface Size {
  width: number;
  height: number;
}

const ANCHOR_SPOT: Record<BackdropAnchor, [number, number]> = {
  center: [0.5, 0.5],
  top: [0.5, 0],
  bottom: [0.5, 1],
  left: [0, 0.5],
  right: [1, 0.5],
  "top-left": [0, 0],
  "top-right": [1, 0],
  "bottom-left": [0, 1],
  "bottom-right": [1, 1],
};

/** The anchor as CSS `object-position` or `background-position`. */
export function anchorPosition(anchor: BackdropAnchor): string {
  const [x, y] = ANCHOR_SPOT[anchor];
  return `${x * 100}% ${y * 100}%`;
}

/** Where a picture lands in an area, as CSS object-fit and object-position place it. */
export function placeImage(
  natural: Size,
  area: Size,
  fit: BackdropFit,
  anchor: BackdropAnchor,
): { x: number; y: number; width: number; height: number } {
  const sx = area.width / natural.width;
  const sy = area.height / natural.height;
  const scale = fit === "cover" ? Math.max(sx, sy) : Math.min(sx, sy);
  const width = natural.width * scale;
  const height = natural.height * scale;
  const [fx, fy] = ANCHOR_SPOT[anchor];
  // "+ 0" turns -0 into 0, which reads better and compares equal.
  return { x: (area.width - width) * fx + 0, y: (area.height - height) * fy + 0, width, height };
}

/** A picture this small, shown at least this many device pixels per pixel, is probably pixel art. */
const PIXEL_ART_SIDE = 800;
const PIXEL_ART_SCALE = 2;

/**
 * Whether a picture is drawn with crisp pixels or smoothly when the person has
 * not said: a small picture blown up to fill a much larger area is probably
 * pixel art, and smoothing would blur it.
 */
export function pixelsDefault(
  natural: Size,
  area: Size,
  fit: BackdropFit,
  devicePixelRatio = 1,
): "crisp" | "smooth" {
  if (natural.width <= 0 || natural.height <= 0) return "smooth";
  const placed = placeImage(natural, area, fit, "center");
  const scale = (placed.width / natural.width) * devicePixelRatio;
  const small = Math.max(natural.width, natural.height) <= PIXEL_ART_SIDE;
  return small && scale >= PIXEL_ART_SCALE ? "crisp" : "smooth";
}

/** WCAG's ratio for body text, which the headline and its line must reach over the picture. */
export const WORDS_CONTRAST = 4.5;

const WHITE: Rgba = [255, 255, 255, 1];
const BLACK: Rgba = [0, 0, 0, 1];

/** The contrast of the words over each pixel with the scrim laid on at `alpha`: the worst of them. */
export function wordsContrast(
  text: Rgba,
  scrim: Rgba,
  pixels: readonly Rgba[],
  alpha: number,
): number {
  let worst = Infinity;
  for (const pixel of pixels) {
    const under = over([scrim[0], scrim[1], scrim[2], alpha], [pixel[0], pixel[1], pixel[2], 1]);
    worst = Math.min(worst, contrastRatio([text[0], text[1], text[2], 1], under));
  }
  return worst === Infinity ? 21 : worst;
}

/**
 * The least scrim, from 0 to 1, under which `text` reaches `target` over every
 * pixel given. Along the way from a pixel to the scrim colour the brightness
 * only moves one way, so the scrims that work are one range ending at 1, and a
 * search finds where it starts. 1 when even a full scrim falls short, as with
 * a theme whose text is too close to its stage colour.
 */
export function scrimNeeded(
  text: Rgba,
  scrim: Rgba,
  pixels: readonly Rgba[],
  target = WORDS_CONTRAST,
): number {
  if (wordsContrast(text, scrim, pixels, 0) >= target) return 0;
  if (wordsContrast(text, scrim, pixels, 1) < target) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (wordsContrast(text, scrim, pixels, mid) >= target) high = mid;
    else low = mid;
  }
  return high;
}

/** A scrim that keeps the words readable over any picture at all: the brightest and darkest pixel. */
export function safeScrim(text: Rgba, scrim: Rgba): number {
  return scrimNeeded(text, scrim, [WHITE, BLACK]);
}

/** A little above what is needed, and never so faint that the scrim disappears. */
const SCRIM_MARGIN = 0.06;
const SCRIM_FLOOR = 0.25;

/** The scrim the page uses: the person's, or one worked out from what the picture needs. */
export function chosenScrim(person: number | null, needed: number): number {
  if (person !== null) return person;
  return Math.min(1, Math.max(SCRIM_FLOOR, needed + SCRIM_MARGIN));
}
