import { describe, expect, test } from "bun:test";
import {
  actionFor,
  choiceKey,
  choiceName,
  keySheet,
  viewActionFor,
  type KeyAction,
  type KeyContext,
  type ViewContext,
} from "./keys.ts";

const queue: KeyContext = { choices: 3, files: 2, inText: false, mode: "queue" };
const typing: KeyContext = { ...queue, inText: true };
const review: KeyContext = { choices: 3, files: 2, inText: false, mode: "review" };

describe("the keyboard map", () => {
  test("R4: letters pick the choices the ask has, and no others", () => {
    expect(actionFor({ key: "a" }, queue)).toEqual({ type: "choice", index: 0 });
    expect(actionFor({ key: "C" }, queue)).toEqual({ type: "choice", index: 2 });
    expect(actionFor({ key: "d" }, queue)).toBeNull();
    expect(choiceKey(1)).toBe("B");
  });

  test("R4: none, not now and the text line each have a key", () => {
    expect(actionFor({ key: "0" }, queue)).toEqual({ type: "none" });
    expect(actionFor({ key: "Backspace" }, queue)).toEqual({ type: "notNow" });
    expect(actionFor({ key: "/" }, queue)).toEqual({ type: "text" });
  });

  test("J4: the menu, with the projects, has a key on every page, but not while typing", () => {
    expect(actionFor({ key: "-" }, queue)).toEqual({ type: "menu" });
    expect(actionFor({ key: "-" }, review)).toEqual({ type: "menu" });
    expect(actionFor({ key: "-" }, typing)).toBeNull();
  });

  test("R4: ? opens the keys sheet, but types while writing", () => {
    expect(actionFor({ key: "?", shiftKey: true }, queue)).toEqual({ type: "keys" });
    expect(actionFor({ key: "?", shiftKey: true }, review)).toEqual({ type: "keys" });
    expect(actionFor({ key: "?", shiftKey: true }, typing)).toBeNull();
  });

  test("R4: transport, file and layout keys", () => {
    expect(actionFor({ key: " " }, queue)).toEqual({ type: "playPause" });
    expect(actionFor({ key: "ArrowLeft" }, queue)).toEqual({ type: "seek", by: -1 });
    expect(actionFor({ key: "ArrowRight", shiftKey: true }, queue)).toEqual({
      type: "seek",
      by: 5,
    });
    expect(actionFor({ key: "." }, queue)).toEqual({ type: "step", frames: 1 });
    expect(actionFor({ key: "2" }, queue)).toEqual({ type: "file", index: 1 });
    expect(actionFor({ key: "3" }, queue)).toBeNull();
    expect(actionFor({ key: "\\" }, queue)).toEqual({ type: "layout" });
    expect(actionFor({ key: "\\" }, { ...queue, files: 1 })).toBeNull();
    expect(actionFor({ key: "]" }, queue)).toEqual({ type: "move", by: 1 });
    expect(actionFor({ key: "Enter" }, queue)).toEqual({ type: "full" });
    expect(actionFor({ key: "=" }, queue)).toBeNull();
    expect(actionFor({ key: ";" }, queue)).toEqual({ type: "loop" });
    expect(actionFor({ key: ">", shiftKey: true }, queue)).toEqual({ type: "rate", by: 1 });
  });

  test("R4: while typing, keys type, except Enter, Escape and Alt with a letter", () => {
    expect(actionFor({ key: "a" }, typing)).toBeNull();
    expect(actionFor({ key: " " }, typing)).toBeNull();
    expect(actionFor({ key: "0" }, typing)).toBeNull();
    expect(actionFor({ key: "2" }, typing)).toBeNull();
    expect(actionFor({ key: "Enter" }, typing)).toEqual({ type: "submitText" });
    expect(actionFor({ key: "Escape" }, typing)).toEqual({ type: "blur" });
    expect(actionFor({ key: "å", code: "KeyA", altKey: true }, typing)).toEqual({
      type: "choice",
      index: 0,
    });
    expect(actionFor({ key: "º", code: "Digit0", altKey: true }, typing)).toEqual({
      type: "none",
    });
  });

  test("browser shortcuts are left alone", () => {
    expect(actionFor({ key: "a", ctrlKey: true }, queue)).toBeNull();
    expect(actionFor({ key: "r", metaKey: true }, review)).toBeNull();
  });

  test("S4: the second look releases, rewords and returns by key", () => {
    expect(actionFor({ key: "r" }, review)).toEqual({ type: "release" });
    expect(actionFor({ key: "e" }, review)).toEqual({ type: "reword" });
    expect(actionFor({ key: "x" }, review)).toEqual({ type: "return" });
    expect(actionFor({ key: "a" }, review)).toBeNull();
    expect(actionFor({ key: "0" }, review)).toBeNull();
  });
});

describe("choice names", () => {
  test("R1: a label that only repeats its letter gives way to the file's name", () => {
    const ask = {
      choices: [{ label: "A", file: 0 }, { label: "Soft", file: 1 }, { label: "C" }],
      files: [{ name: "a.webm" }, { name: "b.webm" }],
    };
    expect(choiceName(ask, 0)).toBe("a.webm");
    expect(choiceName(ask, 1)).toBe("Soft");
    expect(choiceName(ask, 2)).toBe("C");
  });
});

