#!/usr/bin/env bun
// The showby binary. Everything testable lives in run.ts; this wires in the real world.
import { createClient } from "@showby/protocol";
import { openUrl, startBackground } from "./platform.ts";
import { run } from "./run.ts";

const argv = process.argv.slice(2);
const controller = new AbortController();
// Long-running commands stop cleanly; the rest keep the default (exit at once).
if (argv[0] === "serve" || argv[0] === "waker") {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort());
  }
}

const code = await run(argv, {
  env: process.env,
  cwd: process.cwd(),
  stdout: process.stdout,
  stderr: process.stderr,
  makeClient: (options) => createClient(options),
  background: startBackground,
  openUrl,
  signal: controller.signal,
});
process.exit(code);
