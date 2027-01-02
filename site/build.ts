// Builds the site into site/dist: the page, its captures, the theme guide, and the files agents
// and installers fetch, each copied from its one source in the repository.
//
//   bun run site/build.ts
//
// SHOWBY_SETUP_MD names another file to use in place of SETUP.md.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { FROM_APP, root } from "./assets.ts";

const src = join(import.meta.dir, "src");
const shots = join(src, "captures");
const dist = join(import.meta.dir, "dist");

const setupPath = process.env.SHOWBY_SETUP_MD || join(root, "SETUP.md");
if (!existsSync(setupPath)) {
  throw new Error(
    `There is no setup guide at ${setupPath}. Write SETUP.md at the repository root, or name another file with SHOWBY_SETUP_MD.`,
  );
}
const version = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 10);
/** A capture's address, with its content hash. */
const capture = (file: string) => `/captures/${file}?v=${version(join(shots, file))}`;

/** Width and height of a capture, from the header of its (lossy, opaque) WebP. */
function dimensions(file: string): { width: number; height: number } {
  const bytes = readFileSync(join(shots, file));
  if (bytes.toString("latin1", 12, 16) !== "VP8 ") throw new Error(`${file} is not a plain WebP.`);
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}
const srcset = (name: string) =>
  [`${name}-half.webp`, `${name}.webp`]
    .map((file) => `${capture(file)} ${dimensions(file).width}w`)
    .join(", ");

/**
 * Turns each `<img data-capture="name" …>` into a picture at half and full size.
 * With `data-narrow="other"`, screens up to 600 px wide get that capture instead.
 */
const pictures = (html: string) =>
  html.replace(/<img\s+data-capture="([^"]+)"([\s\S]*?)\/>/g, (_, name: string, rest: string) => {
    const narrow = /data-narrow="([^"]*)"/.exec(rest)?.[1];
    const attributes = rest.replace(/\s*data-narrow="[^"]*"/, "").trimEnd();
    const { width, height } = dimensions(`${name}-half.webp`);
    const img =
      `<img src="${capture(`${name}-half.webp`)}" srcset="${srcset(name)}" ` +
      `width="${width}" height="${height}"${attributes} decoding="async" />`;
    if (!narrow) return img;
    const phone = dimensions(`${narrow}-half.webp`);
    return (
      `<picture><source media="(max-width: 600px)" srcset="${srcset(narrow)}" sizes="100vw" ` +
      `width="${phone.width}" height="${phone.height}" />${img}</picture>`
    );
  });

rmSync(dist, { recursive: true, force: true });
// The styles are a file of their own, not inlined, so that a fetcher that
// strips tags without dropping <style> still meets the setup pointer first.
const page = pictures(
  readFileSync(join(src, "index.html"), "utf8").replace(
    "{{STYLE_VERSION}}",
    version(join(src, "style.css")),
  ),
);
await Bun.write(join(dist, "index.html"), page);
copyFileSync(setupPath, join(dist, "setup.md"));

/** Served path → source file, for everything else. */
const files: Record<string, string> = {
  ...FROM_APP,
  "style.css": join(src, "style.css"),
  // The guide an agent follows when the person asks for a new look.
  "themes.md": join(root, "docs", "themes.md"),
  "og.png": join(shots, "og.png"),
};
for (const file of [
  "llms.txt",
  "robots.txt",
  "sitemap.xml",
  "_headers",
  "404.html",
  // The key for IndexNow, which tells search engines about a change. It has to be public.
  "f5ea0d8feb0d052cefcb58d5454287a6.txt",
]) {
  files[file] = join(src, file);
}
for (const file of readdirSync(shots))
  if (file !== "og.png") files[`captures/${file}`] = join(shots, file);
for (const [to, from] of Object.entries(files)) {
  mkdirSync(dirname(join(dist, to)), { recursive: true });
  copyFileSync(from, join(dist, to));
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const size = (path: string) => Bun.file(join(dist, path)).size;
const fonts = Object.keys(FROM_APP).filter((path) => path.startsWith("fonts/"));
console.log(
  `site built in ${dist}: page ${kb(Buffer.byteLength(page))}, styles ${kb(size("style.css"))}, fonts ${kb(fonts.reduce((sum, path) => sum + size(path), 0))}, setup from ${setupPath === join(root, "SETUP.md") ? "SETUP.md" : setupPath}`,
);
