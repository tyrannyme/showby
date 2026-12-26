// The keyboard map, and the keys sheet built from it (keySheet), so the two cannot drift.

import type { VerdictInput } from "@showby/protocol";

export type KeyAction =
  | { type: "choice"; index: number }
  | { type: "pickAll" }
  /** Pick several choices of an ask that takes one. */
  | { type: "several" }
  | { type: "remark" }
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
  | { type: "fullScreen" }
  | { type: "loop" }
  | { type: "rate"; by: number }
  | { type: "move"; by: number }
  | { type: "openChoice"; by: number }
  | { type: "release" }
  | { type: "reword" }
  | { type: "return" }
  | { type: "menu" }
  | { type: "rail" }
  | { type: "keys" }
  | { type: "dictate" }
  | { type: "undo" }
  | { type: "share" }
  | { type: "sendViews" }
  | { type: "hall" }
  | { type: "favorite" }
  | { type: "download" };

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
  choices: number;
  files: number;
  /** A text field has focus. */
  inText: boolean;
  /** The queue answers; the second look releases and returns. */
  mode: "queue" | "review";
  /** The ask takes several picks: `*` picks every choice, or unpicks them all. */
  multi?: boolean;
  /** An ask that takes one choice, of which the person may pick several. */
  several?: boolean;
}

export const KEYS = {
  none: "0",
  pickAll: "*",
  remark: '"',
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
  fullScreen: "⇧↵",
  zoomIn: "+",
  zoomOut: "-",
  actual: "\\",
  loop: ";",
  download: "'",
  slower: "<",
  faster: ">",
  openPrevious: "↑",
  openNext: "↓",
  previous: "[",
  next: "]",
  menu: "-",
  rail: "{",
  keys: "?",
  release: "R",
  reword: "E",
  return: "X",
  undo: "Z",
  share: "@",
  sendViews: "&",
  hall: "H",
  favorite: "!",
  dictate: "Ctrl+Shift+D",
} as const;

/** Ctrl+Shift+D starts and stops dictation, in a field or not. Chrome lets a page take it from
 * "bookmark all tabs"; the mic button takes it while it is on screen (components/mic.tsx). */
export function isDictate(press: KeyPress): boolean {
  return (
    !!press.ctrlKey &&
    !!press.shiftKey &&
    !press.altKey &&
    !press.metaKey &&
    (press.code === "KeyD" || press.key.toLowerCase() === "d")
  );
}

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

/** Said wherever an ask that takes several picks lists its choices. */
export const PICK_ANY = "pick any";

/** The choices an answer picked: its one choice, its several picks, or none. */
export function picksOf(answer?: VerdictInput): readonly number[] {
  if (answer?.kind === "choice") return [answer.choice];
  return answer?.kind === "picks" ? answer.picks : [];
}

/** "B, Redo", or "A, Islands · C, Rivers": picks in the words the choices use. */
export function pickWords(ask: Parameters<typeof choiceName>[0], picks: readonly number[]): string {
  return picks
    .map((index) => {
      const letter = choiceKey(index);
      const name = choiceName(ask, index);
      return name && name !== letter ? `${letter}, ${name}` : letter;
    })
    .join(" · ");
}

/** The remarks an answer carries, on choices by index, or none. */
export function remarksIn(answer?: VerdictInput): readonly { choice: number; text: string }[] {
  return (answer && "remarks" in answer && answer.remarks) || [];
}

/** `B “too thin” · C “shorter”`: remarks, each after its choice's key. */
export function remarkWords(answer?: VerdictInput): string {
  return remarksIn(answer)
    .map((remark) => `${choiceKey(remark.choice)} “${remark.text}”`)
    .join(" · ");
}

function letterIndex(press: KeyPress): number {
  const fromCode = press.code?.match(/^Key([A-Z])$/)?.[1];
  const letter = fromCode ?? (press.key.length === 1 ? press.key.toUpperCase() : "");
  return letter ? LETTERS.indexOf(letter) : -1;
}

