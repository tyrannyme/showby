// The keyboard map (R4). Every answer and every control has a key, and the page
// shows each key next to what it does. Pure, so it is tested without a browser.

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
  | { type: "projects" };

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
  projects: "-",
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
      return { type: "projects" };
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
