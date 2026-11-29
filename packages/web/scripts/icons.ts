// Every icon the page needs, from three sources in packages/web. Run it after
// changing one of them: `bun run icons` in packages/web. The outputs are
// committed in public, so a build needs no browser.
//
// - icon.svg: the app icon, a full-bleed square. Its keycap stays inside the
//   circle of 80% of the width that Android may crop a maskable icon to, so
//   the maskable icon is the same drawing. It fills the square with no
//   transparency, as iOS wants for touch-180.png, which iOS rounds itself.
// - icon-small.svg: the icon redrawn on a 16 px grid, for the tab, where the
//   full drawing blurs.
// - icon-badge.svg: the notification badge, white on transparent, because
//   Android draws it as a silhouette.
//
// Rendering an SVG to PNG uses headless Chrome's screenshot rather than an
// image library: it is the renderer the icon will mostly be seen in, and it
// adds no dependency. Set CHROME to its path if `google-chrome` is not found.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const web = join(import.meta.dir, "..");
const pub = join(web, "public");
const chrome = process.env.CHROME ?? "google-chrome";

const ICON = "icon.svg";
const SMALL = "icon-small.svg";
const BADGE = "icon-badge.svg";

type Output = {
  /** Under public. */
  file: string;
  source: string;
  size: number;
};

const OUTPUTS: Output[] = [
  { file: "icons/icon-192.png", source: ICON, size: 192 },
  { file: "icons/icon-512.png", source: ICON, size: 512 },
  { file: "icons/maskable-512.png", source: ICON, size: 512 },
  { file: "icons/touch-180.png", source: ICON, size: 180 },
  { file: "icons/badge-96.png", source: BADGE, size: 96 },
  { file: "icons/favicon-32.png", source: SMALL, size: 32 },
];

function page(svg: string, size: number): string {
  return `<!doctype html><html><head><style>
html, body { margin: 0; background: transparent; overflow: hidden; }
svg { display: block; }
</style></head><body>${svg.replace(/<svg\b/, `<svg width="${size}" height="${size}"`)}</body></html>`;
}

/** The width and height in a PNG's header. */
function pngSize(bytes: Uint8Array): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return [view.getUint32(16), view.getUint32(20)];
}

const work = await mkdtemp(join(tmpdir(), "showby-icons-"));
try {
  for (const output of OUTPUTS) {
    const svg = await Bun.file(join(web, output.source)).text();
    const html = join(work, "page.html");
    const png = join(pub, output.file);
    await Bun.write(html, page(svg, output.size));
    const run = Bun.spawnSync(
      [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        `--user-data-dir=${join(work, "profile")}`,
        "--default-background-color=00000000",
        `--window-size=${output.size},${output.size}`,
        `--screenshot=${png}`,
        `file://${html}`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (run.exitCode !== 0) {
      throw new Error(
        `Chrome could not draw ${output.file} (exit ${run.exitCode}). Set CHROME to its path.\n${run.stderr.toString()}`,
      );
    }
    const [width, height] = pngSize(await Bun.file(png).bytes());
    if (width !== output.size || height !== output.size) {
      throw new Error(`${output.file} came out ${width}x${height}, not ${output.size}.`);
    }
    console.log(`public/${output.file}`);
  }
  await Bun.write(join(pub, "favicon.svg"), Bun.file(join(web, SMALL)));
  console.log("public/favicon.svg");
} finally {
  await rm(work, { recursive: true, force: true });
}
