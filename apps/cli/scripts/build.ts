// Builds the standalone showby binary for this machine into apps/cli/out, with the page inside.
// Bun compiles it to machine code, which it does only for the platform it runs on, so each
// platform's binary is built on that platform (.github/workflows/ci.yml).
//
//   bun run scripts/build.ts
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64"] as const;
type Target = (typeof TARGETS)[number];

const cli = join(import.meta.dir, "..");
const hostDir = join(cli, "src", "host");
const dist = join(cli, "..", "..", "packages", "web", "dist");
const outDir = join(cli, "out");
const generated = join(hostDir, "embedded.generated.ts");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/**
 * Parts of Bun that showby never uses. Bun leaves out what it can prove unused, but looking a
 * method up by a computed name (as Hono and zod do) makes it keep nearly all, so the large ones
 * are named here. Using one in the source fails only in the binary: scripts/smoke.ts runs it.
 */
const UNUSED: Bun.Build.TrimFeature[] = [
  "bundler",
  "cli",
  "html-rewriter",
  "image",
  "inspector",
  "interpreter",
  "intl",
  "jit",
  "native-code",
  "node-vm",
  "profiler",
  "redis",
  "shell",
  "sql",
  "temporal",
  "test",
  "webassembly",
];

function currentTarget(): Target {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const current = `${os}-${process.arch}`;
  const target = TARGETS.find((each) => each === current);
  return target ?? fail(`This platform (${current}) has no binary, only: ${TARGETS.join(", ")}.`);
}

/** Write the module that embeds every file of the built page into the binary. */
async function writeEmbedded(): Promise<number> {
  const files = existsSync(join(dist, "index.html"))
    ? readdirSync(dist, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
    : [];
  if (files.length === 0) {
    console.warn(
      "packages/web/dist has no built page, so the binary will show a note instead. Run `bun run build` from the repository root to include it.",
    );
  }
  const imports: string[] = [];
  const entries: string[] = [];
  files.forEach((file, i) => {
    const spec = relative(hostDir, file).split(sep).join("/");
    const urlPath = "/" + relative(dist, file).split(sep).join("/");
    imports.push(`import f${i} from ${JSON.stringify(spec)} with { type: "file" };`);
    entries.push(`  ${JSON.stringify(urlPath)}: f${i},`);
  });
  await Bun.write(
    generated,
    [
      "// @ts-nocheck: the imports below resolve to file paths only inside a compiled binary.",
      "// Written by scripts/build.ts. Do not edit; it is git-ignored.",
      ...imports,
      "",
      "export const files: Record<string, string> = {",
      ...entries,
      "};",
      "",
    ].join("\n"),
  );
  return files.length;
}

async function compile(target: Target, version: string): Promise<string> {
  const name = `showby-${target}${target.startsWith("windows") ? ".exe" : ""}`;
  const result = await Bun.build({
    entrypoints: [join(cli, "src", "main.ts")],
    target: "bun",
    minify: true,
    define: { SHOWBY_VERSION: JSON.stringify(version) },
    compile: {
      outfile: join(outDir, name),
      aot: true,
      trim: { remove: UNUSED },
      disallowCodeGenerationFromStrings: true,
    },
    throw: false,
  });
  if (!result.success) fail(`Building ${name} failed:\n${result.logs.map(String).join("\n")}`);
  return name;
}

const target = currentTarget();
const { version } = (await Bun.file(join(cli, "package.json")).json()) as { version: string };
mkdirSync(outDir, { recursive: true });

const embedded = await writeEmbedded();
console.log(`showby ${version}: ${embedded} page files embedded`);
const name = await compile(target, version);
const size = statSync(join(outDir, name)).size;
console.log(`  out/${name}  ${(size / 1024 ** 2).toFixed(1)} MB`);
