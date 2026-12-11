// Colour maths for themes: recognise a CSS colour without a full parser, turn
// the common forms into sRGB, and measure contrast as WCAG 2 does.

export type Rgba = [number, number, number, number];

export interface ParsedColour {
  recognised: boolean;
  rgba?: Rgba;
}

export const COLOUR_NAMES: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  dimgray: "#696969",
  dimgrey: "#696969",
  darkgray: "#a9a9a9",
  darkgrey: "#a9a9a9",
  lightgray: "#d3d3d3",
  lightgrey: "#d3d3d3",
  gainsboro: "#dcdcdc",
  whitesmoke: "#f5f5f5",
  snow: "#fffafa",
  ivory: "#fffff0",
  red: "#ff0000",
  crimson: "#dc143c",
  tomato: "#ff6347",
  orange: "#ffa500",
  gold: "#ffd700",
  yellow: "#ffff00",
  green: "#008000",
  lime: "#00ff00",
  seagreen: "#2e8b57",
  teal: "#008080",
  cyan: "#00ffff",
  aqua: "#00ffff",
  blue: "#0000ff",
  navy: "#000080",
  royalblue: "#4169e1",
  dodgerblue: "#1e90ff",
  steelblue: "#4682b4",
  purple: "#800080",
  rebeccapurple: "#663399",
  indigo: "#4b0082",
  violet: "#ee82ee",
  magenta: "#ff00ff",
  fuchsia: "#ff00ff",
  pink: "#ffc0cb",
  hotpink: "#ff69b4",
  brown: "#a52a2a",
  maroon: "#800000",
  olive: "#808000",
  coral: "#ff7f50",
  salmon: "#fa8072",
  beige: "#f5f5dc",
  transparent: "#00000000",
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function hex(text: string): Rgba | undefined {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (!match) return undefined;
  let digits = match[1]!;
  if (digits.length <= 4)
    digits = digits
      .split("")
      .map((d) => d + d)
      .join("");
  const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16);
  return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) / 255 : 1];
}

function args(text: string, name: string): string[] | undefined {
  const match = new RegExp(`^${name}a?\\((.*)\\)$`, "i").exec(text);
  if (!match) return undefined;
  return match[1]!
    .replace(/\//g, " / ")
    .split(/[\s,]+/)
    .filter((part) => part !== "");
}

function amount(part: string | undefined, whole: number): number | undefined {
  if (part === undefined || part === "none") return part === "none" ? 0 : undefined;
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(%)?$/.exec(part);
  if (!match) return undefined;
  const value = Number(match[1]);
  return match[2] ? (value / 100) * whole : value;
}

/** The alpha after `at` channels, 1 when there is none, undefined when anything else follows. */
function alpha(parts: string[], at: number): number | undefined {
  const slash = parts[at] === "/" ? at + 1 : at;
  if (parts[slash] === undefined) return slash === at ? 1 : undefined;
  if (parts.length > slash + 1) return undefined;
  return amount(parts[slash], 1);
}

function hue(part: string | undefined): number | undefined {
  if (part === undefined) return undefined;
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(deg|turn|rad|grad)?$/.exec(part);
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = match[2];
  const degrees =
    unit === "turn"
      ? value * 360
      : unit === "rad"
        ? (value * 180) / Math.PI
        : unit === "grad"
          ? value * 0.9
          : value;
  return ((degrees % 360) + 360) % 360;
}

function rgb(text: string): Rgba | undefined {
  const parts = args(text, "rgb");
  if (!parts) return undefined;
  const [r, g, b] = [0, 1, 2].map((i) => amount(parts[i], 255));
  const a = alpha(parts, 3);
  if (r === undefined || g === undefined || b === undefined || a === undefined) return undefined;
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(a, 0, 1)];
}

function hsl(text: string): Rgba | undefined {
  const parts = args(text, "hsl");
  if (!parts) return undefined;
  const h = hue(parts[0]);
  const s = amount(parts[1], 1);
  const l = amount(parts[2], 1);
  const a = alpha(parts, 3);
  if (h === undefined || s === undefined || l === undefined || a === undefined) return undefined;
  // Unitless saturation and lightness are percentages too.
  const sat = clamp(parts[1]!.endsWith("%") ? s : s / 100, 0, 1);
  const light = clamp(parts[2]!.endsWith("%") ? l : l / 100, 0, 1);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = sat * Math.min(light, 1 - light);
    return 255 * (light - c * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4), clamp(a, 0, 1)];
}

