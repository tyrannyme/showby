import { describe, expect, test } from "bun:test";
import {
  anchorPosition,
  backdropFor,
  type Backdrop,
  chosenScrim,
  parseColour,
  pixelsDefault,
  placeImage,
  type Rgba,
  safeScrim,
  scrimNeeded,
  WORDS_CONTRAST,
  wordsContrast,
} from "../src/index.ts";

const rgba = (value: string) => parseColour(value).rgba as Rgba;
const ROOM = { text: rgba("#e8e8e8"), stage: rgba("#0e0e0e") };
const PAPER = { text: rgba("#161616"), stage: rgba("#d6d6d6") };

describe("the scrim under the words", () => {
  test("T3: the least scrim that brings the words to 4.5:1 over every pixel, and no less", () => {
    for (const { text, stage } of [ROOM, PAPER]) {
      for (const pixels of [
        [rgba("#ffffff")],
        [rgba("#000000")],
        [rgba("#7a9cc6"), rgba("#f4d58d"), rgba("#2b2140")],
        [rgba("#808080")],
      ]) {
        const needed = scrimNeeded(text, stage, pixels);
        expect(wordsContrast(text, stage, pixels, needed)).toBeGreaterThanOrEqual(WORDS_CONTRAST);
        if (needed > 0.01) {
          expect(wordsContrast(text, stage, pixels, needed - 0.01)).toBeLessThan(WORDS_CONTRAST);
        }
      }
    }
    // Light words over a dark picture need nothing; over white they need a lot.
    expect(scrimNeeded(ROOM.text, ROOM.stage, [rgba("#101018")])).toBe(0);
    expect(scrimNeeded(ROOM.text, ROOM.stage, [rgba("#ffffff")])).toBeGreaterThan(0.5);
  });

  test("T3: the safe scrim works over any picture at all, in both built-in rooms", () => {
    for (const { text, stage } of [ROOM, PAPER]) {
      const safe = safeScrim(text, stage);
      expect(safe).toBeGreaterThan(0.4);
      expect(safe).toBeLessThan(0.9);
      const every = [];
      for (let v = 0; v <= 255; v += 15) every.push([v, v, v, 1] as Rgba);
      every.push(rgba("#ff0000"), rgba("#00ff00"), rgba("#0000ff"), rgba("#ffff00"));
      expect(wordsContrast(text, stage, every, safe)).toBeGreaterThanOrEqual(WORDS_CONTRAST);
    }
  });

  test("T3: a stage too close to the words is a full scrim, never a false promise", () => {
    expect(scrimNeeded(rgba("#777777"), rgba("#666666"), [rgba("#ffffff")])).toBe(1);
  });

  test("T3: the page uses the person's scrim when set, else a little above what is needed", () => {
    expect(chosenScrim(0.1, 0.6)).toBe(0.1);
    expect(chosenScrim(null, 0.5)).toBeCloseTo(0.56);
    expect(chosenScrim(null, 0)).toBe(0.25);
    expect(chosenScrim(null, 0.99)).toBe(1);
  });
});

describe("placing the picture", () => {
  test("T3: a small picture blown up to fill the area is drawn with crisp pixels; a photograph smoothly", () => {
    const desk = { width: 1040, height: 900 };
    expect(pixelsDefault({ width: 320, height: 180 }, desk, "cover")).toBe("crisp");
    expect(
      pixelsDefault({ width: 320, height: 180 }, { width: 390, height: 844 }, "cover", 3),
    ).toBe("crisp");
    expect(pixelsDefault({ width: 2400, height: 1600 }, desk, "cover", 2)).toBe("smooth");
    expect(pixelsDefault({ width: 1280, height: 720 }, desk, "cover")).toBe("smooth");
    // Barely enlarged, even a small one stays smooth.
    expect(pixelsDefault({ width: 640, height: 480 }, { width: 700, height: 500 }, "contain")).toBe(
      "smooth",
    );
    expect(pixelsDefault({ width: 0, height: 0 }, desk, "cover")).toBe("smooth");
  });

  test("T3: cover crops at the anchor, contain fits whole", () => {
    const natural = { width: 200, height: 100 };
    const area = { width: 100, height: 100 };
    expect(placeImage(natural, area, "cover", "center")).toEqual({
      x: -50,
      y: 0,
      width: 200,
      height: 100,
    });
    expect(placeImage(natural, area, "cover", "left").x).toBe(0);
    expect(placeImage(natural, area, "cover", "bottom-right").x).toBe(-100);
    expect(placeImage(natural, area, "contain", "top")).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });
    expect(anchorPosition("bottom-left")).toBe("0% 100%");
    expect(anchorPosition("center")).toBe("50% 50%");
  });

  test("T3: the light scheme uses its own picture, or else the dark one", () => {
    const dark = { url: "/d" } as Backdrop;
    const light = { url: "/l" } as Backdrop;
    expect(backdropFor({ dark }, "light")).toBe(dark);
    expect(backdropFor({ dark, light }, "light")).toBe(light);
    expect(backdropFor({ light }, "dark")).toBeUndefined();
    expect(backdropFor(undefined, "dark")).toBeUndefined();
  });
});
