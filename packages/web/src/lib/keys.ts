// The keyboard map (R4). Every answer and every control has a key. The keys
// that answer are shown beside their answers; every key is listed in the keys
// sheet, which is built here from the same map (keySheet), so it cannot drift.
// Pure, so it is tested without a browser.

export type KeyAction =
  | { type: "choice"; index: number }
  | { type: "none" }
  | { type: "notNow" }
  | { type: "text" }
  | { type: "submitText" }
  | { type: "blur" }
  | { type: "playPause" }
  | { type: "seek"; by: number }
  | { type: "step"; frames: number }
  | { type: "file"; index: number }
  | { type: "layout" }
  | { type: "full" }
  | { type: "loop" }
  | { type: "rate"; by: number }
  | { type: "move"; by: number }
  | { type: "release" }
  | { type: "reword" }
  | { type: "return" }
  | { type: "menu" }
  | { type: "keys" };

export interface KeyPress {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** Alt+letter arrives as a symbol on some layouts; `code` still names the key. */
  code?: string;
}

export interface KeyContext {
  /** Number of choices the ask offers. */
  choices: number;
  /** Number of files in the take. */
  files: number;
  /** True while a text field has focus. */
  inText: boolean;
  /** The queue answers; the second look releases and returns. */
  mode: "queue" | "review";
}

/** What each key shows on screen. */
export const KEYS = {
  none: "0",
  notNow: "⌫",
  text: "/",
  submit: "↵",
  blur: "Esc",
  playPause: "Space",
  seekBack: "←",
  seekForward: "→",
  stepBack: ",",
  stepForward: ".",
  layout: "\\",
  full: "↵",
  zoomIn: "+",
  zoomOut: "-",
  actual: "\\",
  loop: ";",
  slower: "<",
  faster: ">",
  previous: "[",
  next: "]",
  menu: "-",
  keys: "?",
  release: "R",
  reword: "E",
  return: "X",
} as const;

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function choiceKey(index: number): string {
  return LETTERS[index] ?? "";
}

/**
 * What to call a choice next to its key. `--options` labels each file with its
 * own letter, so a label that only repeats the key gives way to the file's name.
 */
export function choiceName(
  ask: { choices: readonly { label: string; file?: number }[]; files: readonly { name: string }[] },
  index: number,
): string {
  const choice = ask.choices[index];
  if (!choice) return "";
  if (choice.label !== choiceKey(index) || choice.file === undefined) return choice.label;
  return ask.files[choice.file]?.name ?? choice.label;
}

function letterIndex(press: KeyPress): number {
  const fromCode = press.code?.match(/^Key([A-Z])$/)?.[1];
  const letter = fromCode ?? (press.key.length === 1 ? press.key.toUpperCase() : "");
  return letter ? LETTERS.indexOf(letter) : -1;
}

export function actionFor(press: KeyPress, context: KeyContext): KeyAction | null {
  // Leave the browser's and the system's own shortcuts alone.
  if (press.ctrlKey || press.metaKey) return null;

  if (context.inText) {
    if (press.key === "Escape") return { type: "blur" };
    if (press.key === "Enter" && !press.shiftKey) return { type: "submitText" };
    if (context.mode === "queue" && press.altKey) {
      if (press.key === "0" || press.code === "Digit0") return { type: "none" };
      const index = letterIndex(press);
      if (index >= 0 && index < context.choices) return { type: "choice", index };
    }
    return null;
  }
  if (press.altKey) return null;

  switch (press.key) {
    case " ":
      return { type: "playPause" };
    case "ArrowLeft":
      return { type: "seek", by: press.shiftKey ? -5 : -1 };
    case "ArrowRight":
      return { type: "seek", by: press.shiftKey ? 5 : 1 };
    case "<":
      return { type: "rate", by: -1 };
    case ">":
      return { type: "rate", by: 1 };
    case "Enter":
      return { type: "full" };
    case ";":
      return { type: "loop" };
    case ",":
      return { type: "step", frames: -1 };
    case ".":
      return { type: "step", frames: 1 };
    case "\\":
      return context.files > 1 ? { type: "layout" } : null;
    case "[":
      return { type: "move", by: -1 };
    case "]":
      return { type: "move", by: 1 };
    case "/":
      return { type: "text" };
    case "-":
      return { type: "menu" };
    case "?":
      return { type: "keys" };
  }

  if (/^[1-9]$/.test(press.key)) {
    const index = Number(press.key) - 1;
    return index < context.files ? { type: "file", index } : null;
  }

  if (context.mode === "queue") {
    if (press.key === "0") return { type: "none" };
    if (press.key === "Backspace") return { type: "notNow" };
    const index = letterIndex(press);
    if (press.key.length === 1 && index >= 0 && index < context.choices) {
      return { type: "choice", index };
    }
    return null;
  }

  const letter = press.key.toLowerCase();
  if (letter === "r") return { type: "release" };
  if (letter === "e") return { type: "reword" };
  if (letter === "x") return { type: "return" };
  return null;
}

