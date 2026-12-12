// Refresh the static text and sample art from the reference CLI. No server or login.
import { join } from "node:path";
import { format } from "oxfmt";
import {
  COLOUR_NAMES,
  CONTRAST_PAIRS,
  PluginManifest,
  Theme,
  THEME_TOKENS,
} from "../../packages/protocol/src/index.ts";
import { anyPictureScrim } from "../cli/src/commands/backdrop.ts";
import { previewPage } from "../cli/src/commands/theme.ts";
import { VERSION } from "../cli/src/commands/local.ts";
import { run } from "../cli/src/run.ts";
import { sampleTake } from "../cli/src/commands/try.ts";

const manifest = import.meta.dir + "/Cargo.toml";
const source = await Bun.file(manifest).text();
await Bun.write(manifest, source.replace(/^version = ".*"$/m, 'version = "' + VERSION + '"'));

let output = "";
const stdout = {
  write: (text: string) => {
    output += text;
  },
};
const ctx = { stdout, stderr: stdout, cwd: import.meta.dir, env: {} };
await run(["--help"], ctx);
const names = [...output.matchAll(/^  (\w+) +/gm)].map((match) => match[1]!);
for (const name of names) {
  output += "\n### " + name + "\n";
  await run(["help", name], ctx);
}
await Bun.write(import.meta.dir + "/assets/help.txt", output);
for (const { name, svg } of sampleTake()) {
  await Bun.write(import.meta.dir + "/assets/" + name, svg);
}

// Include the media and document types Showby handles and common source formats.
// Bun's MIME names differ from the usual tables, particularly for audio.
const extensions = `
  png apng jpg jpeg jpe jfif jxl avif webp svg svgz gif ico bmp tiff tif heic heif psd
  mov qt mp4 m4v mpeg mpg m2v ts mp3 avi webm ogv ogg oga opus wav aac flac m4a mka
  aif aiff midi mid caf mkv wmv wma flv 3gp m3u8 vtt srt weba
  html htm xhtml css js mjs cjs tsx jsx json webmanifest txt text md mdx markdown
  pdf csv tsv yaml yml zip rar gz tar bz2 7z rtf xml wasm log epub rss atom
  glb gltf obj stl woff woff2 otf ttf eot doc docx ppt pptx xls xlsx
  c h cc cpp java rs go rb py sh sql toml ini conf php vue svelte scss sass less
`
  .trim()
  .split(/\s+/);
const lines = extensions.toSorted().flatMap((ext) => {
  const mime = Bun.file("file." + ext).type.split(";")[0];
  return mime && mime !== "application/octet-stream" ? [ext + " " + mime] : [];
});
await Bun.write(import.meta.dir + "/assets/mime.txt", lines.join("\n") + "\n");

// Keep the data and file field order in sync with the protocol.
async function snapshot(name: string, value: unknown) {
  const path = join(import.meta.dir, "assets", name);
  const result = await format(path, JSON.stringify(value), { printWidth: 100 });
  if (result.errors.length) throw new Error(JSON.stringify(result.errors));
  await Bun.write(path, result.code);
}
await snapshot("schemas.json", {
  plugin: PluginManifest.toJSONSchema(),
  theme: Theme.toJSONSchema(),
});
await snapshot("theme.json", {
  tokens: THEME_TOKENS,
  colours: COLOUR_NAMES,
  pairs: CONTRAST_PAIRS,
  safeScrim: anyPictureScrim(),
});

// Use the reference markup, including the exact whitespace in stdout and files.
const preview = previewPage({
  id: "{{id}}",
  name: "{{name}}",
  scheme: "dark",
  tokens: Object.fromEntries(THEME_TOKENS.map(({ name }) => [name, "{{" + name + "}}"])),
})
  .replace(/:root \{ .* color-scheme: dark;/, ":root { {{vars}} color-scheme: {{scheme}};")
  .replace("{{id}} · dark", "{{id}} · {{scheme}}");
await Bun.write(join(import.meta.dir, "assets/preview.html.txt"), preview);
