import { ShowbyError } from "@showby/protocol";

type Present<T> = { [K in keyof T as null extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as null extends T[K] ? K : never]?: Exclude<T[K], null>;
};

/** `fields` without those that are null or undefined, so a shape leaves them out. */
export function present<T extends object>(fields: T): Present<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined),
  ) as Present<T>;
}

/**
 * Whether `text` matches `pattern`, where `*` matches any run of characters, line breaks
 * included, and every other character only itself. It only ever goes back to the last `*`, so
 * no pattern can make it backtrack exponentially, as a RegExp of many `.*` can.
 */
export function matchesPattern(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      mark = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

export function base64url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += alphabet[a >> 2]!;
    out += alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) out += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) out += alphabet[c & 63]!;
  }
  return out;
}

interface Schema<T> {
  safeParse(
    input: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

export function parse<T>(schema: Schema<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.map(String).join(".") : "input";
    return `${where}: ${issue.message}`;
  });
  throw new ShowbyError("invalid", `The request is not valid. ${lines.join("; ")}.`);
}

export function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function mimeMatches(pattern: string, mime: string): boolean {
  const p = pattern.toLowerCase();
  const m = mime.toLowerCase().split(";")[0]!.trim();
  return p.endsWith("/*") ? m.startsWith(p.slice(0, -1)) : p === m;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");

/** The words before the first colon and after it, or undefined without one. */
function sides(text: string): [string, string] | undefined {
  const at = text.indexOf(":");
  return at < 0 ? undefined : [words(text.slice(0, at)), words(text.slice(at + 1))];
}

/**
 * Whether two questions read as one comparison asked in parts: the same words on one side of a
 * colon ("Brute: weak far?", "Cannon: weak far?"), or the same words but one.
 */
export function sameShape(a: string, b: string): boolean {
  const [x, y] = [words(a).split(" "), words(b).split(" ")];
  if (x.join(" ") === y.join(" ")) return true;
  const [sa, sb] = [sides(a), sides(b)];
  if (sa && sb && sa.some((side, i) => side !== "" && side === sb[i])) return true;
  return x.length >= 4 && x.length === y.length && x.filter((w, i) => w !== y[i]).length === 1;
}
