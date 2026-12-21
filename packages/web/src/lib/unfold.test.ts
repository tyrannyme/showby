import { describe, expect, test } from "bun:test";
import {
  choiceOf,
  filesAreChoices,
  FULL,
  measure,
  MOST_BACKS,
  moveOpen,
  nextFit,
  openFor,
  ownFile,
  SETTLE_MS,
  settled,
  thumbTap,
} from "./unfold";

const pictures = {
  choices: [{ file: 0 }, { file: 1 }, { file: 2 }],
  files: [{}, {}, {}],
};

describe("which choice is open", () => {
  test("a choice's own picture is its file, unless one file serves every choice", () => {
    expect(ownFile(pictures, 1)).toBe(1);
    expect(ownFile({ choices: [{ file: 0 }, { file: 0 }], files: [{}] }, 1)).toBeUndefined();
    expect(ownFile({ choices: [{}, {}], files: [] }, 0)).toBeUndefined();
  });

  test("it follows the file on the stage, and stays when no choice shows that file", () => {
    expect(openFor(pictures, 2, 0)).toBe(2);
    expect(openFor({ ...pictures, files: [{}, {}, {}, {}] }, 3, 1)).toBe(1);
    expect(openFor({ choices: [{}, {}], files: [] }, 0, 1)).toBe(1);
  });

  test("the arrows move it one at a time and stop at the ends", () => {
    expect(moveOpen(0, 1, 7)).toBe(1);
    expect(moveOpen(0, -1, 7)).toBe(0);
    expect(moveOpen(6, 1, 7)).toBe(6);
  });
});

describe("a phone's thumbnails and file switcher", () => {
  test("the files are the choices when every file is one choice's own picture", () => {
    expect(filesAreChoices(pictures)).toBe(true);
    expect(choiceOf(pictures, 2)).toBe(2);
  });

  test("files that are not the choices keep a switcher: pictures and Yes / No, or a file more", () => {
    expect(filesAreChoices({ choices: [{}, {}], files: [{}, {}, {}] })).toBe(false);
    expect(filesAreChoices({ ...pictures, files: [{}, {}, {}, {}] })).toBe(false);
    expect(filesAreChoices({ choices: [], files: [{}, {}] })).toBe(false);
    expect(choiceOf({ ...pictures, files: [{}, {}, {}, {}] }, 3)).toBeUndefined();
  });

  test("one file needs no switcher, even when a choice names it", () => {
    expect(filesAreChoices({ choices: [{ file: 0 }, {}], files: [{}] })).toBe(false);
  });

  test("a thumbnail's tap shows its file and opens its choice, and never picks", () => {
    const tap = thumbTap(pictures, 1);
    expect(tap).toEqual({ show: 1, open: 1 });
    expect(Object.keys(tap!)).not.toContain("pick");
    expect(thumbTap({ choices: [{}, {}], files: [{}] }, 0)).toBeUndefined();
  });
});

describe("when the column unfolds", () => {
  const box = (scroll: number, client: number, width = 380) => ({ scroll, client, width });

  test("choices that fit stay in full", () => {
    const fit = nextFit({ ...FULL, width: 380 }, box(800, 800), true);
    expect(fit.unfold).toBe(false);
    expect(nextFit(fit, box(800, 800), true)).toBe(fit);
  });

  test("described choices that overflow unfold, and stay unfolded until the room holds them", () => {
    const fit = nextFit({ ...FULL, width: 380 }, box(1300, 900), true);
    expect(fit).toEqual({ ...FULL, unfold: true, needed: 1300, width: 380 });
    expect(nextFit(fit, box(900, 900), true)).toBe(fit);
    expect(nextFit(fit, box(1300, 1300), true).unfold).toBe(false);
  });

  test("choices without descriptions never unfold", () => {
    expect(nextFit(FULL, box(1300, 900), false).unfold).toBe(false);
    expect(
      nextFit({ ...FULL, unfold: true, needed: 1300, width: 380 }, box(900, 900), false).unfold,
    ).toBe(false);
  });

  test("a new width measures again from full", () => {
    const fit = nextFit({ ...FULL, width: 380 }, box(1300, 900), true);
    expect(nextFit(fit, box(900, 900, 420), true)).toEqual({ ...FULL, width: 420, backs: 1 });
  });

  test("a scrollbar that comes and goes with the overflow settles, never flips forever", () => {
    // A column 500 wide whose scrollbar takes 10 of it while the full choices overflow.
    const column = (fit: { unfold: boolean }) => ({
      scrollHeight: fit.unfold ? 700 : 900,
      clientHeight: 800,
      clientWidth: fit.unfold ? 500 : 490,
      offsetWidth: 500,
    });
    let fit = FULL;
    const seen = [fit];
    for (let draw = 0; draw < 10; draw++) {
      const next = nextFit(fit, measure(column(fit)), true);
      if (next === fit) break;
      seen.push((fit = next));
    }
    expect(fit.unfold).toBe(true);
    expect(seen.length).toBeLessThan(4);
  });
});

describe("a fit that would flip forever", () => {
  // The width inside a scrollbar, as before: full overflows and is 10 narrower, folded fits.
  const flipping = (fit: { unfold: boolean }, room: string) => ({
    scroll: fit.unfold ? 700 : 900,
    client: 800,
    width: fit.unfold ? 500 : 490,
    room,
  });
  const settle = (fit: typeof FULL, room: string) => {
    for (let draw = 0; draw < 50; draw++) {
      const next = nextFit(fit, flipping(fit, room), true);
      if (next === fit) return { fit, draws: draw };
      fit = next;
    }
    return { fit, draws: Infinity };
  };

  test("stays unfolded after going back to full twice in one room", () => {
    const { fit, draws } = settle(FULL, "2248 1920x880");
    expect(fit.unfold).toBe(true);
    expect(fit.backs).toBe(MOST_BACKS);
    expect(draws).toBeLessThan(10);
  });

  test("measures afresh from full in a new room", () => {
    const { fit } = settle(FULL, "2248 1920x880");
    const next = nextFit(fit, flipping(fit, "2248 1920x900"), true);
    expect(next).toMatchObject({ unfold: false, backs: 1, room: "2248 1920x900" });
  });
});

describe("a press after a row opens", () => {
  test("answers nothing while the rows below still move, then answers", () => {
    expect(settled(1000, 1000 + SETTLE_MS - 1)).toBe(false);
    expect(settled(1000, 1000 + SETTLE_MS)).toBe(true);
    expect(settled(-Infinity, 0)).toBe(true);
  });
});
