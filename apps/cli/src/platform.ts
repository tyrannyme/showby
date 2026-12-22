import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve as absolute } from "node:path";

/** Whether this is the built binary, whose own files are under a folder that exists only in it. */
export function isCompiled(main = Bun.main): boolean {
  return main.startsWith("/$bunfs/") || /[\\/]~BUN[\\/]/.test(main);
}

/**
 * How to run this same program again. A compiled binary is its own
 * executable; under `bun run src/main.ts` it is bun plus the script.
 */
export function selfCommand(main = Bun.main, execPath = process.execPath): string[] {
  return isCompiled(main) ? [execPath] : [execPath, main];
}

/**
 * A background process outlives the agent that started it. It runs in the log's folder, the
 * state directory, so it never holds the agent's folder open, and without the agent's token
 * or default wake, since each wake keeps its own.
 */
export function backgroundOptions(
  logFile: string,
  env: Record<string, string | undefined> = process.env,
): { cwd: string; env: Record<string, string | undefined> } {
  const { SHOWBY_TOKEN: _, SHOWBY_WAKE: __, ...rest } = env;
  if (rest.SHOWBY_HOME) rest.SHOWBY_HOME = absolute(rest.SHOWBY_HOME);
  return { cwd: dirname(absolute(logFile)), env: rest };
}

/** Settles when the started program exits, or fails to start. */
export function startBackground(args: string[], logFile: string): Promise<void> {
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, "a");
  const [file, ...rest] = [...selfCommand(), ...args];
  const child = spawn(file as string, rest, {
    ...backgroundOptions(logFile),
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  const exited = new Promise<void>((done) => {
    child.once("exit", () => done());
    child.once("error", () => done());
  });
  child.unref();
  closeSync(fd);
  return exited;
}

export function openCommand(url: string, platform = process.platform): string[] {
  if (platform === "darwin") return ["open", url];
  // `start` is built into cmd; the empty string is the window title.
  if (platform === "win32") return ["cmd", "/d", "/c", "start", '""', url.replace(/&/g, "^&")];
  return ["xdg-open", url];
}

export function openUrl(url: string): Promise<void> {
  const [file, ...args] = openCommand(url);
  return new Promise((resolve, reject) => {
    const child = spawn(file as string, args, {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: process.platform === "win32",
    });
    child.once("error", (error) =>
      reject(new Error(`Could not open a browser (${error.message}). Open ${url} yourself.`)),
    );
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
