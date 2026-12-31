// A page that loads files from beside it. They go along as files of their own, so the browser
// fetches each when the page wants it: what the tags and styles name, and what the scripts name in
// so many words. For a folder, everything in it goes along.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { PAGE_MAX_PARTS } from "@showby/protocol";
import { EXIT, Exit, line, type Out } from "./context.ts";
import { count, sizeWords } from "./print.ts";

/** What a tag or a style shows or runs. Nothing else on the disk is ever taken along for one. */
const SHOWN = /^(image|audio|video|font)\/|^text\/css|^text\/javascript|^application\/javascript/;
/** What a script may load besides, by its extension: data and models. Never a key or a config. */
const LOADED = new Set(
  "json wasm glb gltf bin obj mtl txt csv xml atlas fnt vtt srt ktx2 basis hdr exr glsl vert frag wgsl".split(
    " ",
  ),
);
/** A page past this is slow on an ordinary line, so the agent hears what in it is heavy. */
export const HEAVY_PAGE = 5 * 1024 ** 2;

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
const URLS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
const attribute = (names: string) =>
  new RegExp(String.raw`\s(?:${names})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))`, "gi");
const SOURCE = attribute("src|poster");
const SOURCES = attribute("srcset|imagesrcset");
const LINKED = attribute("href|xlink:href");
const STYLED = attribute("style");
const HANDLER = attribute("on[a-z]+");
// A string in a script, or a template up to its first ${.
// Consume empty strings too, or their closing quote starts a match in the code that follows.
const STRING = /"([^"\\\n]{0,300})"|'([^'\\\n]{0,300})'|`([^`\\\n$]{0,300})(`|\$\{)/g;

export interface PageFiles {
  /** What to call the page when a folder was sent. */
  name?: string;
  /** The page's own path, and each other file's, from the folder that holds them all. */
  entry: string;
  files: { path: string; file: string }[];
  missing: string[];
  /** Addresses from the site's root, such as "/app.js": a page in Showby has no root. */
  rooted: string[];
  /** Browser storage mentioned by the page's scripts. */
  storage: string[];
}

