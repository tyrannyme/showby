// Themes (T1, T2): a theme is a set of CSS custom properties. The built-in
// themes live in styles.css; a custom theme's tokens are set inline on :root,
// and whatever it leaves out falls back to the built-in theme of its scheme.
import type { Settings, Theme } from "@showby/protocol";

/** Every token a theme may set, without the leading "--". See THEMES.md. */
export const THEME_TOKENS = [
  "background",
  "foreground",
  "surface",
  "raised",
  "stage",
  "line",
  "dim",
  "accent",
  "accent-foreground",
  "danger",
  "ok",
  "type-ui",
  "type-mono",
  "radius",
  "space",
] as const;
export type ThemeToken = (typeof THEME_TOKENS)[number];

export const BUILTIN_THEMES: Theme[] = [
  { id: "room", name: "Room", scheme: "dark", tokens: {}, builtin: true },
  { id: "paper", name: "Paper", scheme: "light", tokens: {}, builtin: true },
];

const KNOWN = new Set<string>(THEME_TOKENS);

/**
 * The tokens of a theme that the page uses, with safe values. Unknown names are
 * dropped, and so are values that could break out of a declaration.
 */
export function themeProperties(tokens: Record<string, string>): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const [raw, value] of Object.entries(tokens)) {
    const name = raw.replace(/^--/, "").trim();
    const clean = String(value).trim();
    if (!KNOWN.has(name) || clean === "" || /[;{}<>]/.test(clean)) continue;
    properties[`--${name}`] = clean;
  }
  return properties;
}

export type Scheme = "light" | "dark";

/** Which theme is in force, given the settings and the system's preference. */
export function activeTheme(
  settings: Settings["theme"],
  themes: Theme[],
  systemPrefersDark: boolean,
): Theme {
  const scheme: Scheme =
    settings.follow === "system" ? (systemPrefersDark ? "dark" : "light") : settings.follow;
  const wanted = scheme === "dark" ? settings.dark : settings.light;
  const builtin = BUILTIN_THEMES.find((theme) => theme.scheme === scheme)!;
  return themes.find((theme) => theme.id === wanted) ?? builtin;
}

/** The minimum of the DOM that applying a theme touches, so tests need no browser. */
export interface ThemeRoot {
  dataset: Record<string, string | undefined>;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): string };
}

/** Set the theme on the root element, clearing whatever the last theme set. */
export function applyTheme(root: ThemeRoot, theme: Theme) {
  root.dataset.scheme = theme.scheme;
  root.dataset.theme = theme.id;
  const properties = theme.builtin ? {} : themeProperties(theme.tokens);
  for (const name of THEME_TOKENS) {
    const value = properties[`--${name}`];
    if (value === undefined) root.style.removeProperty(`--${name}`);
    else root.style.setProperty(`--${name}`, value);
  }
}

/**
 * Read a theme the person pasted or uploaded: a Theme as JSON, a bare JSON
 * object of tokens, or CSS custom properties such as `--background: #111;`.
 */
export function parseThemeText(text: string): {
  tokens: Record<string, string>;
  name?: string;
  id?: string;
  scheme?: Scheme;
} {
  const trimmed = text.trim();
  if (looksLikeJson(trimmed)) {
    const data = JSON.parse(trimmed) as Record<string, unknown>;
    const source =
      data.tokens && typeof data.tokens === "object"
        ? (data.tokens as Record<string, unknown>)
        : data;
    const tokens: Record<string, string> = {};
    for (const [name, value] of Object.entries(source)) {
      if (typeof value === "string") tokens[name.replace(/^--/, "")] = value;
    }
    return {
      tokens,
      name: typeof data.name === "string" ? data.name : undefined,
      id: typeof data.id === "string" ? data.id : undefined,
      scheme: data.scheme === "light" || data.scheme === "dark" ? data.scheme : undefined,
    };
  }
  return { tokens: parseCss(trimmed) };
}

function looksLikeJson(text: string) {
  if (!text.startsWith("{")) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function parseCss(text: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of withoutComments.matchAll(/--([a-zA-Z0-9-]+)\s*:\s*([^;}]+)/g)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

/** Guess whether a background colour is dark, for a theme pasted without a scheme. */
export function guessScheme(tokens: Record<string, string>): Scheme {
  const hex = tokens.background?.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (!hex) return "dark";
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 128 ? "dark" : "light";
}

/** A theme id from a name: lower case, digits and dashes. */
export function themeId(name: string): string {
  const id = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return /^[a-z0-9]/.test(id) ? id : `theme-${id}`.replace(/-+$/, "");
}