export function actionFor(press: KeyPress, context: KeyContext): KeyAction | null {
  if (context.mode === "queue" && isDictate(press)) return { type: "dictate" };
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
    // In a long ask's column, open the choice above or below, to read it.
    case "ArrowUp":
    case "ArrowDown":
      return context.mode === "queue" && context.choices > 1
        ? { type: "openChoice", by: press.key === "ArrowUp" ? -1 : 1 }
        : null;
    case "<":
      return { type: "rate", by: -1 };
    case ">":
      return { type: "rate", by: 1 };
    case "Enter":
      return { type: press.shiftKey ? "fullScreen" : "full" };
    case ";":
      return { type: "loop" };
    case "'":
      return context.files > 0 ? { type: "download" } : null;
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
    case "{":
      return { type: "rail" };
    case "?":
      return { type: "keys" };
  }

  if (/^[1-9]$/.test(press.key)) {
    const index = Number(press.key) - 1;
    return index < context.files ? { type: "file", index } : null;
  }

  // The queue, and the record of an open ask, show it to a friend.
  if (press.key === "@") return { type: "share" };
  if (press.key === "!") return { type: "favorite" };
  if (context.mode === "queue") {
    if (press.key === "0") return { type: "none" };
    if (press.key === "*" && context.multi && context.choices > 1) return { type: "pickAll" };
    if (press.key === "*" && context.several) return { type: "several" };
    if (press.key === '"' && context.choices > 0) return { type: "remark" };
    if (press.key === "&") return { type: "sendViews" };
    if (press.key === "Backspace") return { type: "notNow" };
    const index = letterIndex(press);
    if (press.key.length === 1 && index >= 0 && index < context.choices) {
      return { type: "choice", index };
    }
    // Takes back the answer just given, while it is held (an ask with 26 choices has Z itself).
    if (press.key === "z" || press.key === "Z") return { type: "undo" };
    return null;
  }

  const letter = press.key.toLowerCase();
  if (letter === "r") return { type: "release" };
  if (letter === "e") return { type: "reword" };
  if (letter === "x") return { type: "return" };
  if (letter === "h") return { type: "hall" };
  return null;
}

/** A focused control, as `ownsKey` needs it. */
export interface Focused {
  tag: string;
  role?: string | null;
  /** An `a` with an `href`: a link Enter follows. */
  href?: boolean;
}

const PRESSED_TAGS = new Set(["BUTTON", "SUMMARY", "SELECT"]);
const PRESSED_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
]);
const ARROWED_ROLES = new Set(["slider", "tab", "radio", "menuitem", "option", "spinbutton"]);

/**
 * True when a control the person moved to with Tab does this key itself
 * (Enter or Space presses it; the arrows move a slider or a tab list), so the page leaves it be.
 */
export function ownsKey(key: string, focused: Focused): boolean {
  const role = focused.role ?? "";
  if (key === "Enter" || key === " ") {
    return (
      PRESSED_TAGS.has(focused.tag) ||
      (focused.tag === "A" && !!focused.href) ||
      PRESSED_ROLES.has(role)
    );
  }
  if (key.startsWith("Arrow")) return focused.tag === "SELECT" || ARROWED_ROLES.has(role);
  return false;
}

/** What a key does inside the full-size view, before the page's own map. */
export type ViewAction =
  | { type: "close" }
  | { type: "fullScreen" }
  | { type: "zoom"; by: 1 | -1 }
  | { type: "actual" }
  | { type: "file"; by: number }
  | { type: "seek"; by: number }
  | { type: "text" };

export interface ViewContext {
  files: number;
  /** True when the take plays: then the arrows seek, as on the page. */
  clocked: boolean;
  /** True when the view can hand over to the text line. */
  text: boolean;
}

