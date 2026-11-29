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

const here = import.meta.dir;
const src = join(here, "src");
const dist = join(here, "dist");
const REPO = "https://github.com/tyrannyme/showby/blob/main/";

const setupPath = process.env.SHOWBY_SETUP_MD || join(root, "SETUP.md");
if (!existsSync(setupPath)) {
  throw new Error(
    `There is no setup guide at ${setupPath}. Write SETUP.md at the repository root, or name another file with SHOWBY_SETUP_MD.`,
  );
}
const setup = readFileSync(setupPath, "utf8");

/** The setup guide as HTML for the page: its title dropped, its headings one level down. */
function renderSetup(markdown: string): string {
  let html = Bun.markdown.html(markdown);
  html = html.replace(/<h1[^>]*>[\s\S]*?<\/h1>\s*/, "");
  html = html.replace(/<(\/?)h([1-5])\b/g, (_, slash: string, level: string) => {
    return `<${slash}h${Number(level) + 1}`;
  });
  // Links into the repository go to GitHub, since the site holds only this page.
  html = html.replace(/href="(?![a-z]+:|#|\/)([^"]+)"/g, (_, path: string) => {
    return `href="${REPO}${path.replace(/^\.\//, "")}"`;
  });
  return html.trim();
}

/** Width and height of a PNG, from its header. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const version = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 10);

/**
 * Turns each `<img data-capture="name" …>` into a picture: WebP at half and
 * full size, and the half-size PNG for browsers without WebP. With
 * `data-narrow="other"`, screens up to 600 px wide get that capture instead.
 */
function captures(html: string): string {
  const dir = join(src, "captures");
  const url = (file: string) => `/captures/${file}?v=${version(join(dir, file))}`;
  const srcset = (name: string) => {
    const half = pngSize(join(dir, `${name}.png`));
    return `${url(`${name}-half.webp`)} ${half.width}w, ${url(`${name}.webp`)} ${half.width * 2}w`;
  };
  return html.replace(/<img\s+data-capture="([^"]+)"([\s\S]*?)\/>/g, (_, name: string, rest) => {
    const half = pngSize(join(dir, `${name}.png`));
    const sizes = /sizes="([^"]*)"/.exec(rest)?.[1] ?? "100vw";
    const narrow = /data-narrow="([^"]*)"/.exec(rest)?.[1];
    const attributes = rest.replace(/\s*data-narrow="[^"]*"/, "").trimEnd();
    const phone = narrow
      ? `<source media="(max-width: 600px)" type="image/webp" srcset="${srcset(narrow)}" sizes="calc(100vw - 32px)" />`
      : "";
    return (
      `<picture>${phone}<source type="image/webp" srcset="${srcset(name)}" sizes="${sizes}" />` +
      `<img src="${url(`${name}.png`)}" width="${half.width}" height="${half.height}"` +
      `${attributes} decoding="async" /></picture>`
    );
  });
}

function copy(from: string, to: string): void {
  mkdirSync(dirname(join(dist, to)), { recursive: true });
  copyFileSync(from, join(dist, to));
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// The styles are a file of their own, not inlined, so that a fetcher that
// strips tags without dropping <style> still meets the setup pointer first.
copy(join(src, "style.css"), "style.css");
let page = readFileSync(join(src, "index.html"), "utf8");
page = page.replace("{{STYLE_VERSION}}", version(join(src, "style.css")));
page = page.replace("<!--{{SETUP}}-->", () => renderSetup(setup));
page = captures(page);
// A recording or poster by its address, with its content hash.
page = page.replace(/\{\{capture:([^}]+)\}\}/g, (_, file: string) => {
  return `/captures/${file}?v=${version(join(src, "captures", file))}`;
});
await Bun.write(join(dist, "index.html"), page);

await Bun.write(join(dist, "setup.md"), setup);
// The guide an agent follows when the person asks for a new look.
copy(join(root, "docs", "themes.md"), "themes.md");
for (const file of ["llms.txt", "robots.txt", "sitemap.xml", "_headers", "404.html"]) {
  copy(join(src, file), file);
}
copy(join(src, "captures", "og.png"), "og.png");
for (const file of readdirSync(join(src, "captures"))) {
  if (file !== "og.png") copy(join(src, "captures", file), join("captures", file));
}
for (const [to, from] of Object.entries(FROM_APP)) copy(from, to);

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;
const styleBytes = Bun.file(join(dist, "style.css")).size;
const fonts = Object.keys(FROM_APP).filter((path) => path.startsWith("fonts/"));
const fontBytes = fonts.reduce((sum, path) => sum + Bun.file(join(dist, path)).size, 0);
const recordings = [...page.matchAll(/\/captures\/(hero-[\w-]+\.(?:webm|mp4|webp))/g)].map(
  ([, file]) => `${file} ${kb(Bun.file(join(dist, "captures", file!)).size)}`,
);
console.log(
  `site built in ${dist}: page ${kb(Buffer.byteLength(page))}, styles ${kb(styleBytes)}, fonts ${kb(fontBytes)}, setup from ${setupPath === join(root, "SETUP.md") ? "SETUP.md" : setupPath}`,
);
if (recordings.length) console.log(`recordings: ${[...new Set(recordings)].join(", ")}`);