const typeOf = (file: string) => Bun.file(file).type;
const isScript = (file: string) => /javascript/.test(typeOf(file));
const isStyle = (file: string) => typeOf(file).startsWith("text/css");
// A guessed path can cross a regular file, a link loop or an unreadable directory.
function stat(file: string) {
  try {
    return statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}
const isFile = (file: string) => stat(file)?.isFile() ?? false;
const isFolder = (file: string) => stat(file)?.isDirectory() ?? false;
const found = (match: RegExpMatchArray) => match.slice(1).find((each) => each !== undefined) ?? "";
/** Hidden files and installed packages are never part of a page. */
const isPrivate = (path: string) =>
  path.split(/[/\\]/).some((name) => name === "node_modules" || /^\.[^.]/.test(name));

function noteStorage(code: string, used: Set<string>) {
  for (const name of ["localStorage", "sessionStorage", "indexedDB", "cookieStore"]) {
    if (new RegExp(`\\b${name}\\b`).test(code)) used.add(name);
  }
  if (/\bdocument\s*(?:\??\.\s*cookie\b|\[\s*["']cookie["']\s*\])/.test(code))
    used.add("document.cookie");
}

/** Everything the page asks for, followed through its styles and scripts. */
export function pageFiles(page: string): PageFiles {
  const files = new Set<string>();
  const missing = new Set<string>();
  const rooted = new Set<string>();
  const storage = new Set<string>();
  const here = dirname(page);

  function take(file: string) {
    if (file === page || files.has(file)) return;
    files.add(file);
    if (isStyle(file)) style(readFileSync(file, "utf8"), dirname(file));
    if (isScript(file)) script(readFileSync(file, "utf8"), dirname(file));
  }

  /** An address a tag or a style names, which the page cannot do without. */
  function named(reference: string, dir: string) {
    const [name] = reference.trim().split(/[?#]/) as [string];
    if (/^\/[^/]/.test(name) && SHOWN.test(typeOf(name))) return void rooted.add(name);
    // Another site, a place in the page, or an address already whole.
    if (/^([a-z][a-z0-9+.-]*:|\/|$)/i.test(name)) return;
    const file = resolve(dir, decoded(name));
    if (!SHOWN.test(typeOf(file)) || isPrivate(name)) return;
    if (isFile(file)) take(file);
    else missing.add(name);
  }

  const style = (css: string, dir: string) => {
    for (const match of css.matchAll(URLS)) named(found(match), dir);
  };

  /** A script loads what it names in a string, from the page's folder or, for a module, its own.
   * A folder it names ("art/" + name) comes whole. Only what is there, and inside the page's folder. */
  function script(code: string, dir: string) {
    noteStorage(code, storage);
    for (const match of code.matchAll(STRING)) {
      const open = match[4] === "${";
      const [name] = (match[1] ?? match[2] ?? match[3] ?? "").split(/[?#]/) as [string];
      if (!/[./]/.test(name) || /^([a-z][a-z0-9+.-]*:|\/)|[<>|*\s]{2}/i.test(name)) continue;
      const path = decoded(name);
      if (
        /[{};\r\n]/.test(path) ||
        path.split(/[/\\]/).some((part) => Buffer.byteLength(part) > 255)
      )
        continue;
      for (const from of new Set([here, dir])) {
        const file = resolve(from, path);
        const inside = relative(here, file);
        if (inside === "" || inside.startsWith("..") || resolve(inside) === inside) continue;
        if (isPrivate(inside)) continue;
        if (isFile(file)) {
          if (SHOWN.test(typeOf(file)) || LOADED.has(extname(file).slice(1).toLowerCase()))
            take(file);
          continue;
        }
        const folder = name.endsWith("/") ? file : open ? dirname(file) : undefined;
        if (!folder || folder === here || !isFolder(folder)) continue;
        for (const each of readdirSync(folder)) {
          const one = join(folder, each);
          if (isPrivate(each) || !isFile(one)) continue;
          if (SHOWN.test(typeOf(one)) || LOADED.has(extname(one).slice(1).toLowerCase())) take(one);
        }
      }
    }
  }

  function tag(text: string) {
    for (const match of text.matchAll(HANDLER)) noteStorage(found(match), storage);
    for (const match of text.matchAll(SOURCE)) named(found(match), here);
    for (const match of text.matchAll(SOURCES))
      for (const each of found(match).split(",")) named(each.trim().split(/\s+/)[0] ?? "", here);
    // A link the person follows stays a link.
    if (/^<(link|image|use)\b/i.test(text) && !/\brel\s*=\s*["']?manifest/i.test(text))
      for (const match of text.matchAll(LINKED)) named(found(match), here);
    for (const match of text.matchAll(STYLED)) style(found(match).replaceAll("&quot;", '"'), here);
  }

  for (const [whole, opening, code, styled, css] of readFileSync(page, "utf8").matchAll(PARTS)) {
    if (whole.startsWith("<!--")) continue;
    if (opening !== undefined) {
      tag(opening);
      script(code ?? "", here);
    } else if (styled !== undefined) style(css ?? "", here);
    else tag(whole);
  }
  return {
    ...placed(page, [...files]),
    missing: [...missing],
    rooted: [...rooted],
    storage: [...storage],
  };
}

/** Everything in a folder with an index.html, but hidden files and installed packages. */
export function folderFiles(folder: string): PageFiles {
  const page = join(folder, "index.html");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (isPrivate(entry.name) || path === page) continue;
      if (isFolder(path)) {
        // A link out of the folder is not followed, so it can never circle or bring in a disk.
        if (!entry.isSymbolicLink()) walk(path);
      } else if (isFile(path)) files.push(path);
      if (files.length > PAGE_MAX_PARTS) throw tooMany(folder);
    }
  };
  walk(folder);
  const asked = pageFiles(page);
  // A folder can also load scripts by a name assembled at run time.
  const scanned = new Set(asked.files.map(({ file }) => file));
  const storage = new Set(asked.storage);
  for (const file of files)
    if (!scanned.has(file) && isScript(file)) noteStorage(readFileSync(file, "utf8"), storage);
  return {
    ...placed(page, files),
    name: `${basename(folder)}.html`,
    missing: asked.missing,
    rooted: asked.rooted,
    storage: [...storage],
  };
}

const tooMany = (name: string) =>
  new Exit(
    EXIT.refused,
    `${name} brings over ${PAGE_MAX_PARTS} files, the most one page may. Send a built copy with only what the page loads.`,
  );

/** The paths from the deepest folder that holds the page and all its files. */
function placed(page: string, files: string[]): Pick<PageFiles, "entry" | "files"> {
  let root = dirname(page);
  while (files.some((file) => !file.startsWith(root.endsWith(sep) ? root : root + sep)))
    root = dirname(root);
  const from = (file: string) => relative(root, file).split(sep).join("/");
  return { entry: from(page), files: files.map((file) => ({ path: from(file), file })) };
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // a name with a bare % in it
  }
}

/** Each page with what it brings, by its place among `paths`, telling the agent what it should know. */
export function readyPages(paths: string[], err: Out): Map<number, PageFiles> {
  const pages = new Map<number, PageFiles>();
  for (const [index, path] of paths.entries()) {
    const folder = isFolder(path);
    if (!folder && !typeOf(path).startsWith("text/html")) continue;
    const page = folder ? folderFiles(path) : pageFiles(path);
    const name = basename(path);
    const { files, missing, rooted } = page;
    if (files.length > PAGE_MAX_PARTS) throw tooMany(name);
    const them = (list: string[]) => (list.length === 1 ? "it" : "them");
    if (missing.length > 0)
      line(
        err,
        `warning: ${name} loads ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not there, so the person sees the page without ${them(missing)}.`,
      );
    if (rooted.length > 0)
      line(
        err,
        `warning: ${name} loads ${rooted.join(", ")} from the site's root, which a page here does not have, so the person sees the page without ${them(rooted)}. Name ${them(rooted)} from the page's own folder, as in "${rooted[0]!.slice(1)}" (Vite: base: "./").`,
      );
    pages.set(index, page);
    if (page.storage.length)
      line(
        err,
        `warning: ${name} mentions ${page.storage.join(", ")}. Pages in Showby have no saved storage. Wrap reads and writes in try/catch and fall back to in-memory defaults.${page.storage.includes("indexedDB") ? " Handle IndexedDB request errors too." : ""}`,
      );
    if (files.length > 0) {
      line(
        err,
        `${name} brings ${count(files.length, "file")}: ${files.map((file) => file.path).join(", ")}`,
      );
    }
    const heavy = heavyWords(name, folder ? join(path, "index.html") : path, page);
    if (heavy) line(err, heavy);
  }
  return pages;
}

/** What makes a heavy page heavy, and what to do about it. */
export function heavyWords(name: string, path: string, page: PageFiles): string | undefined {
  const html = Bun.file(path).size;
  const all = page.files.map((file) => ({ name: file.path, size: Bun.file(file.file).size }));
  const total = all.reduce((sum, file) => sum + file.size, html);
  if (total < HEAVY_PAGE) return undefined;
  if (html >= HEAVY_PAGE)
    return `warning: ${name} is ${sizeWords(html)} in one file, so a visitor may wait for all of it before seeing anything. Keep its pictures, clips and sounds as files beside it (src="art/cat.webp") instead of writing them into it: showby sends them along, and each loads when the page wants it.`;
  const heaviest = all.toSorted((a, b) => b.size - a.size).slice(0, 3);
  const listed = heaviest.map((file) => `${file.name} (${sizeWords(file.size)})`).join(", ");
  return `warning: ${name} is ${sizeWords(total)} with its files, which is slow on an ordinary line. Heaviest: ${listed}. Give a clip that is not seen at once preload="none" and a poster, and make big pictures smaller.`;
}

/** Whether a folder can be sent as a page. */
export const isPageFolder = (path: string) =>
  isFolder(path) && existsSync(join(path, "index.html"));
