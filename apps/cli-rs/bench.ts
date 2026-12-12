// Compare fresh processes. --cold also evicts only private copies of each
// executable from Linux's file cache and checks residency before each run.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const reference = process.argv[2];
assert(reference && reference !== "--cold", "Pass the path to the compiled Bun binary.");
const cold = process.argv.includes("--cold");
const rounds = cold ? 25 : 101;
const root = mkdtempSync(join(tmpdir(), "showby-bench-"));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    assert.equal(new URL(req.url).pathname, "/api/inbox");
    return Response.json({ letters: [] });
  },
});
const opts = {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    HOME: root,
    SHOWBY_HOME: root,
    SHOWBY_PROJECT: "test",
    SHOWBY_LANE: "lane",
    SHOWBY_URL: "http://127.0.0.1:" + server.port,
    SHOWBY_TOKEN: "benchmark-fixture",
  },
};
function tool(...cmd: string[]) {
  const proc = Bun.spawnSync(cmd, opts);
  assert.equal(proc.exitCode, 0, proc.stderr.toString());
  return proc.stdout.toString().trim();
}
async function time(file: string, args: string[]) {
  if (cold) {
    // Readahead can still be finishing after the previous child has exited.
    for (let attempt = 0; ; attempt++) {
      tool("dd", "if=" + file, "iflag=nocache", "count=0", "status=none");
      const resident = tool("fincore", "-bno", "RES", file);
      if (resident === "0") break;
      assert(attempt < 10, "Executable still cached: " + resident + " bytes of " + file);
      await Bun.sleep(20);
    }
  }
  const start = performance.now();
  const child = Bun.spawn([file, ...args], { ...opts, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    child.exited,
    child.stdout.text(),
    child.stderr.text(),
  ]);
  const elapsed = performance.now() - start;
  assert.equal(code, 0, err);
  assert.equal(err, "");
  return { elapsed, out };
}
try {
  const files = [reference, join(import.meta.dir, "target/release/showby-rs")].map((src, i) => {
    const path = join(root, i === 0 ? "reference" : "prototype");
    copyFileSync(src, path);
    if (cold) tool("sync", "-d", path);
    console.log(i === 0 ? "Bun" : "Rust", statSync(path).size, "bytes");
    return path;
  });
  for (const args of [["--version"], ["answers", "--peek"]]) {
    const times: number[][] = [[], []];
    let expected: string | undefined;
    for (let r = -3; r < rounds; r++) {
      for (const i of r % 2 === 0 ? [0, 1] : [1, 0]) {
        const result = await time(files[i]!, args);
        expected ??= result.out;
        assert.equal(result.out, expected);
        if (r >= 0) times[i]!.push(result.elapsed);
      }
    }
    for (const [i, samples] of times.entries()) {
      const sorted = samples.toSorted((a, b) => a - b);
      console.log(
        args.join(" "),
        i === 0 ? "Bun" : "Rust",
        cold ? "cold" : "cached",
        rounds,
        "runs, median",
        sorted[Math.floor(rounds / 2)]!.toFixed(3),
        "ms, p95",
        sorted[Math.ceil(rounds * 0.95) - 1]!.toFixed(3),
        "ms",
      );
    }
  }
} finally {
  await server.stop(true);
  rmSync(root, { recursive: true, force: true });
}
