import { describe, expect, test } from "bun:test";
import {
  deskColumn,
  menuRows,
  paneGrid,
  layoutMode,
  sidewaysWidth,
  stageHeight,
  startPageWidth,
} from "./layout.ts";

describe("layoutMode", () => {
  test("the deck for phones and narrow windows, sideways on a phone on its side; the desk for desks and tablets", () => {
    expect(layoutMode({ width: 390, height: 844, coarse: true })).toBe("deck");
    expect(layoutMode({ width: 430, height: 932, coarse: true })).toBe("deck");
    expect(layoutMode({ width: 844, height: 390, coarse: true })).toBe("deck-landscape");
    expect(layoutMode({ width: 932, height: 430, coarse: true })).toBe("deck-landscape");
    expect(layoutMode({ width: 1440, height: 900, coarse: false })).toBe("desk");
    expect(layoutMode({ width: 800, height: 900, coarse: false })).toBe("desk");
    expect(layoutMode({ width: 600, height: 900, coarse: false })).toBe("deck");
    expect(layoutMode({ width: 820, height: 1180, coarse: true })).toBe("desk");
    expect(layoutMode({ width: 1180, height: 820, coarse: true })).toBe("desk");
    expect(layoutMode({ width: 500, height: 300, coarse: false })).toBe("deck");
  });
});

describe("an HTML file's start width", () => {
  test("390 on a phone, either way up, and 1280 on the desk", () => {
    expect(startPageWidth(layoutMode({ width: 390, height: 844, coarse: true }))).toBe(390);
    expect(startPageWidth(layoutMode({ width: 844, height: 390, coarse: true }))).toBe(390);
    expect(startPageWidth(layoutMode({ width: 1440, height: 900, coarse: false }))).toBe(1280);
  });
});

describe("stage sizes", () => {
  test("the stage hugs a clip at full width, capped, with an unknown shape as 16:9; sideways it fills the height", () => {
    expect(stageHeight(390, 16 / 9, 400)).toBe(219);
    expect(stageHeight(390, 9 / 16, 380)).toBe(380);
    expect(stageHeight(390, Number.NaN, 400)).toBe(219);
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
  test("several files: side by side unless two over one gives each a larger picture, never a row left empty", () => {
    expect(paneGrid({ width: 1000, height: 790 }, clips(2))).toEqual({ cols: 2, rows: 1 });
    expect(paneGrid({ width: 1004, height: 794 }, clips(3))).toEqual({ cols: 2, rows: 2 });
    expect(paneGrid({ width: 1484, height: 974 }, clips(3))).toEqual({ cols: 2, rows: 2 });
    expect(paneGrid({ width: 756, height: 690 }, clips(3))).toEqual({ cols: 2, rows: 2 });
    expect(paneGrid({ width: 2400, height: 700 }, clips(3))).toEqual({ cols: 3, rows: 1 });
    expect(paneGrid({ width: 1004, height: 794 }, [0.6, 0.6, 0.6])).toEqual({ cols: 3, rows: 1 });
    expect(paneGrid({ width: 1004, height: 794 }, [1.5, 1.5, 1.5, 1.5])).toEqual({
      cols: 2,
      rows: 2,
    });
    const grid = paneGrid({ width: 300, height: 2000 }, clips(4));
    expect((grid.rows - 1) * grid.cols).toBeLessThan(4);
    expect(paneGrid({ width: 1004, height: 794 }, [Number.NaN, 0, 16 / 9])).toEqual({
      cols: 2,
      rows: 2,
    });
    expect(paneGrid({ width: 1004, height: 794 }, [1])).toEqual({ cols: 1, rows: 1 });
  });
});

test("the menu keeps visible rows, keyboard entry points and focus while scrolling", () => {
  const rows = menuRows(200, 4000, 800, 40, 7);
  expect(rows).toEqual([0, 6, 7, 8, ...Array.from({ length: 30 }, (_, i) => 95 + i), 199]);
  expect(menuRows(200, 8000, 360, 42, -1)).toContain(190);
  expect(menuRows(2, -80, 500, 40, -1)).toEqual([0, 1]);
  expect(menuRows(0, 0, 400, 40, -1)).toEqual([]);
});

test("the current question stays in the menu even when focus and the viewport are elsewhere", () => {
  const rows = menuRows(100, 0, 600, 40, 70, 54);
  expect(rows).toContain(54);
  expect(rows).toContain(70);
  expect(rows).not.toContain(53);
  expect(rows).toEqual([...new Set(rows)].toSorted((a, b) => a - b));
  expect(menuRows(100, 0, 600, 40, -1, 54)).toContain(54);
});
