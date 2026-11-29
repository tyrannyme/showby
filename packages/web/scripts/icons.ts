// Every icon the page needs, from the one source in ../icon.svg. Run it after
// changing that file: `bun run icons` in packages/web. The outputs are
// committed in public/icons, so a build needs no browser.
//
// Rendering an SVG to PNG uses headless Chrome's screenshot rather than an
// image library: it is the renderer the icon will mostly be seen in, and it
// adds no dependency. Set CHROME to its path if `google-chrome` is not found.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const web = join(import.meta.dir, "..");
const out = join(web, "public", "icons");
const source = await Bun.file(join(web, "icon.svg")).text();
const chrome = process.env.CHROME ?? "google-chrome";

type Variant = {
  file: string;
  size: number;
  /** CSS applied to the inline SVG. */
  css?: string;
};

// The maskable icon may be cropped to a circle of 80% of its width, so its
// mark is drawn smaller. The badge is the mark alone, white on transparent,
// because Android draws it as a silhouette.
const MASKABLE =
  ".mark { transform: scale(0.8); transform-origin: 50% 50%; transform-box: view-box; }";
const BADGE = ".background { display: none; } .mark { filter: brightness(0) invert(1); }";

const VARIANTS: Variant[] = [
  { file: "icon-192.png", size: 192 },
  { file: "icon-512.png", size: 512 },
  { file: "maskable-512.png", size: 512, css: MASKABLE },
  { file: "touch-180.png", size: 180 },
  { file: "badge-96.png", size: 96, css: BADGE },
];

function page(variant: Variant): string {
  const svg = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<svg\b/, `<svg width="${variant.size}" height="${variant.size}"`);
  return `<!doctype html><html><head><style>
html, body { margin: 0; background: transparent; overflow: hidden; }
svg { display: block; }
${variant.css ?? ""}
</style></head><body>${svg}</body></html>`;
}

/** The width and height in a PNG's header. */
function pngSize(bytes: Uint8Array): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

const work = await mkdtemp(join(tmpdir(), "showby-icons-"));
try {
  for (const variant of VARIANTS) {
    const html = join(work, `${variant.file}.html`);
    const png = join(out, variant.file);
    await Bun.write(html, page(variant));
    const run = Bun.spawnSync(
      [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        `--user-data-dir=${join(work, "profile")}`,
        "--default-background-color=00000000",
        `--window-size=${variant.size},${variant.size}`,
        `--screenshot=${png}`,
        `file://${html}`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (run.exitCode !== 0) {
      throw new Error(
        `Chrome could not draw ${variant.file} (exit ${run.exitCode}). Set CHROME to its path.\n${run.stderr.toString()}`,
      );
    }
    const [width, height] = pngSize(await Bun.file(png).bytes());
    if (width !== variant.size || height !== variant.size) {
      throw new Error(`${variant.file} came out ${width}x${height}, not ${variant.size}.`);
    }
    console.log(`public/icons/${variant.file}`);
  }
  await Bun.write(join(web, "public", "favicon.svg"), source);
  console.log("public/favicon.svg");
} finally {
  await rm(work, { recursive: true, force: true });
}
