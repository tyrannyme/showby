// The maths of the full-size view (R1): fit, zoom towards a point, pan clamped
// to the picture, pinch, and a view that survives moving to another file (R2).
// Pure, so it is tested without a browser.

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Where the picture sits in the window: picture pixel p lands at p × scale + (x, y). */
export interface Transform {
  scale: number;
  x: number;
  y: number;
}

/**
 * What is kept between files: the zoom, and the spot at the window's centre as
 * a share of the picture, so two pictures of one size show the same place.
 */
export interface View {
  zoom: "fit" | number;
  cx: number;
  cy: number;
}

export const FIT: View = { zoom: "fit", cx: 0.5, cy: 0.5 };
export const MAX_SCALE = 16;
const STEPS = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16];
const EPSILON = 1e-6;

function usable(size: Size) {
  return size.width > 0 && size.height > 0;
}

/** The scale that shows the whole picture; never above 100%, so a small one is not blown up. */
export function fitScale(room: Size, image: Size): number {
  if (!usable(room) || !usable(image)) return 1;
  return Math.min(1, room.width / image.width, room.height / image.height);
}

export function clampScale(scale: number, room: Size, image: Size): number {
  return Math.min(MAX_SCALE, Math.max(fitScale(room, image), scale));
}

function clampAxis(offset: number, room: number, drawn: number): number {
  if (drawn <= room) return (room - drawn) / 2;
  return Math.min(0, Math.max(room - drawn, offset));
}

/**
 * Keep the picture in the window: centred along an axis where it is smaller,
 * and with no empty band along one where it is larger. Offsets land on whole
 * pixels, so 100% maps one picture pixel to one screen pixel, unsmoothed.
 */
export function clampTransform(t: Transform, room: Size, image: Size): Transform {
  const scale = clampScale(t.scale, room, image);
  return {
    scale,
    x: Math.round(clampAxis(t.x, room.width, image.width * scale)),
    y: Math.round(clampAxis(t.y, room.height, image.height * scale)),
  };
}

export function isFit(scale: number, room: Size, image: Size): boolean {
  return Math.abs(scale - fitScale(room, image)) < EPSILON;
}

export function toTransform(view: View, room: Size, image: Size): Transform {
  const scale = view.zoom === "fit" ? fitScale(room, image) : clampScale(view.zoom, room, image);
  return clampTransform(
    {
      scale,
      x: room.width / 2 - view.cx * image.width * scale,
      y: room.height / 2 - view.cy * image.height * scale,
    },
    room,
    image,
  );
}

export function toView(t: Transform, room: Size, image: Size): View {
  if (isFit(t.scale, room, image) || !usable(image)) return FIT;
  return {
    zoom: t.scale,
    cx: (room.width / 2 - t.x) / (image.width * t.scale),
    cy: (room.height / 2 - t.y) / (image.height * t.scale),
  };
}

/** Change the scale, keeping the picture pixel under `at` where it is. */
export function zoomAt(t: Transform, scale: number, at: Point, room: Size, image: Size): Transform {
  const next = clampScale(scale, room, image);
  const ratio = next / t.scale;
  return clampTransform(
    { scale: next, x: at.x - (at.x - t.x) * ratio, y: at.y - (at.y - t.y) * ratio },
    room,
    image,
  );
}

/** The scales `+` and `-` step through: fit, then the powers of two above it. */
export function levels(fit: number): number[] {
  return [fit, ...STEPS.filter((step) => step > fit + EPSILON)];
}

export function stepScale(scale: number, direction: 1 | -1, fit: number): number {
  const all = levels(fit);
  if (direction > 0) return all.find((level) => level > scale + EPSILON) ?? all.at(-1)!;
  return all.findLast((level) => level < scale - EPSILON) ?? all[0]!;
}

/** A click: from fit to 100% (or 200% when 100% already fits), and from anything else back to fit. */
export function toggleScale(scale: number, fit: number): number {
  if (Math.abs(scale - fit) > EPSILON) return fit;
  return fit < 1 - EPSILON ? 1 : 2;
}

export function pan(t: Transform, dx: number, dy: number, room: Size, image: Size): Transform {
  return clampTransform({ scale: t.scale, x: t.x + dx, y: t.y + dy }, room, image);
}

/** Two fingers: the picture pixel under their midpoint follows it, scaled by their spread. */
export function pinch(
  start: Transform,
  from: [Point, Point],
  to: [Point, Point],
  room: Size,
  image: Size,
): Transform {
  const spread = (pair: [Point, Point]) => Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
  const middle = (pair: [Point, Point]) => ({
    x: (pair[0].x + pair[1].x) / 2,
    y: (pair[0].y + pair[1].y) / 2,
  });
  const before = spread(from);
  if (before < 1) return start;
  const m0 = middle(from);
  const m1 = middle(to);
  const scale = clampScale((start.scale * spread(to)) / before, room, image);
  const px = (m0.x - start.x) / start.scale;
  const py = (m0.y - start.y) / start.scale;
  return clampTransform({ scale, x: m1.x - px * scale, y: m1.y - py * scale }, room, image);
}

/** A wheel turn with Ctrl, or a trackpad pinch, as a new scale. */
export function wheelScale(scale: number, deltaY: number): number {
  return scale * Math.exp(-Math.max(-50, Math.min(50, deltaY)) * 0.01);
}

/** A sideways swipe: 1 for the next file (finger moved left), -1 for the previous, 0 for none. */
export function swipeStep(dx: number, dy: number, threshold = 60): 1 | -1 | 0 {
  if (Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}

/** The file `by` places on, wrapping round. */
export function stepFile(index: number, by: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + by) % count) + count) % count;
}

/** Inside the picture as drawn, for telling a click on it from one on the surround. */
export function onPicture(t: Transform, at: Point, image: Size): boolean {
  return (
    at.x >= t.x &&
    at.y >= t.y &&
    at.x <= t.x + image.width * t.scale &&
    at.y <= t.y + image.height * t.scale
  );
}

export function percent(scale: number): string {
  const value = scale * 100;
  return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}%`;
}

/** Every kind fills the window but a sound, which has nothing more to show, and a plain file. */
export function hasFullView(kind: string): boolean {
  return kind === "picture" || kind === "clip" || kind === "page" || kind.includes("/");
}
