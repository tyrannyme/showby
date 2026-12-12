import type { BackdropOptions, BackdropScheme, EmptyPage } from "./backdrop-schema.ts";
import { contrastRatio, over, type Rgba } from "./colour.ts";

export const BACKDROP_MAX_BYTES = 8 * 1024 * 1024;
export const BACKDROP_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;
export const BACKDROP_LIMITS = "A backdrop is a PNG, JPEG, WebP, AVIF or GIF file of at most 8 MB.";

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

export const BACKDROP_DEFAULTS: BackdropOptions = {
  fit: "cover",
  anchor: "center",
  pixels: "auto",
  scrim: null,
};

export const EMPTY_HEADLINE = "Nothing waits for you.";
export const EMPTY_LINE = "New asks appear here as agents send them.";
export const EMPTY_HEADLINE_MAX = 80;
export const EMPTY_LINE_MAX = 160;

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

export function anchorPosition(anchor: BackdropAnchor): string {
  const [x, y] = ANCHOR_SPOT[anchor];
  return `${x * 100}% ${y * 100}%`;
}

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

const PIXEL_ART_SIDE = 800;
const PIXEL_ART_SCALE = 2;

/** A small picture blown up to fill a much larger area is probably pixel art, which smoothing blurs. */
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

export const WORDS_CONTRAST = 4.5;

const WHITE: Rgba = [255, 255, 255, 1];
const BLACK: Rgba = [0, 0, 0, 1];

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

/** Brightness moves one way from a pixel to the scrim colour, so the scrims that work are one
 * range ending at 1 and a search finds its start. 1 when even a full scrim falls short. */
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

export function safeScrim(text: Rgba, scrim: Rgba): number {
  return scrimNeeded(text, scrim, [WHITE, BLACK]);
}

const SCRIM_MARGIN = 0.06;
const SCRIM_FLOOR = 0.25;

export function chosenScrim(person: number | null, needed: number): number {
  if (person !== null) return person;
  return Math.min(1, Math.max(SCRIM_FLOOR, needed + SCRIM_MARGIN));
}