describe("the keys of the full-size view", () => {
  const pictures: ViewContext = { files: 4, clocked: false, text: true };

  test("R1: the key that opens the view closes it, and the zoom keys zoom", () => {
    expect(viewActionFor({ key: "Enter" }, pictures)).toEqual({ type: "close" });
    expect(viewActionFor({ key: "+" }, pictures)).toEqual({ type: "zoom", by: 1 });
    expect(viewActionFor({ key: "=" }, pictures)).toEqual({ type: "zoom", by: 1 });
    expect(viewActionFor({ key: "-" }, pictures)).toEqual({ type: "zoom", by: -1 });
    expect(viewActionFor({ key: "\\" }, pictures)).toEqual({ type: "actual" });
    expect(viewActionFor({ key: "+", ctrlKey: true }, pictures)).toBeNull();
  });

  test("R2: the arrows flip files at full size, unless the take plays and they seek", () => {
    expect(viewActionFor({ key: "ArrowRight" }, pictures)).toEqual({ type: "file", by: 1 });
    expect(viewActionFor({ key: "ArrowLeft" }, pictures)).toEqual({ type: "file", by: -1 });
    expect(viewActionFor({ key: "ArrowRight" }, { ...pictures, clocked: true })).toEqual({
      type: "seek",
      by: 1,
    });
    expect(
      viewActionFor({ key: "ArrowLeft", shiftKey: true }, { ...pictures, clocked: true }),
    ).toEqual({ type: "seek", by: -5 });
    expect(viewActionFor({ key: "ArrowRight" }, { ...pictures, files: 1 })).toBeNull();
  });

  test("R4: answers and file numbers fall through to the page's own map", () => {
    for (const key of ["a", "B", "0", "Backspace", "2", " ", "]"]) {
      expect(viewActionFor({ key }, pictures)).toBeNull();
    }
    expect(viewActionFor({ key: "/" }, pictures)).toEqual({ type: "text" });
    expect(viewActionFor({ key: "/" }, { ...pictures, text: false })).toBeNull();
  });
});

describe("the keys sheet", () => {
  const contexts = [
    { mode: "queue", choices: 3, files: 3 },
    { mode: "queue", choices: 0, files: 1 },
    { mode: "review", choices: 2, files: 2 },
    { mode: "review", choices: 0, files: 1, readOnly: true },
  ] as const;

  test("R4: every key the sheet lists does what it says in the page's own map", () => {
    for (const context of contexts) {
      for (const group of keySheet(context)) {
        for (const row of group.rows) {
          for (const { press, inText, action } of row.presses) {
            const got = row.view
              ? viewActionFor(press, { files: context.files, clocked: false, text: true })
              : actionFor(press, { ...context, inText: !!inText });
            expect(got?.type, `${group.title}: ${row.what} (${press.key})`).toBe(action);
          }
          // What it shows is what is pressed: each key cap names a press.
          expect(row.keys.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("R4: no action the queue answers to is missing from its sheet", () => {
    const listed = new Set(
      keySheet({ mode: "queue", choices: 3, files: 3 })
        .flatMap((group) => group.rows)
        .flatMap((row) => row.presses.map((each) => each.action)),
    );
    const every: KeyAction["type"][] = [
      "choice",
      "none",
      "notNow",
      "text",
      "submitText",
      "blur",
      "playPause",
      "seek",
      "step",
      "file",
      "layout",
      "full",
      "loop",
      "rate",
      "move",
      "menu",
      "keys",
    ];
    for (const type of every) expect(listed.has(type), type).toBe(true);
    // And none the second look alone has.
    for (const type of ["release", "reword", "return"])
      expect(listed.has(type as KeyAction["type"])).toBe(false);
  });

  test("R4: the second look lists release, reword and return; the record answers nothing", () => {
    const held = keySheet({ mode: "review", choices: 2, files: 1 });
    expect(held[0]!.title).toBe("Second look");
    expect(held[0]!.rows.map((row) => row.keys[0])).toEqual(["R", "E", "X", "↵"]);
    const record = keySheet({ mode: "review", choices: 2, files: 1, readOnly: true });
    expect(record.map((group) => group.title)).toEqual(["Play", "Look", "Move"]);
  });

  test("R2: the file keys and the layout key appear only with several files", () => {
    const one = keySheet({ mode: "queue", choices: 2, files: 1 }).flatMap((g) => g.rows);
    expect(one.some((row) => row.what === "show a file")).toBe(false);
    const three = keySheet({ mode: "queue", choices: 3, files: 3 }).flatMap((g) => g.rows);
    expect(three.find((row) => row.what === "show a file")?.keys).toEqual(["1", "2", "3"]);
    expect(three.find((row) => row.what === "switch between tabs and side by side")?.keys).toEqual([
      "\\",
    ]);
  });

  test("R4: the choice keys are as many as the choices, drawn as answers", () => {
    const rows = keySheet({ mode: "queue", choices: 3, files: 3 })[0]!.rows;
    expect(rows[0]).toMatchObject({ keys: ["A", "B", "C"], answer: true, what: "choose" });
  });
});
