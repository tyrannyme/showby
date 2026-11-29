// The waker: follows the inbox of each stored wake's ask and runs its command
// when the letter arrives. It never acks; the woken agent does (B2).
import { spawn } from "node:child_process";
import type { Letter, ShowbyClient } from "@showby/protocol";
import type { Out } from "../context.ts";
import {
  claim,
  isWaiting,
  listWaiting,
  recover,
  settle,
  takeLock,
  type Claim,
  type Stored,
  type Wake,
} from "./store.ts";

export interface WakerOptions {
  stateDir: string;
  /** A client for a wake's server. */
  clientFor: (server: string) => ShowbyClient;
  /** Check every stored wake once and return. */
  once?: boolean;
  signal?: AbortSignal;
  /** Where the waker says what it did. */
  log?: Out;
  /** Runs a wake's command. Defaults to the platform's shell. */
  exec?: (wake: Wake, letter: Letter) => Promise<number>;
  /** Environment the command inherits. Defaults to this process's. */
  env?: Record<string, string | undefined>;
  maxAttempts?: number;
  backoffMs?: number;
  /** Seconds each inbox request may hold. */
  waitSeconds?: number;
  /** How often to look for new wake files. */
  scanMs?: number;
}

export interface WakerResult {
  ran: number;
  failed: number;
}

export async function runWaker(options: WakerOptions): Promise<WakerResult> {
  const waker = new Waker(options);
  return options.once ? waker.once() : waker.forever();
}

class Waker {
  readonly result: WakerResult = { ran: 0, failed: 0 };
  private readonly watching = new Set<string>();

  constructor(private readonly o: WakerOptions) {}

  private say(text: string): void {
    this.o.log?.write(`waker: ${text}\n`);
  }

  private get stopped(): boolean {
    return this.o.signal?.aborted ?? false;
  }

  async once(): Promise<WakerResult> {
    recover(this.o.stateDir);
    for (const stored of listWaiting(this.o.stateDir)) {
      try {
        await this.check(stored, 0);
      } catch (error) {
        this.say(
          `could not check ask ${stored.wake.askId} at ${stored.wake.server}: ${message(error)}`,
        );
      }
    }
    return this.result;
  }

  async forever(): Promise<WakerResult> {
    const release = takeLock(this.o.stateDir);
    try {
      while (!this.stopped) {
        recover(this.o.stateDir);
        for (const stored of listWaiting(this.o.stateDir)) {
          if (this.watching.has(stored.key)) continue;
          this.watching.add(stored.key);
          void this.watch(stored).finally(() => this.watching.delete(stored.key));
        }
        await sleep(this.o.scanMs ?? 1000, this.o.signal);
      }
    } finally {
      release?.();
    }
    return this.result;
  }

  /** Follows one wake until its command has run, it is gone, or the waker stops. */
  private async watch(stored: Stored): Promise<void> {
    let errors = 0;
    while (!this.stopped && isWaiting(this.o.stateDir, stored.key)) {
      const due = dueIn(stored.wake);
      if (due > 0) {
        await sleep(Math.min(due, 60_000), this.o.signal);
        continue;
      }
      try {
        if (await this.check(stored, this.o.waitSeconds ?? 25)) return;
        errors = 0;
      } catch (error) {
        errors++;
        this.say(
          `could not reach ${stored.wake.server} for ask ${stored.wake.askId}: ${message(error)}`,
        );
        await sleep(Math.min(60_000, 1000 * 2 ** Math.min(errors, 6)), this.o.signal);
      }
    }
  }

  /** Looks for the letter and, if it is there, claims and runs the wake. True when handled. */
  private async check(stored: Stored, wait: number): Promise<boolean> {
    const { wake } = stored;
    if (dueIn(wake) > 0) return false;
    let letter = wake.letter;
    if (!letter) {
      const client = this.o.clientFor(wake.server);
      const { letters } = await client.inbox({ lane: wake.lane, ask: wake.askId, wait });
      letter = letters.find((each) => each.askId === wake.askId);
      if (!letter) return false;
    }
    const held = claim(this.o.stateDir, stored.key);
    if (!held) return true; // another waker has it
    if (dueIn(held.wake) > 0) {
      // Another waker ran it and failed since we listed it; its retry waits.
      settle(this.o.stateDir, held, "waiting");
      return true;
    }
    await this.runClaimed(held, held.wake.letter ?? letter);
    return true;
  }

  private async runClaimed(held: Claim, letter: Letter): Promise<void> {
    const wake = held.wake;
    const exec = this.o.exec ?? ((w: Wake, l: Letter) => shellExec(w, l, this.o.env));
    let code: number;
    try {
      code = await exec(wake, letter);
    } catch (error) {
      this.say(`could not start the wake for ask ${wake.askId}: ${message(error)}`);
      code = -1;
    }
    wake.lastExitCode = code;
    if (code === 0) {
      wake.finishedAt = new Date().toISOString();
      delete wake.nextAt;
      settle(this.o.stateDir, held, "done");
      this.result.ran++;
      this.say(`woke ask ${wake.askId} in lane ${wake.lane}`);
      return;
    }
    wake.attempts = (wake.attempts ?? 0) + 1;
    wake.letter = letter;
    const max = this.o.maxAttempts ?? 5;
    if (wake.attempts >= max) {
      wake.finishedAt = new Date().toISOString();
      settle(this.o.stateDir, held, "failed");
      this.result.failed++;
      this.say(
        `gave up on the wake for ask ${wake.askId} after ${wake.attempts} tries (last exit code ${code}). Its record is in wakes/failed/${held.key}.json; run its command yourself: ${wake.command}`,
      );
      return;
    }
    const delay = (this.o.backoffMs ?? 5000) * 2 ** (wake.attempts - 1);
    wake.nextAt = new Date(Date.now() + delay).toISOString();
    settle(this.o.stateDir, held, "waiting");
    this.say(
      `the wake for ask ${wake.askId} exited with ${code}; trying again in ${Math.round(delay / 1000)}s (${wake.attempts} of ${max})`,
    );
  }
}

function dueIn(wake: Wake): number {
  return wake.nextAt ? Date.parse(wake.nextAt) - Date.now() : 0;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The platform's shell argv for a command string. */
export function shellArgv(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (platform === "win32") return [env.ComSpec || "cmd.exe", "/d", "/s", "/c", command];
  return ["sh", "-c", command];
}

/** Runs the wake's command in its folder with SHOWBY_* set. Resolves with the exit code. */
export function shellExec(
  wake: Wake,
  letter: Letter,
  baseEnv: Record<string, string | undefined> = process.env,
): Promise<number> {
  const [file, ...args] = shellArgv(wake.command, process.platform, baseEnv);
  return new Promise((resolve, reject) => {
    const child = spawn(file as string, args, {
      cwd: wake.cwd,
      env: {
        ...baseEnv,
        SHOWBY_ASK: String(wake.askId),
        SHOWBY_LANE: wake.lane,
        SHOWBY_URL: wake.server,
        SHOWBY_LETTER: JSON.stringify(letter),
      },
      stdio: ["ignore", "inherit", "inherit"],
      windowsVerbatimArguments: process.platform === "win32",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}
