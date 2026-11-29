// Builds standalone showby binaries into apps/cli/out, with the page inside.
//
//   bun run scripts/build.ts                  the current platform
//   bun run scripts/build.ts --target linux-arm64
//   bun run scripts/build.ts --all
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

function chooseTargets(args: string[]): Target[] {
  if (args.includes("--all")) return [...TARGETS];
  const at = args.indexOf("--target");
  if (at !== -1) {
    const name = args[at + 1];
    if (!TARGETS.includes(name as Target)) {
      fail(`Unknown target "${name ?? ""}". Choose one of: ${TARGETS.join(", ")}.`);
    }
    return [name as Target];
  }
  const os = process.platform === "win32" ? "windows" : process.platform;
  const current = `${os}-${process.arch}`;
  if (!TARGETS.includes(current as Target)) {
    fail(
      `This platform (${current}) has no binary. Pass --target with one of: ${TARGETS.join(", ")}.`,
    );
  }
  return [current as Target];
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** Write the module that embeds every file of the built page into the binary. */
async function writeEmbedded(): Promise<number> {
  const files = existsSync(join(dist, "index.html")) ? filesUnder(dist).toSorted() : [];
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
  const proc = Bun.spawn(
    [
      process.execPath,
      "build",
      join(cli, "src", "main.ts"),
      "--compile",
      "--minify",
      `--define=SHOWBY_VERSION=${JSON.stringify(version)}`,
      `--target=bun-${target}`,
      `--outfile=${join(outDir, name)}`,
    ],
    { cwd: cli, stdout: "inherit", stderr: "inherit" },
  );
  if ((await proc.exited) !== 0) fail(`Building ${name} failed; see the output above.`);
  return name;
}

async function writeChecksums(): Promise<void> {
  const lines: string[] = [];
  for (const name of readdirSync(outDir)
    .filter((n) => n.startsWith("showby-"))
    .toSorted()) {
    const hasher = new Bun.CryptoHasher("sha256");
    for await (const chunk of Bun.file(join(outDir, name)).stream()) hasher.update(chunk);
    lines.push(`${hasher.digest("hex")}  ${name}`);
  }
  await Bun.write(join(outDir, "checksums.txt"), lines.join("\n") + "\n");
}

const targets = chooseTargets(process.argv.slice(2));
const { version } = (await Bun.file(join(cli, "package.json")).json()) as { version: string };
if (!existsSync(join(cli, "src", "main.ts"))) fail("apps/cli/src/main.ts is missing.");
mkdirSync(outDir, { recursive: true });

const embedded = await writeEmbedded();
console.log(`showby ${version}: ${embedded} page files embedded`);
for (const target of targets) {
  const name = await compile(target, version);
  const size = statSync(join(outDir, name)).size;
  console.log(`  out/${name}  ${(size / 1024 ** 2).toFixed(1)} MB`);
}
await writeChecksums();
console.log("  out/checksums.txt");
