// Builds the site into site/dist: the page with its
// setup steps rendered from SETUP.md, the captures, the theme guide, and the files agents and
// installers fetch, each copied from its one source in the repository.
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
const setup = readFileSync(setupPath, "utf8");

/**
 * The setup guide as HTML for the page: its title dropped, its headings one
 * level down, and its links into the repository sent to GitHub, since the
 * site holds only this page.
 */
const renderSetup = (markdown: string) =>
  Bun.markdown
    .html(markdown)
    .replace(/<h1[^>]*>[\s\S]*?<\/h1>\s*/, "")
    .replace(/<(\/?)h([1-5])\b/g, (_, slash: string, level: string) => `<${slash}h${+level + 1}`)
    .replace(/href="(?![a-z]+:|#|\/)([^"]+)"/g, (_, path: string) => {
      return `href="https://github.com/tyrannyme/showby/blob/main/${path.replace(/^\.\//, "")}"`;
    })
    .trim();

const version = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 10);
/** A capture's address, with its content hash. */
const capture = (file: string) => `/captures/${file}?v=${version(join(shots, file))}`;

/** Width and height of a capture's PNG, which is at half size, from its header. */
function half(name: string): { width: number; height: number } {
  const bytes = readFileSync(join(shots, `${name}.png`));
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
const srcset = (name: string) =>
  `${capture(`${name}-half.webp`)} ${half(name).width}w, ${capture(`${name}.webp`)} ${half(name).width * 2}w`;

/**
 * Turns each `<img data-capture="name" …>` into a picture: WebP at half and
 * full size, and the half-size PNG for browsers without WebP. With
 * `data-narrow="other"`, screens up to 600 px wide get that capture instead.
 */
const pictures = (html: string) =>
  html.replace(/<img\s+data-capture="([^"]+)"([\s\S]*?)\/>/g, (_, name: string, rest: string) => {
    const sizes = /sizes="([^"]*)"/.exec(rest)?.[1] ?? "100vw";
    const narrow = /data-narrow="([^"]*)"/.exec(rest)?.[1];
    const attributes = rest.replace(/\s*data-narrow="[^"]*"/, "").trimEnd();
    const phone = narrow
      ? `<source media="(max-width: 600px)" type="image/webp" srcset="${srcset(narrow)}" sizes="calc(100vw - 32px)" />`
      : "";
    return (
      `<picture>${phone}<source type="image/webp" srcset="${srcset(name)}" sizes="${sizes}" />` +
      `<img src="${capture(`${name}.png`)}" width="${half(name).width}" height="${half(name).height}"` +
      `${attributes} decoding="async" /></picture>`
    );
  });

rmSync(dist, { recursive: true, force: true });
// The styles are a file of their own, not inlined, so that a fetcher that
// strips tags without dropping <style> still meets the setup pointer first.
const page = pictures(
  readFileSync(join(src, "index.html"), "utf8")
    .replace("{{STYLE_VERSION}}", version(join(src, "style.css")))
    .replace("<!--{{SETUP}}-->", () => renderSetup(setup)),
).replace(/\{\{capture:([^}]+)\}\}/g, (_, file: string) => capture(file));
await Bun.write(join(dist, "index.html"), page);
await Bun.write(join(dist, "setup.md"), setup);

/** Served path → source file, for everything else. */
const files: Record<string, string> = {
  ...FROM_APP,
  "style.css": join(src, "style.css"),
  // The guide an agent follows when the person asks for a new look.
  "themes.md": join(root, "docs", "themes.md"),
  "og.png": join(shots, "og.png"),
};
for (const file of ["llms.txt", "robots.txt", "sitemap.xml", "_headers", "404.html"]) {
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
const recordings = new Set(page.match(/(?<=\/captures\/)hero-[\w-]+\.(?:webm|mp4|webp)/g));
if (recordings.size) {
  console.log(
    `recordings: ${[...recordings].map((file) => `${file} ${kb(size(`captures/${file}`))}`).join(", ")}`,
  );
}