/** What a key does inside the full-size view, before the page's own map. */
export type ViewAction =
  | { type: "close" }
  | { type: "zoom"; by: 1 | -1 }
  | { type: "actual" }
  | { type: "file"; by: number }
  | { type: "seek"; by: number }
  | { type: "text" };

export interface ViewContext {
  /** Number of files in the take. */
  files: number;
  /** True when the take plays: then the arrows seek, as on the page. */
  clocked: boolean;
  /** True when the view can hand over to the text line. */
  text: boolean;
}

/**
 * The view takes only the keys it needs: the one that opened it closes it, the
 * zoom keys, and the arrows, which flip files or, when the take plays, seek as
 * on the page. Everything else,
 * the answers and the file numbers included, falls through to the page (R4).
 */
export function viewActionFor(press: KeyPress, context: ViewContext): ViewAction | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  switch (press.key) {
    case "Enter":
      return { type: "close" };
    case "+":
    case "=":
      return { type: "zoom", by: 1 };
    case "-":
    case "_":
      return { type: "zoom", by: -1 };
    case "\\":
      return { type: "actual" };
    case "/":
      return context.text ? { type: "text" } : null;
    case "ArrowLeft":
    case "ArrowRight": {
      // The dialog keeps the arrows from the page, so the view seeks itself.
      const by = press.key === "ArrowLeft" ? -1 : 1;
      if (context.clocked) return { type: "seek", by: press.shiftKey ? by * 5 : by };
      return context.files > 1 ? { type: "file", by } : null;
    }
  }
  return null;
}

// ---------------------------------------------------------------- the keys sheet

/** One line of the keys sheet: the keys as shown, what they do, and the presses behind them. */
export interface SheetRow {
  keys: string[];
  what: string;
  /** The answer keys are drawn in the accent, as beside the answers. */
  answer?: boolean;
  /** Each press, and the action the page's map gives it: the sheet is checked against these. */
  presses: { press: KeyPress; inText?: boolean; action: KeyAction["type"] | ViewAction["type"] }[];
  /** Taken by the full-size view (viewActionFor) rather than the page's map. */
  view?: boolean;
}

export interface SheetGroup {
  title: string;
  rows: SheetRow[];
}

export interface SheetContext {
  mode: KeyContext["mode"];
  choices: number;
  files: number;
  /** The record reads an ask: it plays and looks, and answers nothing. */
  readOnly?: boolean;
}

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({ key, ...extra });

/**
 * Every key the page answers to here, grouped as the sheet shows them. Built
 * from KEYS and checked against actionFor and viewActionFor by the tests, so
 * a key that changes in the map changes here, or the tests fail.
 */
