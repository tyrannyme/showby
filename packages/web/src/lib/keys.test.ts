import { describe, expect, test } from "bun:test";
import {
  actionFor,
  isDictate,
  choiceKey,
  choiceName,
  KEYS,
  keySheet,
  mapActionFor,
  mapSheet,
  NUDGE,
  ownsKey,
  type MapAction,
  viewActionFor,
  type KeyAction,
  type KeyContext,
  type ViewContext,
} from "./keys.ts";

const queue: KeyContext = { choices: 3, files: 2, inText: false, mode: "queue" };
const typing: KeyContext = { ...queue, inText: true };
const review: KeyContext = { choices: 3, files: 2, inText: false, mode: "review" };

describe("the keyboard map", () => {
  test("the queue's keys: letters for the choices it has, none, not now, the line, the menu and the sheet", () => {
    expect(actionFor({ key: "a" }, queue)).toEqual({ type: "choice", index: 0 });
    expect(actionFor({ key: "C" }, queue)).toEqual({ type: "choice", index: 2 });
    expect(actionFor({ key: "d" }, queue)).toBeNull();
    expect(choiceKey(1)).toBe("B");
    expect(actionFor({ key: "0" }, queue)).toEqual({ type: "none" });
    expect(actionFor({ key: "Backspace" }, queue)).toEqual({ type: "notNow" });
    expect(actionFor({ key: "/" }, queue)).toEqual({ type: "text" });
    expect(actionFor({ key: "-" }, queue)).toEqual({ type: "menu" });
    expect(actionFor({ key: "-" }, review)).toEqual({ type: "menu" });
    expect(actionFor({ key: "-" }, typing)).toBeNull();
    expect(actionFor({ key: "?", shiftKey: true }, queue)).toEqual({ type: "keys" });
    expect(actionFor({ key: "?", shiftKey: true }, review)).toEqual({ type: "keys" });
    expect(actionFor({ key: "?", shiftKey: true }, typing)).toBeNull();
    expect(actionFor({ key: "@", shiftKey: true }, queue)).toEqual({ type: "share" });
    expect(actionFor({ key: "@", shiftKey: true }, review)).toEqual({ type: "share" });
    expect(actionFor({ key: "@", shiftKey: true }, typing)).toBeNull();
  });

  test("transport, file and layout keys", () => {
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
    expect(actionFor({ key: "Enter", shiftKey: true }, queue)).toEqual({ type: "fullScreen" });
    expect(actionFor({ key: "Enter", shiftKey: true }, typing)).toBeNull();
    expect(actionFor({ key: "=" }, queue)).toBeNull();
    expect(actionFor({ key: ";" }, queue)).toEqual({ type: "loop" });
    // Download never answers, needs a file, and is only a letter of the line while typing.
    expect(actionFor({ key: "'" }, queue)).toEqual({ type: "download" });
    expect(actionFor({ key: "'" }, review)).toEqual({ type: "download" });
    expect(actionFor({ key: "'" }, { ...queue, files: 0 })).toBeNull();
    expect(actionFor({ key: "'" }, typing)).toBeNull();
    expect(actionFor({ key: ">", shiftKey: true }, queue)).toEqual({ type: "rate", by: 1 });
  });

  test("while typing, keys type, except Enter, Escape and Alt with a letter; browser shortcuts are left alone", () => {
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
    expect(actionFor({ key: "a", ctrlKey: true }, queue)).toBeNull();
    expect(actionFor({ key: "r", metaKey: true }, review)).toBeNull();
  });

  test("the second look releases, rewords and returns by key", () => {
    expect(actionFor({ key: "r" }, review)).toEqual({ type: "release" });
    expect(actionFor({ key: "e" }, review)).toEqual({ type: "reword" });
    expect(actionFor({ key: "x" }, review)).toEqual({ type: "return" });
    expect(actionFor({ key: "a" }, review)).toBeNull();
    expect(actionFor({ key: "0" }, review)).toBeNull();
  });
});

