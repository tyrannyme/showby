import { describe, expect, test } from "bun:test";
import { layoutMode, sidewaysWidth, stageHeight } from "./layout.ts";

describe("layoutMode", () => {
  test("M1: a phone in portrait gets the deck", () => {
    expect(layoutMode({ width: 390, height: 844, coarse: true })).toBe("deck");
    expect(layoutMode({ width: 430, height: 932, coarse: true })).toBe("deck");
  });

  test("M1: a phone on its side gets the deck laid out sideways", () => {
    expect(layoutMode({ width: 844, height: 390, coarse: true })).toBe("deck-landscape");
    expect(layoutMode({ width: 932, height: 430, coarse: true })).toBe("deck-landscape");
  });

  test("a desk keeps the desk", () => {
    expect(layoutMode({ width: 1440, height: 900, coarse: false })).toBe("desk");
    expect(layoutMode({ width: 800, height: 900, coarse: false })).toBe("desk");
  });

  test("a narrow desk window gets the deck", () => {
    expect(layoutMode({ width: 600, height: 900, coarse: false })).toBe("deck");
  });

  test("a tablet keeps the desk in both orientations", () => {
    expect(layoutMode({ width: 820, height: 1180, coarse: true })).toBe("desk");
    expect(layoutMode({ width: 1180, height: 820, coarse: true })).toBe("desk");
  });

  test("a short, narrow window stays upright rather than squeezing two columns", () => {
    expect(layoutMode({ width: 500, height: 300, coarse: false })).toBe("deck");
  });
});

describe("stage sizes", () => {
  test("the stage hugs a 16:9 clip at full width", () => {
    expect(stageHeight(390, 16 / 9, 400)).toBe(219);
  });

  test("a tall take is capped", () => {
    expect(stageHeight(390, 9 / 16, 380)).toBe(380);
  });

  test("an unknown shape counts as 16:9", () => {
    expect(stageHeight(390, Number.NaN, 400)).toBe(219);
  });

  test("sideways, the take fills the height and leaves room for the answers", () => {
    expect(sidewaysWidth(776, 325, 16 / 9, 216)).toBe(560);
    expect(sidewaysWidth(776, 325, 3, 216)).toBe(560);
  });
});
