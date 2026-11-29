// What every command runs with. main.ts supplies the real world; tests supply fakes.
import type { ShowbyClient } from "@showby/protocol";

export interface Out {
  write(text: string): void;
}

export interface Context {
  env: Record<string, string | undefined>;
  cwd: string;
  stdout: Out;
  stderr: Out;
  platform?: NodeJS.Platform;
  /** Builds a client for a server. Tests return a fake for every server. */
  makeClient?: (options: { baseUrl: string; token?: string }) => ShowbyClient;
  /** Starts this same program detached with these arguments, output to the log file. */
  background?: (args: string[], logFile: string) => void;
  /** Opens a URL in the default browser. */
  openUrl?: (url: string) => Promise<void>;
  /** Stops long-running commands (wait, waker, serve). */
  signal?: AbortSignal;
}

/** A failure that ends the command with a given exit code and message. */
export class Exit extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const EXIT = { done: 0, error: 1, refused: 2, timedOut: 3 } as const;

export function line(out: Out, text = ""): void {
  out.write(`${text}\n`);
}

export function json(out: Out, value: unknown): void {
  out.write(`${JSON.stringify(value, null, 2)}\n`);
}
