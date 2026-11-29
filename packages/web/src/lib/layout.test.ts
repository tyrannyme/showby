import { describe, expect, test } from "bun:test";
import { deskColumn, paneGrid, layoutMode, sidewaysWidth, stageHeight } from "./layout.ts";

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

describe("the desk's column", () => {
  test("400 px on a wide window, narrowing to 300 px, never less", () => {
    expect(deskColumn(1920)).toBe(400);
    expect(deskColumn(1440)).toBe(400);
    expect(deskColumn(1100)).toBe(308);
    expect(deskColumn(900)).toBe(300);
    expect(deskColumn(768)).toBe(300);
  });
});

const clips = (n: number) => Array.from({ length: n }, () => 16 / 9);

describe("several files on the desk's stage", () => {
  test("R2: two clips sit side by side", () => {
    expect(paneGrid({ width: 1000, height: 790 }, clips(2))).toEqual({ cols: 2, rows: 1 });
  });

  test("R2: three clips go two over one where three across would be small (1440 x 900)", () => {
    expect(paneGrid({ width: 1004, height: 794 }, clips(3))).toEqual({ cols: 2, rows: 2 });
  });

  test("R2: and at 1920 x 1080 and in a narrow desk window", () => {
    expect(paneGrid({ width: 1484, height: 974 }, clips(3))).toEqual({ cols: 2, rows: 2 });
    expect(paneGrid({ width: 756, height: 690 }, clips(3))).toEqual({ cols: 2, rows: 2 });
  });

  test("R2: three clips go across a stage wide enough for each to be a useful size", () => {
    expect(paneGrid({ width: 2400, height: 700 }, clips(3))).toEqual({ cols: 3, rows: 1 });
  });

  test("R2: three tall pictures go across almost anywhere", () => {
    expect(paneGrid({ width: 1004, height: 794 }, [0.6, 0.6, 0.6])).toEqual({ cols: 3, rows: 1 });
  });

  test("R2: four pictures make two rows of two, never a row left empty", () => {
    expect(paneGrid({ width: 1004, height: 794 }, [1.5, 1.5, 1.5, 1.5])).toEqual({
      cols: 2,
      rows: 2,
    });
    const grid = paneGrid({ width: 300, height: 2000 }, clips(4));
    expect((grid.rows - 1) * grid.cols).toBeLessThan(4);
  });

  test("an unknown shape counts as 16:9, and one file is one pane", () => {
    expect(paneGrid({ width: 1004, height: 794 }, [Number.NaN, 0, 16 / 9])).toEqual({
      cols: 2,
      rows: 2,
    });
    expect(paneGrid({ width: 1004, height: 794 }, [1])).toEqual({ cols: 1, rows: 1 });
  });
});
