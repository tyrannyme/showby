import { describe, expect, test } from "bun:test";
import {
  clampTransform,
  FIT,
  clampScale,
  fitScale,
  isFit,
  levels,
  onPicture,
  pan,
  percent,
  pinch,
  stepFile,
  stepScale,
  swipeStep,
  toggleScale,
  toTransform,
  toView,
  wheelScale,
  zoomAt,
} from "./zoom.ts";

const room = { width: 1440, height: 800 };
const board = { width: 2400, height: 1500 };

describe("the full-size view", () => {
  test("a picture starts fitted, whole and centred, a small one not blown up, and the scale reads as a percent", () => {
    const t = toTransform(FIT, room, board);
    expect(t.scale).toBeCloseTo(800 / 1500);
    expect(t.y).toBe(0);
    expect(t.x).toBe(Math.round((1440 - 2400 * t.scale) / 2));
    expect(fitScale(room, { width: 200, height: 100 })).toBe(1);
    expect(percent(1)).toBe("100%");
    expect(percent(0.5333)).toBe("53%");
    expect(percent(0.0625)).toBe("6.3%");
  });

  test("100% is one click from fit; the steps, the wheel and the scale stay between fit and the most zoom", () => {
    const fit = fitScale(room, board);
    expect(toggleScale(fit, fit)).toBe(1);
    expect(toggleScale(1, fit)).toBe(fit);
    expect(toggleScale(1, 1)).toBe(2);
    expect(levels(fit)).toEqual([fit, 1, 2, 4, 8, 16]);
    expect(stepScale(fit, 1, fit)).toBe(1);
    expect(stepScale(1, -1, fit)).toBe(fit);
    expect(stepScale(16, 1, fit)).toBe(16);
    const t = zoomAt({ scale: 1, x: 0, y: 0 }, 0.01, { x: 0, y: 0 }, room, board);
    expect(isFit(t.scale, room, board)).toBe(true);
    expect(zoomAt(t, 1000, { x: 0, y: 0 }, room, board).scale).toBe(16);
    expect(wheelScale(1, -100)).toBeGreaterThan(1);
    expect(wheelScale(1, 100)).toBeLessThan(1);
  });

  test("a clip fills the room, a small one blown up, and a click zooms it in from there", () => {
    const clip = { width: 640, height: 360, fill: true };
    const fit = fitScale(room, clip);
    expect(fit).toBeCloseTo(800 / 360);
    const t = toTransform(FIT, room, clip);
    expect(t.scale).toBeCloseTo(fit);
    expect(t.y).toBe(0);
    expect(toggleScale(fit, fit)).toBe(4);
    expect(toggleScale(4, fit)).toBe(fit);
    expect(levels(fit)).toEqual([fit, 4, 8, 16]);
    expect(zoomAt(t, 0.5, { x: 0, y: 0 }, room, clip).scale).toBeCloseTo(fit);
    // Smaller than a sixteenth of the room, its fit wins over the most zoom.
    const speck = { width: 40, height: 20, fill: true };
    expect(clampScale(1, room, speck)).toBe(36);
  });

  test("zooming keeps the pixel under the pointer where it is, at whole pixels at 100%", () => {
    const start = toTransform(FIT, room, board);
    const at = { x: 900, y: 300 };
    const pixel = { x: (at.x - start.x) / start.scale, y: (at.y - start.y) / start.scale };
    const t = zoomAt(start, 1, at, room, board);
    expect(t.scale).toBe(1);
    expect(Math.abs(pixel.x * t.scale + t.x - at.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(pixel.y * t.scale + t.y - at.y)).toBeLessThanOrEqual(0.5);
    const odd = zoomAt(start, 1, { x: 333.3, y: 211.7 }, room, board);
    expect(Number.isInteger(odd.x)).toBe(true);
    expect(Number.isInteger(odd.y)).toBe(true);
  });

  test("panning stops at the picture's edges, and a narrow axis stays centred", () => {
    const t = { scale: 1, x: 0, y: 0 };
    expect(pan(t, 500, 500, room, board)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(pan(t, -5000, -5000, room, board)).toEqual({ scale: 1, x: 1440 - 2400, y: 800 - 1500 });
    const tall = { width: 400, height: 3000 };
    expect(clampTransform({ scale: 1, x: -300, y: 50 }, room, tall)).toEqual({
      scale: 1,
      x: 520,
      y: 0,
    });
  });

  test("two fingers spreading zoom about their midpoint, and moving together pan", () => {
    const start = { scale: 1, x: -400, y: -300 };
    const from: [{ x: number; y: number }, { x: number; y: number }] = [
      { x: 600, y: 400 },
      { x: 800, y: 400 },
    ];
    const spread = pinch(
      start,
      from,
      [
        { x: 500, y: 400 },
        { x: 900, y: 400 },
      ],
      room,
      board,
    );
    expect(spread.scale).toBe(2);
    // The pixel under the midpoint (700, 400) stays there.
    expect((700 - start.x) / start.scale).toBeCloseTo((700 - spread.x) / spread.scale, 0);
    const moved = pinch(
      start,
      from,
      [
        { x: 550, y: 400 },
        { x: 750, y: 400 },
      ],
      room,
      board,
    );
    expect(moved).toEqual({ scale: 1, x: -450, y: -300 });
  });

  test("the view kept between files shows the same spot of a picture of the same size", () => {
    const t = { scale: 1, x: -812, y: -433 };
    const view = toView(t, room, board);
    expect(toTransform(view, room, board)).toEqual(t);
    // A picture twice the size shows the same share of it.
    const big = toTransform(view, room, { width: 4800, height: 3000 });
    expect(big.scale).toBe(1);
    expect((room.width / 2 - big.x) / 4800).toBeCloseTo((room.width / 2 - t.x) / 2400, 2);
    expect(toView(toTransform(FIT, room, board), room, board)).toEqual(FIT);
  });

  test("a sideways swipe moves a file, a short or upright one does not; a click on the picture zooms, one on the surround closes", () => {
    expect(swipeStep(-120, 10)).toBe(1);
    expect(swipeStep(120, 10)).toBe(-1);
    expect(swipeStep(-30, 0)).toBe(0);
    expect(swipeStep(-100, 90)).toBe(0);
    expect(stepFile(3, 1, 4)).toBe(0);
    expect(stepFile(0, -1, 4)).toBe(3);
    const t = toTransform(FIT, room, board);
    expect(onPicture(t, { x: 720, y: 400 }, board)).toBe(true);
    expect(onPicture(t, { x: 5, y: 400 }, board)).toBe(false);
  });
});