/** The view takes only the keys it needs; the answers and file numbers fall through to the page. */
export function viewActionFor(press: KeyPress, context: ViewContext): ViewAction | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  switch (press.key) {
    case "Enter":
      return { type: press.shiftKey ? "fullScreen" : "close" };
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

/** One line of the keys sheet: the keys as shown, what they do, and the presses behind them. */
export interface SheetRow {
  keys: string[];
  what: string;
  /** The answer keys are drawn in the accent, as beside the answers. */
  answer?: boolean;
  /** Each press, and the action the page's map gives it: the sheet is checked against these. */
  presses: {
    press: KeyPress;
    inText?: boolean;
    action: KeyAction["type"] | ViewAction["type"] | MapAction["type"];
  }[];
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
  /** A page file is among them, and the browser can give it the whole screen. */
  fullScreen?: boolean;
  /** The record reads an ask: it plays and looks, and answers nothing. */
  readOnly?: boolean;
  /** The ask can be shared with a friend: not on the person's own machine, which no friend reaches. */
  share?: boolean;
  /** The ask has friends' views, which the answer can send to the agent. */
  views?: boolean;
  /** The choices are short rows with one open (lib/unfold.ts). */
  unfold?: boolean;
  /** The ask takes several picks. */
  multi?: boolean;
  /** It takes one, and the person may pick several. */
  several?: boolean;
  /** The record of an answered ask, which the person can put in the hall of fame. */
  hall?: boolean;
  /** The person can star the ask, to find it again under Favorites. */
  favorite?: boolean;
}

type Press = SheetRow["presses"][number];

const press = (key: string, action: Press["action"], extra: Partial<Press> = {}): Press => ({
  press: { key },
  action,
  ...extra,
});
const dictatePress: KeyPress = { key: "D", ctrlKey: true, shiftKey: true, code: "KeyD" };
const rail = press("{", "rail", { press: { key: "{", shiftKey: true } });
/** The same, typed while the line has focus. */
const typed = (key: string, action: Press["action"]): Press => press(key, action, { inText: true });

const row = (keys: string[], what: string, presses: Press[], extra: Partial<SheetRow> = {}) => ({
  keys,
  what,
  presses,
  ...extra,
});

const favoriteRow = () =>
  row([KEYS.favorite], "favorite: star or unstar, to find it again", [
    press("!", "favorite", { press: { key: "!", shiftKey: true } }),
  ]);

const shareRow = () =>
  row([KEYS.share], "ask a friend: a link for their view", [
    press("@", "share", { press: { key: "@", shiftKey: true } }),
  ]);

/** Built from KEYS, and checked against actionFor and viewActionFor by the tests. */
export function keySheet(context: SheetContext): SheetGroup[] {
  const groups: SheetGroup[] = [];
  const letters = Array.from({ length: Math.min(context.choices, 9) }, (_, i) => choiceKey(i));
  if (context.mode === "queue" && !context.readOnly) {
    const choices = letters.length > 0;
    const altA = { press: { key: "a", altKey: true, code: "KeyA" }, inText: true };
    groups.push({
      title: "Answer",
      rows: [
        ...(choices
          ? [
              row(
                letters,
                "choose",
                letters.map((letter) => press(letter.toLowerCase(), "choice")),
                { answer: true },
              ),
              ...(context.multi
                ? [
                    row([KEYS.pickAll], "pick all, or unpick all", [
                      press("*", "pickAll", { press: { key: "*", shiftKey: true } }),
                    ]),
                  ]
                : context.several
                  ? [
                      row([KEYS.pickAll], "pick several", [
                        press("*", "several", { press: { key: "*", shiftKey: true } }),
                      ]),
                    ]
                  : []),
              row([KEYS.none], "none of these", [press("0", "none")]),
              row([KEYS.remark], "remark on the open choice; in it ↑ ↓ move, ↵ or Esc leave", [
                press('"', "remark", { press: { key: '"', shiftKey: true } }),
              ]),
            ]
          : []),
        ...(choices && context.unfold
          ? [
              row([KEYS.openPrevious, KEYS.openNext], "open another choice, to read it", [
                press("ArrowUp", "openChoice"),
                press("ArrowDown", "openChoice"),
              ]),
              row([KEYS.full], "show the open choice on the stage", [press("Enter", "full")]),
            ]
          : []),
        row([KEYS.text, KEYS.submit], "write a line, send", [
          press("/", "text"),
          typed("Enter", "submitText"),
        ]),
        ...(choices
          ? [row(["Alt", letters[0]!], "send with a choice", [press("a", "choice", altA)])]
          : []),
        row([KEYS.blur], "leave the line", [typed("Escape", "blur")]),
        row(
          ["Ctrl", "Shift", "D"],
          "dictate the line, and stop",
          [false, true].map((inText) => press("D", "dictate", { press: dictatePress, inText })),
        ),
        row([KEYS.notNow], "not now: pick when it comes back", [press("Backspace", "notNow")]),
        row([KEYS.undo], "put the ask you answered last back in the queue", [press("z", "undo")]),
        ...(context.share ? [shareRow()] : []),
        ...(context.favorite ? [favoriteRow()] : []),
        ...(context.views
          ? [
              row([KEYS.sendViews], "send friends' views with the answer, or not", [
                press("&", "sendViews", { press: { key: "&", shiftKey: true } }),
              ]),
            ]
          : []),
      ],
    });
  }
  if (context.readOnly && (context.share || context.hall || context.favorite)) {
    const hall = row([KEYS.hall], "hall of fame: put it in, or change why", [press("h", "hall")]);
    groups.push({
      title: "Ask",
      rows: [
        ...(context.share ? [shareRow()] : []),
        ...(context.hall ? [hall] : []),
        ...(context.favorite ? [favoriteRow()] : []),
      ],
    });
  }
  if (context.mode === "review" && !context.readOnly) {
    groups.push({
      title: "Second look",
      rows: [
        row([KEYS.release], "release to the queue", [press("r", "release")], { answer: true }),
        row([KEYS.reword], "reword, then release", [press("e", "reword")]),
        row([KEYS.return], "return with a reason", [press("x", "return")]),
        row([KEYS.submit, KEYS.blur], "send, cancel", [
          typed("Enter", "submitText"),
          typed("Escape", "blur"),
        ]),
      ],
    });
  }
  groups.push({
    title: "Play",
    rows: [
      row([KEYS.playPause], "play, pause", [press(" ", "playPause")]),
      row([KEYS.seekBack, KEYS.seekForward], "seek 1 s, with ⇧ 5 s", [
        press("ArrowLeft", "seek"),
        press("ArrowRight", "seek", { press: { key: "ArrowRight", shiftKey: true } }),
      ]),
      row([KEYS.stepBack, KEYS.stepForward], "frame back, forward", [
        press(",", "step"),
        press(".", "step"),
      ]),
      row([KEYS.slower, KEYS.faster], "slower, faster", [press("<", "rate"), press(">", "rate")]),
      row([KEYS.loop], "loop", [press(";", "loop")]),
    ],
  });
  const numbers = Array.from({ length: Math.min(context.files, 9) }, (_, i) => String(i + 1));
  const view = { view: true };
  groups.push({
    title: "Look",
    rows: [
      ...(context.files > 1
        ? [
            row(
              numbers,
              "show a file",
              numbers.map((n) => press(n, "file")),
            ),
            row([KEYS.layout], "switch between tabs and side by side", [press("\\", "layout")]),
          ]
        : []),
      row([KEYS.full], "full size, and back", [press("Enter", "full")]),
      ...(context.fullScreen
        ? [
            row(["⇧", KEYS.full], "page full screen, Esc leaves", [
              press("Enter", "fullScreen", { press: { key: "Enter", shiftKey: true } }),
            ]),
          ]
        : []),
      ...(context.files > 0
        ? [row([KEYS.download], "download the file on screen", [press("'", "download")])]
        : []),
      row(
        [KEYS.zoomOut, KEYS.zoomIn],
        "zoom, in full size",
        [press("-", "zoom"), press("+", "zoom")],
        view,
      ),
      row([KEYS.actual], "100% and back to fit, in full size", [press("\\", "actual")], view),
    ],
  });
  const move = context.mode === "review" ? "previous, next held ask" : "previous, next ask";
  groups.push({
    title: "Move",
    rows: [
      ...(context.readOnly
        ? []
        : [row([KEYS.previous, KEYS.next], move, [press("[", "move"), press("]", "move")])]),
      row([KEYS.menu], "menu: places, projects", [press("-", "menu")]),
      row([KEYS.rail], "put the rail away, and back", [rail]),
      row([KEYS.keys], "this sheet", [press("?", "keys", { press: { key: "?", shiftKey: true } })]),
    ],
  });
  return groups;
}

/** What a key does on a map. The arrows move the selected note, or the map when none is. */
export type MapAction =
  | { type: "add" }
  | { type: "edit" }
  | { type: "open" }
  | { type: "play" }
  | { type: "link" }
  | { type: "reverse" }
  | { type: "color" }
  | { type: "toFrame" }
  | { type: "frameAround" }
  | { type: "remove" }
  | { type: "restore" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "duplicate" }
  | { type: "resize"; by: 1 | -1 }
  | { type: "search" }
  | { type: "renameMap" }
  | { type: "nextChange" }
  | { type: "seenAll" }
  | { type: "tab"; by: 1 | -1 }
  | { type: "selectNone" }
  | { type: "nudge"; dx: number; dy: number }
  | { type: "zoom"; by: 1 | -1 }
  | { type: "fit" }
  | { type: "openMap" }
  | { type: "deleteMap" }
  | { type: "undeleteMap" }
  | { type: "download" }
  | { type: "replace" }
  | { type: "menu" }
  | { type: "rail" }
  | { type: "column" }
  | { type: "keys" };

export const MAP_KEYS = {
  add: "a",
  edit: "e",
  open: "↵",
  play: "Space",
  link: "l",
  reverse: "v",
  color: "k",
  toFrame: "f",
  frameAround: ["⇧", "f"],
  paste: ["Ctrl", "v"],
  remove: "⌫",
  restore: "u",
  undo: "z",
  redo: ["⇧", "Z"],
  duplicate: "c",
  smaller: "<",
  larger: ">",
  search: "/",
  renameMap: ["⇧", "R"],
  nextChange: "n",
  seenAll: ["⇧", "n"],
  tab: "Tab",
  selectNone: "Esc",
  zoomOut: "[",
  zoomIn: "]",
  fit: "0",
  openMap: "o",
  deleteMap: ["⇧", "⌫"],
  undeleteMap: ["⇧", "U"],
  download: "d",
  replace: "r",
  column: "}",
} as const;

/** One step of the arrows, in map units; with Shift, five. */
export const NUDGE = 24;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const MAP_LETTERS: Record<string, MapAction["type"]> = {
  a: "add",
  e: "edit",
  l: "link",
  v: "reverse",
  k: "color",
  f: "toFrame",
  u: "restore",
  z: "undo",
  n: "nextChange",
  o: "openMap",
  d: "download",
  r: "replace",
  c: "duplicate",
};

export function mapActionFor(pressed: KeyPress, inText: boolean): MapAction | null {
  if (pressed.ctrlKey || pressed.metaKey || pressed.altKey || inText) return null;
  const arrow = ARROWS[pressed.key];
  if (arrow) {
    const by = pressed.shiftKey ? NUDGE * 5 : NUDGE;
    return { type: "nudge", dx: arrow[0] * by, dy: arrow[1] * by };
  }
  switch (pressed.key) {
    case "Enter":
      return { type: "open" };
    case " ":
      return { type: "play" };
    case "Backspace":
    case "Delete":
      return { type: pressed.shiftKey ? "deleteMap" : "remove" };
    case "Tab":
      return { type: "tab", by: pressed.shiftKey ? -1 : 1 };
    case "Escape":
      return { type: "selectNone" };
    case "[":
      return { type: "zoom", by: -1 };
    case "]":
      return { type: "zoom", by: 1 };
    case "0":
      return { type: "fit" };
    case "<":
      return { type: "resize", by: -1 };
    case ">":
      return { type: "resize", by: 1 };
    case "/":
      return { type: "search" };
    case "-":
      return { type: "menu" };
    case "{":
      return { type: "rail" };
    case "}":
      return { type: "column" };
    case "?":
      return { type: "keys" };
  }
  const letter =
    pressed.code?.match(/^Key([A-Z])$/)?.[1]?.toLowerCase() ?? pressed.key.toLowerCase();
  if (pressed.shiftKey && letter === "f") return { type: "frameAround" };
  if (pressed.shiftKey && letter === "n") return { type: "seenAll" };
  if (pressed.shiftKey && letter === "u") return { type: "undeleteMap" };
  if (pressed.shiftKey && letter === "z") return { type: "redo" };
  if (pressed.shiftKey && letter === "r") return { type: "renameMap" };
  if (pressed.shiftKey) return null;
  const type = MAP_LETTERS[letter];
  return type ? ({ type } as MapAction) : null;
}

const k = (key: string, extra: Partial<KeyPress> = {}) => ({ key, ...extra });
const one = (caps: string[], what: string, presses: [KeyPress, MapAction["type"]][]) =>
  row(
    caps,
    what,
    presses.map(([p, action]) => ({ press: p, action })),
  );

/** The map's keys sheet, checked against mapActionFor by the tests. */
export function mapSheet(): SheetGroup[] {
  return [
    {
      title: "Map",
      rows: [
        one([MAP_KEYS.add], "add a note", [[k("a"), "add"]]),
        one([...MAP_KEYS.paste], "paste a picture or clip", []),
        one([...MAP_KEYS.frameAround], "frame the selected", [
          [k("F", { shiftKey: true }), "frameAround"],
        ]),
        one([MAP_KEYS.undo], "undo your last change", [[k("z"), "undo"]]),
        one([...MAP_KEYS.redo], "redo it", [[k("Z", { shiftKey: true }), "redo"]]),
        one([MAP_KEYS.search], "search the map", [[k("/"), "search"]]),
        one([MAP_KEYS.openMap], "open or make a map, in any project", [[k("o"), "openMap"]]),
        one([...MAP_KEYS.renameMap], "rename this map", [
          [k("R", { shiftKey: true }), "renameMap"],
        ]),
        one([...MAP_KEYS.deleteMap], "delete this map", [
          [k("Backspace", { shiftKey: true }), "deleteMap"],
          [k("Delete", { shiftKey: true }), "deleteMap"],
        ]),
        one([...MAP_KEYS.undeleteMap], "bring back the map", [
          [k("U", { shiftKey: true }), "undeleteMap"],
        ]),
      ],
    },
    {
      title: "Selected",
      rows: [
        one([MAP_KEYS.edit], "edit words, title or caption", [[k("e"), "edit"]]),
        one([MAP_KEYS.open], "open full size, or edit", [[k("Enter"), "open"]]),
        one([MAP_KEYS.play], "play, pause a clip", [[k(" "), "play"]]),
        one([MAP_KEYS.link], "link to a note: an arrow to it", [[k("l"), "link"]]),
        one([MAP_KEYS.reverse], "turn the selected arrow around", [[k("v"), "reverse"]]),
        one([MAP_KEYS.color], "a frame's colour", [[k("k"), "color"]]),
        one([MAP_KEYS.toFrame], "move to a frame", [[k("f"), "toFrame"]]),
        one([MAP_KEYS.duplicate], "duplicate", [[k("c"), "duplicate"]]),
        one([MAP_KEYS.smaller, MAP_KEYS.larger], "a picture smaller, larger", [
          [k("<", { shiftKey: true }), "resize"],
          [k(">", { shiftKey: true }), "resize"],
        ]),
        one(["←↑↓→"], "move it, with ⇧ further", [
          [k("ArrowLeft"), "nudge"],
          [k("ArrowDown", { shiftKey: true }), "nudge"],
        ]),
        one([MAP_KEYS.remove], "remove, a link too", [
          [k("Backspace"), "remove"],
          [k("Delete"), "remove"],
        ]),
        one([MAP_KEYS.restore], "bring back", [[k("u"), "restore"]]),
        one([MAP_KEYS.replace], "replace the file", [[k("r"), "replace"]]),
        one([MAP_KEYS.download], "download", [[k("d"), "download"]]),
      ],
    },
    {
      title: "Changes",
      rows: [
        one([MAP_KEYS.nextChange], "next change", [[k("n"), "nextChange"]]),
        one([...MAP_KEYS.seenAll], "mark all as seen", [[k("N", { shiftKey: true }), "seenAll"]]),
        one([MAP_KEYS.column], "open, close the changes", [[k("}", { shiftKey: true }), "column"]]),
      ],
    },
    {
      title: "Move around",
      rows: [
        one([MAP_KEYS.tab], "next note, ⇧ previous", [
          [k("Tab"), "tab"],
          [k("Tab", { shiftKey: true }), "tab"],
        ]),
        one([MAP_KEYS.selectNone], "select none", [[k("Escape"), "selectNone"]]),
        one(["⇧", "drag"], "select several", []),
        one(["right click"], "what can be done to it; on the empty map, a note there", []),
        one(["←↑↓→"], "pan, with none selected", [[k("ArrowUp"), "nudge"]]),
        one(["drag"], "pan the map; on a touchpad, two fingers", []),
        one(["wheel"], "zoom where the pointer is; on a touchpad, pinch", []),
        one(["⇧", "wheel"], "pan sideways", []),
        one([MAP_KEYS.zoomOut, MAP_KEYS.zoomIn], "zoom out, in", [
          [k("["), "zoom"],
          [k("]"), "zoom"],
        ]),
        one([MAP_KEYS.fit], "fit the map", [[k("0"), "fit"]]),
        one([KEYS.menu], "menu: places, projects", [[k("-"), "menu"]]),
        one([KEYS.rail], "put the rail away, and back", [[k("{", { shiftKey: true }), "rail"]]),
        one([KEYS.keys], "this sheet", [[k("?", { shiftKey: true }), "keys"]]),
      ],
    },
  ];
}
