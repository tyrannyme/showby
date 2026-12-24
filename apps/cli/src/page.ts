// A page that loads files from beside it, made to open on its own: Showby sends one file, so each
// picture, style, script, font, clip or sound it names is written into a copy of the page.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { line, type Out } from "./context.ts";
import { count } from "./print.ts";

/** Larger files are left out: a page holding one loads slowly, and all at once. */
const MAX_BYTES = 20 * 1024 ** 2;

/** What a page shows or runs. Nothing else on the disk is ever put in one. */
const PACKED = /^(image|audio|video|font)\/|^text\/css|^text\/javascript|^application\/javascript/;

const TAG = String.raw`(?:"[^"]*"|'[^']*'|[^"'>])*>`;
const PARTS = new RegExp(
  [
    String.raw`<!--[\s\S]*?-->`,
    String.raw`(<script\b${TAG})([\s\S]*?)(?=</script)`,
    String.raw`(<style\b${TAG})([\s\S]*?)(?=</style)`,
    String.raw`<[a-z]${TAG}`,
  ].join("|"),
  "gi",
);
const URLS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi;
const attribute = (names: string) =>
  new RegExp(String.raw`(\s(?:${names})\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`, "gi");
const SOURCE = attribute("src|poster");
const LINKED = attribute("href|xlink:href");
const STYLED = attribute("style");

export interface PackedPage {
  html: string;
  packed: string[];
  missing: string[];
  tooBig: string[];
}

export function packPage(path: string): PackedPage {
  const packed = new Set<string>();
  const missing = new Set<string>();
  const tooBig = new Set<string>();

  /** The file as a data: address, or undefined to leave the reference as it is. */
  function pack(reference: string, dir: string, within: string[] = []): string | undefined {
    // Another site, a place in the page, or an address already whole. A root path has no file here.
    if (/^([a-z][a-z0-9+.-]*:|[/#?]|$)/i.test(reference)) return undefined;
    const [name] = reference.split(/[?#]/) as [string];
    let file = resolve(dir, name);
    try {
      file = resolve(dir, decodeURIComponent(name));
    } catch {
      // A name with a bare % in it.
    }
    const type = Bun.file(file).type;
    if (!PACKED.test(type) || within.includes(file)) return undefined;
    let bytes: Buffer;
    try {
      if (statSync(file).size > MAX_BYTES) {
        tooBig.add(name);
        return undefined;
      }
      bytes = readFileSync(file);
    } catch {
      missing.add(name);
      return undefined;
    }
    packed.add(name);
    if (type.startsWith("text/css"))
      bytes = Buffer.from(styles(bytes.toString("utf8"), dirname(file), [...within, file]));
    return `data:${type.replace(/\s/g, "")};base64,${bytes.toString("base64")}`;
  }

  const styles = (css: string, dir: string, within?: string[]) =>
    css.replace(URLS, (whole, a?: string, b?: string, c?: string) => {
      const data = pack(a ?? b ?? c ?? "", dir, within);
      return data ? `url("${data}")` : whole;
    });

  const here = dirname(path);
  const packInto = (tag: string, names: RegExp) =>
    tag.replace(names, (whole, start: string, a?: string, b?: string, c?: string) => {
      const data = pack((a ?? b ?? c ?? "").trim(), here);
      return data ? `${start}"${data}"` : whole;
    });
  function tag(text: string): string {
    let out = packInto(text, SOURCE);
    // A link the person follows stays a link.
    if (/^<(link|image|use)\b/i.test(text) && !/\brel\s*=\s*["']?manifest/i.test(text))
      out = packInto(out, LINKED);
    return out.replace(STYLED, (whole, start: string, a?: string, b?: string) => {
      const css = a ?? b;
      if (css === undefined || !css.includes("url(")) return whole;
      return `${start}"${styles(css.replaceAll("&quot;", '"'), here).replaceAll('"', "&quot;")}"`;
    });
  }

  const html = readFileSync(path, "utf8").replace(
    PARTS,
    (whole, script?: string, code?: string, style?: string, css?: string) => {
      if (whole.startsWith("<!--")) return whole;
      if (script !== undefined) return tag(script) + code;
      if (style !== undefined) return style + styles(css ?? "", here);
      return tag(whole);
    },
  );
  return { html, packed: [...packed], missing: [...missing], tooBig: [...tooBig] };
}

/** The paths to upload, each page that needs it as a packed copy. `done` removes the copies. */
export async function readyPages(
  paths: string[],
  err: Out,
): Promise<{ paths: string[]; done: () => void }> {
  const made: string[] = [];
  const out: string[] = [];
  for (const path of paths) {
    if (!Bun.file(path).type.startsWith("text/html")) {
      out.push(path);
      continue;
    }
    const name = basename(path);
    const { html, packed, missing, tooBig } = packPage(path);
    if (missing.length > 0)
      line(
        err,
        `warning: ${name} loads ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not there, so the person sees the page without ${missing.length === 1 ? "it" : "them"}.`,
      );
    if (tooBig.length > 0)
      line(
        err,
        `warning: ${name} loads ${tooBig.join(", ")}, over ${MAX_BYTES / 1024 ** 2} MB, so the person sees the page without ${tooBig.length === 1 ? "it" : "them"}. Make it smaller, or send it as a file of the ask.`,
      );
    if (packed.length === 0) {
      out.push(path);
      continue;
    }
    const dir = mkdtempSync(join(tmpdir(), "showby-page-"));
    made.push(dir);
    const copy = join(dir, name);
    await Bun.write(copy, html);
    line(
      err,
      `Packed ${count(packed.length, "file")} into ${name}, so it opens on its own: ${packed.join(", ")}`,
    );
    out.push(copy);
  }
  return {
    paths: out,
    done: () => {
      for (const dir of made) rmSync(dir, { recursive: true, force: true });
    },
  };
}
