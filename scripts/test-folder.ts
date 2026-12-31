// Gives the test run one temporary folder of its own, and removes it at the end.
// Without it every run leaves hundreds of folders in the system's own.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const before = process.env.TMPDIR;
const folder = mkdtempSync(join(tmpdir(), "sbt-"));
process.env.TMPDIR = folder;

afterAll(() => {
  if (before === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = before;
  rmSync(folder, { recursive: true, force: true });
});
