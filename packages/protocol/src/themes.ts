// The theme tokens: the one list of what a theme may set. Validation,
// the command line and the docs all come from it, and a test holds it to the
// built-in themes in packages/web/src/styles.css.
import { contrastRatio, over, parseColour } from "./colour.ts";

export type ThemeTokenKind = "colour" | "font family" | "length";

export interface ThemeTokenInfo {
  /** The custom property without the leading "--". */
  name: string;
  /** What it colours or sets, in one plain line. */
  about: string;
  kind: ThemeTokenKind;
  /** Its value in the built-in dark theme. */
  room: string;
  /** Its value in the built-in light theme. */
  paper: string;
}

const UI_FONT =
  '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO_FONT =
  '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

/** Each token as [name, kind, its value in `room`, its value in `paper`, what it sets]. */
const TOKEN_TABLE: [string, ThemeTokenKind, string, string, string][] = [
  ["background", "colour", "#181818", "#ededed", "The page around everything."],
  ["foreground", "colour", "#e8e8e8", "#161616", "Text and the main marks."],
  [
    "surface",
    "colour",
    "#1f1f1f",
    "#e4e4e4",
    "Thin chrome at the edges: the top bar and the strip of the window.",
  ],
  ["raised", "colour", "#2a2a2a", "#fafafa", "Buttons, fields and key caps."],
  [
    "stage",
    "colour",
    "#0e0e0e",
    "#d6d6d6",
    "Behind a take. Keep it neutral; it surrounds the media being judged.",
  ],
  ["line", "colour", "#333333", "#c9c9c9", "Borders and rules."],
  ["dim", "colour", "#8c8c8c", "#646464", "Secondary text: lanes, times, hints."],
  [
    "accent",
    "colour",
    "#f0b429",
    "#b25f00",
    "What the keyboard does next: the choice keys, focus and the playhead. The one brand colour.",
  ],
  ["accent-foreground", "colour", "#181818", "#ffffff", "Text on the accent."],
  ["danger", "colour", "#e5584f", "#c0352b", "Refusals, returns and destructive actions."],
  ["ok", "colour", "#7fb069", "#3f7a2b", "Answered asks in the record."],
  ["type-ui", "font family", UI_FONT, UI_FONT, "The font family of the page."],
  [
    "type-mono",
    "font family",
    MONO_FONT,
    MONO_FONT,
    "The font family of ids, prices, times and lanes.",
  ],
  [
    "radius",
    "length",
    "0.25rem",
    "0.25rem",
    "The corner radius; smaller and larger radii are derived from it.",
  ],
  [
    "space",
    "length",
    "0.25rem",
    "0.25rem",
    "The spacing unit every gap and padding is a multiple of.",
  ],
];

export const THEME_TOKENS: readonly ThemeTokenInfo[] = TOKEN_TABLE.map(
  ([name, kind, room, paper, about]) => ({ name, about, kind, room, paper }),
);

export type Scheme = "light" | "dark";

/** The two themes the page draws itself. Their ids are reserved. */
export const BUILTIN_THEME_IDS = { dark: "room", light: "paper" } as const;

export const BUILTIN_THEMES = [
  { id: "room", name: "Room", scheme: "dark" },
  { id: "paper", name: "Paper", scheme: "light" },
] as const;

/** Every token at its value in the built-in theme of `scheme`. */
export function builtinTokens(scheme: Scheme): Record<string, string> {
  const key = BUILTIN_THEME_IDS[scheme];
  return Object.fromEntries(THEME_TOKENS.map((token) => [token.name, token[key]]));
}

const BY_NAME = new Map(THEME_TOKENS.map((token) => [token.name, token]));

export function themeToken(name: string): ThemeTokenInfo | undefined {
  return BY_NAME.get(name);
}

/**
 * Names people reach for from other systems, and the token that does that job
 * here. The plugin names the page sets from the tokens are among them.
 */
const LIKELY: Record<string, string> = Object.fromEntries(
  Object.entries({
    background: ["bg", "background-color", "page"],
    foreground: ["text", "fg", "text-color"],
    surface: ["card", "panel", "header", "sidebar", "chrome"],
    raised: ["muted", "secondary", "popover", "button", "input", "field"],
    line: ["border", "divider", "rule", "outline"],
    dim: ["muted-foreground", "secondary-foreground", "text-secondary", "text-muted", "subtle"],
    accent: ["primary", "ring", "brand", "highlight", "focus"],
    "accent-foreground": ["primary-foreground", "on-accent"],
    danger: ["destructive", "error", "red"],
    ok: ["success", "green"],
    "type-ui": ["font", "font-sans", "font-family", "font-ui", "sans"],
    "type-mono": ["font-mono", "mono", "monospace"],
    radius: ["border-radius", "radius-lg", "rounded", "corner"],
    space: ["spacing", "gap", "unit"],
  }).flatMap(([token, names]) => names.map((name) => [name, token])),
);

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** The real token most likely meant by `name`, or undefined if none is close. */
export function nearestToken(name: string): string | undefined {
  const plain = name.replace(/^--/, "").toLowerCase();
  if (BY_NAME.has(plain)) return plain;
  if (LIKELY[plain]) return LIKELY[plain];
  const stripped = plain.replace(/^(color|colour|font|theme)-/, "");
  if (BY_NAME.has(stripped)) return stripped;
  if (LIKELY[stripped]) return LIKELY[stripped];
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const token of THEME_TOKENS) {
    const d = distance(stripped, token.name);
    if (d < bestDistance) {
      best = token.name;
      bestDistance = d;
    }
  }
  return bestDistance <= Math.max(2, Math.floor(stripped.length / 3)) ? best : undefined;
}