export function keySheet(context: SheetContext): SheetGroup[] {
  const groups: SheetGroup[] = [];
  const letters = Array.from({ length: Math.min(context.choices, 9) }, (_, i) => choiceKey(i));
  if (context.mode === "queue" && !context.readOnly) {
    const answer: SheetRow[] = [];
    if (letters.length > 0) {
      answer.push({
        keys: letters,
        what: "choose",
        answer: true,
        presses: letters.map((letter) => ({
          press: press(letter.toLowerCase()),
          action: "choice",
        })),
      });
      answer.push({
        keys: [KEYS.none],
        what: "none of these",
        presses: [{ press: press("0"), action: "none" }],
      });
    }
    answer.push({
      keys: [KEYS.text, KEYS.submit],
      what: "write a line, send",
      presses: [
        { press: press("/"), action: "text" },
        { press: press("Enter"), inText: true, action: "submitText" },
      ],
    });
    if (letters.length > 0) {
      answer.push({
        keys: ["Alt", letters[0]!],
        what: "send with a choice",
        presses: [
          { press: press("a", { altKey: true, code: "KeyA" }), inText: true, action: "choice" },
        ],
      });
    }
    answer.push({
      keys: [KEYS.blur],
      what: "leave the line",
      presses: [{ press: press("Escape"), inText: true, action: "blur" }],
    });
    answer.push({
      keys: [KEYS.notNow],
      what: "not now",
      presses: [{ press: press("Backspace"), action: "notNow" }],
    });
    groups.push({ title: "Answer", rows: answer });
  }
  if (context.mode === "review" && !context.readOnly) {
    groups.push({
      title: "Second look",
      rows: [
        {
          keys: [KEYS.release],
          what: "release to the queue",
          answer: true,
          presses: [{ press: press("r"), action: "release" }],
        },
        {
          keys: [KEYS.reword],
          what: "reword, then release",
          presses: [{ press: press("e"), action: "reword" }],
        },
        {
          keys: [KEYS.return],
          what: "return with a reason",
          presses: [{ press: press("x"), action: "return" }],
        },
        {
          keys: [KEYS.submit, KEYS.blur],
          what: "send, cancel",
          presses: [
            { press: press("Enter"), inText: true, action: "submitText" },
            { press: press("Escape"), inText: true, action: "blur" },
          ],
        },
      ],
    });
  }
  groups.push({
    title: "Play",
    rows: [
      {
        keys: [KEYS.playPause],
        what: "play, pause",
        presses: [{ press: press(" "), action: "playPause" }],
      },
      {
        keys: [KEYS.seekBack, KEYS.seekForward],
        what: "seek 1 s, with ⇧ 5 s",
        presses: [
          { press: press("ArrowLeft"), action: "seek" },
          { press: press("ArrowRight", { shiftKey: true }), action: "seek" },
        ],
      },
      {
        keys: [KEYS.stepBack, KEYS.stepForward],
        what: "frame back, forward",
        presses: [
          { press: press(","), action: "step" },
          { press: press("."), action: "step" },
        ],
      },
      {
        keys: [KEYS.slower, KEYS.faster],
        what: "slower, faster",
        presses: [
          { press: press("<"), action: "rate" },
          { press: press(">"), action: "rate" },
        ],
      },
      { keys: [KEYS.loop], what: "loop", presses: [{ press: press(";"), action: "loop" }] },
    ],
  });
  const look: SheetRow[] = [];
  if (context.files > 1) {
    const numbers = Array.from({ length: Math.min(context.files, 9) }, (_, i) => String(i + 1));
    look.push({
      keys: numbers,
      what: "show a file",
      presses: numbers.map((n) => ({ press: press(n), action: "file" })),
    });
    look.push({
      keys: [KEYS.layout],
      what: "switch between tabs and side by side",
      presses: [{ press: press("\\"), action: "layout" }],
    });
  }
  look.push({
    keys: [KEYS.full],
    what: "full size, and back",
    presses: [{ press: press("Enter"), action: "full" }],
  });
  look.push({
    keys: [KEYS.zoomOut, KEYS.zoomIn],
    what: "zoom, in full size",
    view: true,
    presses: [
      { press: press("-"), action: "zoom" },
      { press: press("+"), action: "zoom" },
    ],
  });
  look.push({
    keys: [KEYS.actual],
    what: "picture at 1:1, in full size",
    view: true,
    presses: [{ press: press("\\"), action: "actual" }],
  });
  groups.push({ title: "Look", rows: look });
  const move: SheetRow[] = [];
  if (!context.readOnly) {
    move.push({
      keys: [KEYS.previous, KEYS.next],
      what: context.mode === "review" ? "previous, next held ask" : "previous, next ask",
      presses: [
        { press: press("["), action: "move" },
        { press: press("]"), action: "move" },
      ],
    });
  }
  move.push({
    keys: [KEYS.menu],
    what: "menu: places, projects",
    presses: [{ press: press("-"), action: "menu" }],
  });
  move.push({
    keys: [KEYS.keys],
    what: "this sheet",
    presses: [{ press: press("?", { shiftKey: true }), action: "keys" }],
  });
  groups.push({ title: "Move", rows: move });
  return groups;
}