describe("choice names", () => {
  test("a label that only repeats its letter gives way to the file's name", () => {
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

  test("the full-size view takes its own keys and lets answers and file numbers fall through", () => {
    expect(viewActionFor({ key: "Enter" }, pictures)).toEqual({ type: "close" });
    expect(viewActionFor({ key: "Enter", shiftKey: true }, pictures)).toEqual({
      type: "fullScreen",
    });
    expect(viewActionFor({ key: "+" }, pictures)).toEqual({ type: "zoom", by: 1 });
    expect(viewActionFor({ key: "=" }, pictures)).toEqual({ type: "zoom", by: 1 });
    expect(viewActionFor({ key: "-" }, pictures)).toEqual({ type: "zoom", by: -1 });
    expect(viewActionFor({ key: "\\" }, pictures)).toEqual({ type: "actual" });
    expect(viewActionFor({ key: "+", ctrlKey: true }, pictures)).toBeNull();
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
    for (const key of ["a", "B", "0", "Backspace", "2", " ", "]"]) {
      expect(viewActionFor({ key }, pictures)).toBeNull();
    }
    expect(viewActionFor({ key: "/" }, pictures)).toEqual({ type: "text" });
    expect(viewActionFor({ key: "/" }, { ...pictures, text: false })).toBeNull();
  });
});

describe("dictation", () => {
  test("Ctrl+Shift+D dictates, in the line or not and on any layout; with Alt or Meta it does not", () => {
    const dictate = { key: "D", ctrlKey: true, shiftKey: true, code: "KeyD" };
    expect(isDictate(dictate)).toBe(true);
    expect(isDictate({ key: "Δ", ctrlKey: true, shiftKey: true, code: "KeyD" })).toBe(true);
    expect(isDictate({ ...dictate, altKey: true })).toBe(false);
    expect(isDictate({ ...dictate, metaKey: true })).toBe(false);
    expect(isDictate({ key: "d", ctrlKey: true, code: "KeyD" })).toBe(false);
    for (const inText of [false, true]) {
      const context = { choices: 2, files: 1, inText, mode: "queue" as const };
      expect(actionFor(dictate, context)?.type).toBe("dictate");
    }
  });
});

describe("the keys sheet", () => {
  const contexts = [
    { mode: "queue", choices: 3, files: 3 },
    { mode: "queue", choices: 0, files: 1 },
    { mode: "review", choices: 2, files: 2 },
    { mode: "review", choices: 0, files: 1, readOnly: true },
    { mode: "queue", choices: 2, files: 1, share: true },
    { mode: "queue", choices: 2, files: 1, views: true },
    { mode: "queue", choices: 2, files: 1, fullScreen: true },
    { mode: "queue", choices: 3, files: 1, several: true },
    { mode: "review", choices: 2, files: 1, readOnly: true, hall: true },
    { mode: "queue", choices: 10, files: 10, multi: true },
  ] as const;

  test("every key the sheet lists does what it says in the page's own map", () => {
    for (const context of contexts) {
      for (const group of keySheet(context)) {
        for (const row of group.rows) {
          for (const { press, inText, action } of row.presses) {
            const got = row.view
              ? viewActionFor(press, { files: context.files, clocked: false, text: true })
              : actionFor(press, { ...context, inText: !!inText });
            expect(
              got?.type as string | undefined,
              `${group.title}: ${row.what} (${press.key})`,
            ).toBe(action as string);
          }
          // What it shows is what is pressed: each key cap names a press.
          expect(row.keys.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("no action the queue answers to is missing from its sheet", () => {
    const listed = new Set(
      keySheet({
        mode: "queue",
        choices: 3,
        files: 3,
        share: true,
        views: true,
        unfold: true,
        multi: true,
        fullScreen: true,
      })
        .flatMap((group) => group.rows)
        .flatMap((row) => row.presses.map((each) => each.action)),
    );
    const every: KeyAction["type"][] = [
      "choice",
      "pickAll",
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
      "fullScreen",
      "loop",
      "download",
      "rate",
      "move",
      "openChoice",
      "menu",
      "rail",
      "keys",
      "dictate",
      "share",
      "sendViews",
    ];
    for (const type of every) expect(listed.has(type), type).toBe(true);
    // And none the second look alone has.
    for (const type of ["release", "reword", "return"])
      expect(listed.has(type as KeyAction["type"])).toBe(false);
  });

  test("the sheet lists each mode's own keys, files and choices only when there are several", () => {
    const held = keySheet({ mode: "review", choices: 2, files: 1 });
    expect(held[0]!.title).toBe("Second look");
    expect(held[0]!.rows.map((row) => row.keys[0])).toEqual(["R", "E", "X", "↵"]);
    const record = keySheet({ mode: "review", choices: 2, files: 1, readOnly: true });
    expect(record.map((group) => group.title)).toEqual(["Play", "Look", "Move"]);
    // An answered ask in the record goes in the hall of fame with H.
    const answered = keySheet({ mode: "review", choices: 2, files: 1, readOnly: true, hall: true });
    expect(answered[0]!.rows.map((row) => row.keys[0])).toEqual(["H"]);
    const one = keySheet({ mode: "queue", choices: 2, files: 1 }).flatMap((g) => g.rows);
    expect(one.some((row) => row.what === "show a file")).toBe(false);
    const three = keySheet({ mode: "queue", choices: 3, files: 3 }).flatMap((g) => g.rows);
    expect(three.find((row) => row.what === "show a file")?.keys).toEqual(["1", "2", "3"]);
    expect(three.find((row) => row.what === "switch between tabs and side by side")?.keys).toEqual([
      "\\",
    ]);
    // Asking a friend shows only where a friend can be reached.
    expect(one.some((row) => row.keys[0] === "@")).toBe(false);
    const shared = keySheet({ mode: "queue", choices: 2, files: 1, share: true });
    expect(shared[0]!.rows.some((row) => row.keys[0] === "@")).toBe(true);
    // Full screen shows only for a page file, where the browser can.
    const wide = (rows: typeof one) => rows.some((row) => row.keys.join("") === KEYS.fullScreen);
    expect(wide(one)).toBe(false);
    const page = keySheet({ mode: "queue", choices: 2, files: 1, fullScreen: true });
    expect(wide(page.flatMap((g) => g.rows))).toBe(true);
    // Sending friends' views shows only when the ask has some.
    expect(one.some((row) => row.keys[0] === "&")).toBe(false);
    const viewed = keySheet({ mode: "queue", choices: 2, files: 1, views: true });
    expect(viewed[0]!.rows.some((row) => row.keys[0] === "&")).toBe(true);
    // Pick all shows only on an ask that takes several picks, and * does nothing elsewhere.
    expect(one.some((row) => row.keys[0] === "*")).toBe(false);
    const several = keySheet({ mode: "queue", choices: 3, files: 1, multi: true })[0]!.rows;
    expect(several[1]).toMatchObject({ keys: ["*"], what: "pick all, or unpick all" });
    const star = { key: "*", shiftKey: true };
    expect(actionFor(star, { mode: "queue", choices: 3, files: 1, inText: false })).toBeNull();
    expect(
      actionFor(star, { mode: "queue", choices: 3, files: 1, inText: true, multi: true }),
    ).toBeNull();
    const rows = keySheet({ mode: "queue", choices: 3, files: 3 })[0]!.rows;
    expect(rows[0]).toMatchObject({ keys: ["A", "B", "C"], answer: true, what: "choose" });
  });
});

describe("a control reached with Tab", () => {
  test("Enter and Space press a button, a link, a summary or a select; other keys reach the page", () => {
    const button = { tag: "BUTTON" };
    expect(ownsKey("Enter", button)).toBe(true);
    expect(ownsKey(" ", button)).toBe(true);
    expect(ownsKey("a", button)).toBe(false);
    expect(ownsKey("Backspace", button)).toBe(false);
    expect(ownsKey("ArrowLeft", button)).toBe(false);
    expect(ownsKey("Enter", { tag: "A", href: true })).toBe(true);
    expect(ownsKey("Enter", { tag: "A" })).toBe(false);
    expect(ownsKey(" ", { tag: "SUMMARY" })).toBe(true);
    expect(ownsKey("Enter", { tag: "DIV", role: "button" })).toBe(true);
    expect(ownsKey("Enter", { tag: "DIV" })).toBe(false);
    expect(ownsKey(" ", { tag: "BODY" })).toBe(false);
  });

  test("the arrows move a slider, a tab list or a select", () => {
    expect(ownsKey("ArrowRight", { tag: "DIV", role: "slider" })).toBe(true);
    expect(ownsKey("ArrowLeft", { tag: "BUTTON", role: "tab" })).toBe(true);
    expect(ownsKey("ArrowDown", { tag: "SELECT" })).toBe(true);
    expect(ownsKey("ArrowLeft", { tag: "DIV" })).toBe(false);
  });
});

describe("the map's keys", () => {
  test("every key in the map's sheet does what the sheet says, and no two rows share a press", () => {
    const seen = new Set<string>();
    for (const group of mapSheet()) {
      for (const row of group.rows) {
        for (const { press, action } of row.presses) {
          expect(mapActionFor(press, false)?.type).toBe(action as MapAction["type"]);
          const id = `${press.key}${press.shiftKey ? "+shift" : ""}`;
          if (action !== "nudge") expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
      }
    }
  });

  test("typing, Ctrl and Alt leave the map's keys alone; Shift makes f frame and n mark all seen", () => {
    expect(mapActionFor({ key: "a" }, true)).toBeNull();
    expect(mapActionFor({ key: "v", ctrlKey: true }, false)).toBeNull();
    expect(mapActionFor({ key: "a", altKey: true }, false)).toBeNull();
    expect(mapActionFor({ key: "F", shiftKey: true, code: "KeyF" }, false)?.type).toBe(
      "frameAround",
    );
    expect(mapActionFor({ key: "A", shiftKey: true, code: "KeyA" }, false)).toBeNull();
    expect(mapActionFor({ key: "ArrowRight", shiftKey: true }, false)).toEqual({
      type: "nudge",
      dx: NUDGE * 5,
      dy: 0,
    });
  });
});
