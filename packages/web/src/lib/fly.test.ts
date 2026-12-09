import { describe, expect, test } from "bun:test";
import { containedRect, readMatrix, transformCss, transformOver, viewMotion } from "./fly.ts";
import { fitScale, toTransform, FIT } from "./zoom.ts";

describe("the full-size view grows from the picture's own place", () => {
  test("a picture is contained in the middle of its box, at native size if small; an unknown size leaves the box", () => {
    expect(
      containedRect({ left: 20, top: 40, width: 400, height: 600 }, { width: 1600, height: 900 }),
    ).toEqual({
      left: 20,
      top: 40 + (600 - 225) / 2,
      width: 400,
      height: 225,
    });
    const rect = containedRect(
      { left: 0, top: 0, width: 1000, height: 500 },
      { width: 500, height: 1000 },
    );
    expect(rect.width).toBe(250);
    expect(rect.height).toBe(500);
    expect(rect.left).toBe(375);
    expect(
      containedRect({ left: 0, top: 0, width: 900, height: 600 }, { width: 400, height: 200 }),
    ).toEqual({
      left: 250,
      top: 200,
      width: 400,
      height: 200,
    });
    const box = { left: 1, top: 2, width: 3, height: 4 };
    expect(containedRect(box, { width: 0, height: 0 })).toEqual(box);
  });

  test("the transform puts the picture over its place, measured from the room's corner, and lands on the fitted transform", () => {
    const image = { width: 1600, height: 900 };
    const room = { left: 0, top: 0, width: 1440, height: 860 };
    const stage = containedRect({ left: 20, top: 16, width: 1040, height: 760 }, image);
    const from = transformOver(stage, room, image);
    expect(from.x).toBe(stage.left);
    expect(from.y).toBe(stage.top);
    expect(from.scale).toBeCloseTo(stage.width / 1600);
    // Applied to the picture at its own size, it covers the stage picture exactly.
    expect(from.x + image.width * from.scale).toBeCloseTo(stage.left + stage.width);
    expect(from.y + image.height * from.scale).toBeCloseTo(stage.top + stage.height);
    // A room that does not start at the window's corner is measured from its own corner.
    const square = transformOver(
      { left: 50, top: 70, width: 50, height: 50 },
      { left: 10, top: 20, width: 500, height: 500 },
      { width: 100, height: 100 },
    );
    expect(square).toEqual({ x: 40, y: 50, scale: 0.5 });
    const fit = toTransform(FIT, room, image);
    expect(fit.scale).toBeCloseTo(fitScale(room, image));
    expect(transformCss(fit)).toBe(`translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`);
  });

  test("a computed matrix is read back to carry on from where the picture is", () => {
    expect(readMatrix("matrix(0.5, 0, 0, 0.5, 12, -30.5)")).toEqual({
      x: 12,
      y: -30.5,
      scale: 0.5,
    });
    expect(readMatrix("none")).toBeNull();
    // A rotation or a squash is not one of ours.
    expect(readMatrix("matrix(0.5, 0.2, 0, 0.5, 0, 0)")).toBeNull();
    expect(readMatrix("matrix(0.5, 0, 0, 0.7, 0, 0)")).toBeNull();
  });
});

describe("how the full-size view opens and closes", () => {
  const picture = { picture: true, origin: true, reduced: false };

  test("a key opens it at once; a pointer or finger flies a picture; zoomed, placeless or reduced it fades; a clip or page only fades the bar", () => {
    expect(viewMotion({ ...picture, by: "keyboard" })).toBe("instant");
    expect(viewMotion({ ...picture, by: "keyboard", reduced: true })).toBe("instant");
    expect(viewMotion({ ...picture, by: "pointer" })).toBe("fly");
    expect(viewMotion({ ...picture, by: "touch" })).toBe("fly");
    expect(viewMotion({ ...picture, by: "pointer", zoomed: true })).toBe("fade");
    expect(viewMotion({ ...picture, by: "pointer", origin: false })).toBe("fade");
    expect(viewMotion({ ...picture, picture: false, by: "pointer" })).toBe("bar");
    expect(viewMotion({ ...picture, picture: false, by: "touch", reduced: true })).toBe("bar");
    expect(viewMotion({ ...picture, by: "pointer", reduced: true })).toBe("fade");
  });
});