/** OKLab to sRGB, with the matrices published alongside OKLab. */
function fromOklab(L: number, a: number, b: number, alphaValue: number): Rgba {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgbLinear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const gamma = (c: number) =>
    255 * clamp(c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055, 0, 1);
  return [
    gamma(rgbLinear[0]!),
    gamma(rgbLinear[1]!),
    gamma(rgbLinear[2]!),
    clamp(alphaValue, 0, 1),
  ];
}

function oklab(text: string): Rgba | undefined {
  const parts = args(text, "oklab");
  if (!parts) return undefined;
  const L = amount(parts[0], 1);
  const a = amount(parts[1], 0.4);
  const b = amount(parts[2], 0.4);
  const al = alpha(parts, 3);
  if (L === undefined || a === undefined || b === undefined || al === undefined) return undefined;
  return fromOklab(L, a, b, al);
}

function oklch(text: string): Rgba | undefined {
  const parts = args(text, "oklch");
  if (!parts) return undefined;
  const L = amount(parts[0], 1);
  const C = amount(parts[1], 0.4);
  const h = hue(parts[2]);
  const al = alpha(parts, 3);
  if (L === undefined || C === undefined || h === undefined || al === undefined) return undefined;
  const radians = (h * Math.PI) / 180;
  return fromOklab(L, C * Math.cos(radians), C * Math.sin(radians), al);
}

/** `text` split at its commas outside brackets, each part trimmed. */
function topLevel(text: string): string[] {
  const out = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) out.push("");
    else out[out.length - 1] += char;
  }
  return out.map((part) => part.trim());
}

const COLOR_SPACES = [
  "srgb",
  "srgb-linear",
  "display-p3",
  "a98-rgb",
  "prophoto-rgb",
  "rec2020",
  "xyz",
  "xyz-d50",
  "xyz-d65",
];

/** A colour from `percent` and a colour in either order, as color-mix takes it. */
function mixPart(part: string): boolean {
  const match = /^(?:(\S+%)\s+)?(.+?)(?:\s+(\S+%))?$/.exec(part);
  if (!match || (match[1] && match[3])) return false;
  const percent = match[1] ?? match[3];
  if (percent !== undefined && amount(percent, 1) === undefined) return false;
  return parseColour(match[2]!).recognised;
}

/** Functions recognised but not computed: their arguments must have the shape CSS takes. */
function uncomputed(text: string): boolean {
  const match = /^(lab|lch|hwb|color|color-mix|light-dark)\((.*)\)$/.exec(text);
  if (!match) return false;
  const [, name, inside] = match as unknown as [string, string, string];
  if (name === "light-dark") {
    const sides = topLevel(inside);
    return sides.length === 2 && sides.every((side) => parseColour(side).recognised);
  }
  if (name === "color-mix") {
    const [method, ...colours] = topLevel(inside);
    const space = /^in\s+[a-z0-9-]+(\s+(shorter|longer|increasing|decreasing)\s+hue)?$/;
    return space.test(method ?? "") && colours.length === 2 && colours.every(mixPart);
  }
  // These take no commas: lab, lch, hwb and color() have only the space-separated form.
  const parts = inside.includes(",") ? undefined : args(text, name);
  if (!parts) return false;
  const channels = name === "color" ? parts.slice(1) : parts;
  if (name === "color" && !COLOR_SPACES.includes(parts[0] ?? "")) return false;
  const isHue = (i: number) => (name === "hwb" && i === 0) || (name === "lch" && i === 2);
  for (let i = 0; i < 3; i++) {
    const part = channels[i];
    const ok = isHue(i)
      ? part === "none" || hue(part) !== undefined
      : amount(part, 1) !== undefined;
    if (!ok) return false;
  }
  // Their alpha always follows a slash.
  return channels.length === 3 || (channels[3] === "/" && alpha(channels, 3) !== undefined);
}

export function parseColour(value: string): ParsedColour {
  const text = value.trim().toLowerCase();
  const named = COLOUR_NAMES[text];
  const computed = hex(named ?? text) ?? rgb(text) ?? hsl(text) ?? oklab(text) ?? oklch(text);
  if (computed) return { recognised: true, rgba: computed };
  if (text === "currentcolor" || uncomputed(text)) return { recognised: true };
  return { recognised: false };
}

export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [
    top[0] * a + bottom[0] * (1 - a),
    top[1] * a + bottom[1] * (1 - a),
    top[2] * a + bottom[2] * (1 - a),
    1,
  ];
}

function linear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance, as WCAG 2 defines it. */
export function luminance([r, g, b]: Rgba): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The WCAG 2 contrast ratio of two opaque colours, from 1 to 21. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