const LENGTH = /^(0|-?(\d+\.?\d*|\.\d+)(px|rem|em|ch|ex|vw|vh|vmin|vmax|pt|pc|cm|mm|in|q|%))$/i;

/** Why `value` cannot work for a token of `kind`, or undefined if it can. */
export function valueProblem(kind: ThemeTokenKind, value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return "it is empty";
  if (kind === "colour") {
    return parseColour(trimmed).recognised
      ? undefined
      : "it is not a CSS colour this page recognises. Use hex (#1d1d1f), rgb(), hsl(), oklch() or oklab(), or a common colour name";
  }
  if (kind === "length") {
    return LENGTH.test(trimmed)
      ? undefined
      : "it is not a length. Use a number with a unit, such as 0.5rem or 8px, or 0";
  }
  return undefined;
}

/**
 * Every reason the tokens of a new theme cannot work, one plain sentence each.
 * Empty when the theme can be stored. A theme may leave tokens out.
 */
export function themeProblems(tokens: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, value] of Object.entries(tokens)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      problems.push(
        `"${name}" is not allowed as a token name. Names are lower-case words joined by "-", without the leading "--".`,
      );
      continue;
    }
    if (/[;{}<>]/.test(value)) {
      problems.push(
        `The value of "${name}" holds ";", "{", "}", "<" or ">", which a theme may not use.`,
      );
      continue;
    }
    const token = BY_NAME.get(name);
    if (!token) {
      const near = nearestToken(name);
      problems.push(
        near
          ? `"${name}" is not a theme token. Did you mean "${near}"?`
          : `"${name}" is not a theme token. A theme sets only these: ${THEME_TOKENS.map((t) => t.name).join(", ")}.`,
      );
      continue;
    }
    const problem = valueProblem(token.kind, value);
    if (problem)
      problems.push(`"${name}" is a ${token.kind}, but "${value}" will not work: ${problem}.`);
  }
  return problems;
}

/** A pair of tokens the page draws one on the other, and the least contrast it needs. */
export interface ContrastPair {
  text: string;
  on: string;
  /** 4.5 for text people read; 3 for large or decorative marks. */
  least: number;
  what: string;
}

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  { text: "foreground", on: "background", least: 4.5, what: "text on the page" },
  { text: "foreground", on: "surface", least: 4.5, what: "text on the top bar" },
  { text: "foreground", on: "raised", least: 4.5, what: "text on buttons and fields" },
  { text: "foreground", on: "stage", least: 4.5, what: "text behind a take" },
  { text: "dim", on: "background", least: 4.5, what: "secondary text on the page" },
  { text: "accent-foreground", on: "accent", least: 4.5, what: "text on the accent" },
  { text: "accent", on: "background", least: 3, what: "the choice keys and focus on the page" },
  { text: "danger", on: "background", least: 3, what: "refusals on the page" },
  { text: "ok", on: "background", least: 3, what: "answered marks on the page" },
];

export interface ContrastResult extends ContrastPair {
  /** Undefined when a colour is in a form this check cannot compute. */
  ratio?: number;
}

/**
 * The contrast of every pair that matters, with the tokens a theme leaves out
 * taken from the built-in theme of its scheme.
 */
export function themeContrast(scheme: Scheme, tokens: Record<string, string>): ContrastResult[] {
  const all = { ...builtinTokens(scheme), ...tokens };
  const page = parseColour(all.background ?? "").rgba;
  return CONTRAST_PAIRS.map((pair) => {
    const text = parseColour(all[pair.text] ?? "").rgba;
    let on = parseColour(all[pair.on] ?? "").rgba;
    if (!text || !on || !page || page[3] < 1) return { ...pair };
    if (on[3] < 1) on = over(on, page);
    return { ...pair, ratio: contrastRatio(over(text, on), on) };
  });
}

/** The pairs below their least contrast, or not checkable, as plain sentences. */
export function contrastWarnings(scheme: Scheme, tokens: Record<string, string>): string[] {
  const warnings: string[] = [];
  for (const result of themeContrast(scheme, tokens)) {
    const pair = `${result.text} on ${result.on} (${result.what})`;
    if (result.ratio === undefined)
      warnings.push(`Could not check ${pair}: a colour is in a form this check cannot compute.`);
    else if (result.ratio < result.least)
      warnings.push(
        `${pair} has a contrast of ${result.ratio.toFixed(2)}:1; it needs at least ${result.least}:1 to be easy to read.`,
      );
  }
  return warnings;
}

/** The token table the docs print, as Markdown. A test keeps the docs equal to it. */
export function themeTokenTable(): string {
  const rows = THEME_TOKENS.map(
    (token) =>
      `| \`${token.name}\` | ${token.kind} | ${token.about} | \`${token.room}\` | \`${token.paper}\` |`,
  );
  return [
    "| Token | Kind | What it sets | `room` (dark) | `paper` (light) |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}
