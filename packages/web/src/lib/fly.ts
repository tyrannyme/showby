// The full-size view grows from the picture's own place on the stage and goes
// back to it (docs/architecture.md, "Motion"). The picture in the view is drawn
// at its own size and placed by one transform from its top left corner
// (zoom.ts), so its place on the stage is a transform too.
import type { InputKind } from "./motion.ts";
import type { Size, Transform } from "./zoom.ts";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a picture of `natural` size lands in `box` with `object-fit: contain`. */
export function containedRect(box: Rect, natural: Size): Rect {
  if (natural.width <= 0 || natural.height <= 0 || box.width <= 0 || box.height <= 0) return box;
  const scale = Math.min(box.width / natural.width, box.height / natural.height);
  const width = natural.width * scale;
  const height = natural.height * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

/** The view's transform that puts a picture of `image` size exactly over `rect`, inside `room`. */
export function transformOver(rect: Rect, room: Rect, image: Size): Transform {
  return {
    x: rect.left - room.left,
    y: rect.top - room.top,
    scale: image.width > 0 ? rect.width / image.width : 1,
  };
}

export function transformCss(t: Transform): string {
  return `translate(${t.x}px, ${t.y}px) scale(${t.scale})`;
}

/**
 * A computed transform (`matrix(a, b, c, d, e, f)`) as the view's transform:
 * where a picture is right now, mid-animation, to carry on from. Null for
 * `none` or anything that is not a plain scale and move.
 */
export function readMatrix(css: string): Transform | null {
  const match = /^matrix\(([^)]+)\)$/.exec(css.trim());
  if (!match) return null;
  const [a, b, , d, e, f] = match[1]!.split(",").map(Number);
  if ([a, b, d, e, f].some((n) => n === undefined || !Number.isFinite(n))) return null;
  if (Math.abs(b!) > 1e-6 || Math.abs(a! - d!) > 1e-6) return null;
  return { x: e!, y: f!, scale: a! };
}

/**
 * How the full-size view opens or closes. After a key, at once. With reduced
 * motion, a fade. A picture with its place on the stage known flies to and
 * from it, unless it is zoomed in as it closes (it fades: flying a detail back
 * into a thumbnail tells nothing). Anything else (a clip, a page) shows at once
 * while only the surround fades: a clip is never scaled.
 */
export function viewMotion({
  by,
  reduced,
  picture,
  origin,
  zoomed = false,
}: {
  by: InputKind;
  reduced: boolean;
  picture: boolean;
  origin: boolean;
  zoomed?: boolean;
}): "instant" | "fade" | "fly" | "surround" {
  if (by === "keyboard") return "instant";
  if (reduced) return "fade";
  if (!picture) return "surround";
  if (!origin || zoomed) return "fade";
  return "fly";
}
