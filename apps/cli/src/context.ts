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
  makeClient?: (options: { baseUrl: string; token?: string }) => ShowbyClient;
  /**
   * Starts this same program detached with these arguments, output appended
   * to the log file. May return a promise that settles when it exits.
   */
  background?: (args: string[], logFile: string) => Promise<unknown> | void;
  /** How long the check that the server answers may take; 10 seconds unless set (tests). */
  checkTimeoutMs?: number;
  openUrl?: (url: string) => Promise<void>;
  /** Stops long-running commands (wait, waker, serve). */
  signal?: AbortSignal;
}

export class Exit extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const EXIT = { done: 0, error: 1, refused: 2, timedOut: 3 } as const;

export function line(out: Out, ...texts: string[]): void {
  out.write(`${(texts.length > 0 ? texts : [""]).join("\n")}\n`);
}

/** Prints a value as JSON; returns the exit code for done, so a command can end with it. */
export function json(out: Out, value: unknown): number {
  out.write(`${JSON.stringify(value, null, 2)}\n`);
  return EXIT.done;
}
