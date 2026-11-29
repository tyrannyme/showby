// The waker: runs each stored wake's command when its ask's letter arrives.
// It never acks; the woken agent does (B2).
//
// For each server with waiting wakes it holds one WebSocket to /api/live and
// reads the inbox only when the server says something changed, when the
// socket opens, and on a slow safety interval. That lets a hosted Showby
// sleep between changes. A server whose socket cannot be opened at all is
// long-polled instead, and the socket is tried again later.
import { spawn } from "node:child_process";
import { PATHS, type Letter, type ShowbyClient } from "@showby/protocol";
import type { Out } from "../context.ts";
import {
  claim,
  isWaiting,
  listWaiting,
  recover,
  settle,
  takeLock,
  wakeKey,
  type Claim,
  type Stored,
  type Wake,
} from "./store.ts";

/** The parts of a WebSocket the waker uses, so tests can stand in for one. */
export interface LiveSocket {
  addEventListener(type: "open" | "close", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export interface WakerOptions {
  stateDir: string;
  /** A client for a wake's server. */
  clientFor: (server: string) => ShowbyClient;
  /** The token for a wake's server, sent when opening its live socket. */
  tokenFor?: (server: string) => string | undefined;
  /** Opens a server's live socket. Defaults to a WebSocket to /api/live. */
  openLive?: (server: string, token: string | undefined) => LiveSocket;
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
  /** Seconds each inbox request may hold when long-polling. */
  waitSeconds?: number;
  /** How often to look for new wake files. */
  scanMs?: number;
  /** How often to check every wake even if the server said nothing. */
  safetyMs?: number;
}

export interface WakerResult {
  ran: number;
  failed: number;
}

const SAFETY_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60_000;

export async function runWaker(options: WakerOptions): Promise<WakerResult> {
  const waker = new Waker(options);
  return options.once ? waker.once() : waker.forever();
}

/** ws:// or wss:// for the server's live feed. */
export function liveUrl(server: string): string {
  return `${server.replace(/^http/, "ws")}${PATHS.live}`;
}

function openWebSocket(server: string, token: string | undefined): LiveSocket {
  // Bun's client may send headers, which a browser's cannot.
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  return new WebSocket(liveUrl(server), { headers }) as unknown as LiveSocket;
}

class Waker {
  readonly result: WakerResult = { ran: 0, failed: 0 };
  private readonly links = new Map<string, Link>();
  /** Keys being run right now, so the scan does not start them twice. */
  private readonly running = new Set<string>();

  constructor(readonly o: WakerOptions) {}

  say(text: string): void {
    this.o.log?.write(`waker: ${text}\n`);
  }

  get stopped(): boolean {
    return this.o.signal?.aborted ?? false;
  }

  waitingFor(server: string): Stored[] {
    return listWaiting(this.o.stateDir).filter((stored) => stored.wake.server === server);
  }

  async once(): Promise<WakerResult> {
    recover(this.o.stateDir);
    const servers = new Set(listWaiting(this.o.stateDir).map((stored) => stored.wake.server));
    for (const server of servers) {
      const link = new Link(this, server);
      await link.tidy().catch((error) => link.tidyFailed(error));
      await link.check();
    }
    await this.runDue();
    return this.result;
  }

  async forever(): Promise<WakerResult> {
    const release = takeLock(this.o.stateDir);
    try {
      while (!this.stopped) {
        recover(this.o.stateDir);
        const waiting = listWaiting(this.o.stateDir);
        const servers = new Set(waiting.map((stored) => stored.wake.server));
        for (const server of servers) {
          let link = this.links.get(server);
          if (!link) {
            link = new Link(this, server);
            this.links.set(server, link);
            link.start();
          }
          link.notice(waiting.filter((stored) => stored.wake.server === server));
        }
        for (const [server, link] of this.links) {
          if (servers.has(server)) continue;
          link.stop();
          this.links.delete(server);
        }
        await this.runDue();
        await sleep(this.o.scanMs ?? 1000, this.o.signal);
      }
    } finally {
      for (const link of this.links.values()) link.stop();
      this.links.clear();
      release?.();
    }
    return this.result;
  }

  /** Retries whose letter is already kept and whose time has come need no server. */
  private async runDue(): Promise<void> {
    for (const stored of listWaiting(this.o.stateDir)) {
      if (stored.wake.letter && dueIn(stored.wake) <= 0) {
        await this.handle(stored, stored.wake.letter);
      }
    }
  }

  /** Claims and runs a wake whose letter has arrived. */
  async handle(stored: Stored, letter: Letter): Promise<void> {
    if (this.running.has(stored.key) || dueIn(stored.wake) > 0) return;
    this.running.add(stored.key);
    try {
      const held = claim(this.o.stateDir, stored.key);
      if (!held) return; // another waker has it
      if (dueIn(held.wake) > 0) {
        // Another waker ran it and failed since we listed it; its retry waits.
        settle(this.o.stateDir, held, "waiting");
        return;
      }
      await this.runClaimed(held, held.wake.letter ?? letter);
    } finally {
      this.running.delete(stored.key);
    }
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
      this.say(`woke ask ${wake.askId} in lane ${wake.project}/${wake.lane}`);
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

/** One server: its live socket, or long-polling when there is none. */
class Link {
  private readonly client: ShowbyClient;
  private socket: LiveSocket | undefined;
  private stopped = false;
  private failures = 0;
  private known = new Set<string>();
  /** A check is running; `again` asks for one more after it. */
  private checking: Promise<boolean> | undefined;
  private again = false;
  /** False once the token turns out not to have the watch scope. */
  private mayWatch = true;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private polling = false;
  private listened = false;

  constructor(
    private readonly w: Waker,
    private readonly server: string,
  ) {
    this.client = w.o.clientFor(server);
  }

  private get done(): boolean {
    return this.stopped || this.w.stopped;
  }

  tidyFailed(error: unknown): void {
    this.w.say(`could not look up the asks of the wakes for ${this.server}: ${message(error)}`);
  }

  start(): void {
    void this.tidy().catch((error) => this.tidyFailed(error));
    this.connect();
    this.every(this.w.o.safetyMs ?? SAFETY_MS, async () => {
      await this.tidy().catch((error) => this.tidyFailed(error));
      this.poke();
    });
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.closeSocket();
  }

  /** The scan saw these waiting wakes; a new one gets a check of its own. */
  notice(waiting: Stored[]): void {
    const keys = new Set(waiting.map((stored) => stored.key));
    const fresh = [...keys].some((key) => !this.known.has(key));
    this.known = keys;
    if (fresh) this.poke();
  }

  private later(ms: number, then: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.done) then();
    }, ms);
    this.timers.add(timer);
  }

  private every(ms: number, then: () => Promise<void> | void): void {
    this.later(ms, async () => {
      await then();
      this.every(ms, then);
    });
  }

  private backoff(): number {
    this.failures++;
    return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(this.failures, 6));
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    try {
      socket.close();
    } catch {
      // already closed
    }
  }

  private connect(): void {
    if (this.done) return;
    const token = this.w.o.tokenFor?.(this.server);
    let socket: LiveSocket;
    try {
      socket = (this.w.o.openLive ?? openWebSocket)(this.server, token);
    } catch (error) {
      this.w.say(`could not open the live feed of ${this.server}: ${message(error)}`);
      this.later(0, () => void this.noSocket());
      return;
    }
    this.socket = socket;
    let opened = false;
    // A socket this link has let go of no longer counts.
    const current = () => this.socket === socket && !this.done;
    socket.addEventListener("open", () => {
      if (!current()) return;
      opened = true;
      if (!this.listened) this.w.say(`listening for changes at ${this.server}`);
      this.listened = true;
      this.failures = 0;
      this.poke();
    });
    socket.addEventListener("message", (event) => {
      if (current() && typeof event.data === "string" && /"seq"/.test(event.data)) this.poke();
    });
    socket.addEventListener("close", () => {
      if (!current()) return;
      this.socket = undefined;
      if (opened) {
        // It was working: catch up on anything missed, then reconnect.
        this.poke();
        this.later(this.backoff(), () => this.connect());
      } else {
        void this.noSocket();
      }
    });
  }

  /** The socket never opened. Long-poll if the server answers, else try again later. */
  private async noSocket(): Promise<void> {
    const reachable = await this.check();
    if (this.done) return;
    if (!reachable) {
      this.later(this.backoff(), () => this.connect());
      return;
    }
    this.failures = 0;
    this.w.say(
      `${this.server} answers but its live feed would not open; following its inbox by long-polling for now`,
    );
    const until = Date.now() + (this.w.o.safetyMs ?? SAFETY_MS);
    await this.poll(until);
    this.connect();
  }

  /** Holds an inbox request open per lane until `until`, handling letters as they come. A lane is a lane within its project. */
  private async poll(until: number): Promise<void> {
    this.polling = true;
    try {
      while (!this.done && Date.now() < until) {
        const lanes = this.lanes();
        if (lanes.length === 0) return;
        const started = Date.now();
        let failed = false;
        await Promise.all(
          lanes.map(async (at) => {
            try {
              const { letters } = await this.client.inbox({
                ...at,
                wait: this.w.o.waitSeconds ?? 25,
              });
              await this.deliver(letters);
            } catch (error) {
              failed = true;
              this.w.say(
                `could not reach ${this.server} for lane ${at.project}/${at.lane}: ${message(error)}`,
              );
            }
          }),
        );
        if (failed) await sleep(this.backoff(), this.w.o.signal);
        // A server that answers at once instead of holding must not make this spin.
        else if (Date.now() - started < 100) await sleep(500, this.w.o.signal);
      }
    } finally {
      this.polling = false;
    }
  }

  /** Each (project, lane) with a wake still waiting for its letter. */
  private lanes(): { project: string; lane: string }[] {
    const lanes = new Map<string, { project: string; lane: string }>();
    for (const stored of this.w.waitingFor(this.server)) {
      if (stored.wake.letter) continue;
      const { project, lane } = stored.wake;
      lanes.set(JSON.stringify([project, lane]), { project, lane });
    }
    return [...lanes.values()];
  }

  /** Asks for a check; checks that pile up while one runs become one more. */
  poke(): void {
    if (this.done || this.polling) return;
    if (this.checking) {
      this.again = true;
      return;
    }
    void this.check();
  }

  /** Reads each lane's inbox once and runs the wakes whose letter is there. True if the server answered. */
  check(): Promise<boolean> {
    if (this.checking) {
      this.again = true;
      return this.checking;
    }
    this.checking = (async () => {
      let ok = true;
      do {
        this.again = false;
        for (const at of this.lanes()) {
          try {
            const { letters } = await this.client.inbox(at);
            await this.deliver(letters);
          } catch (error) {
            ok = false;
            this.w.say(
              `could not reach ${this.server} for lane ${at.project}/${at.lane}: ${message(error)}`,
            );
          }
        }
      } while (this.again && !this.done);
      return ok;
    })().finally(() => (this.checking = undefined));
    return this.checking;
  }

  private async deliver(letters: Letter[]): Promise<void> {
    if (letters.length === 0) return;
    for (const stored of this.w.waitingFor(this.server)) {
      if (stored.wake.letter) continue; // a retry, run by the scan when due
      const letter = letters.find((each) => each.askId === stored.wake.askId);
      if (letter) await this.w.handle(stored, letter);
    }
  }

  /**
   * Looks up the ask of each waiting wake. A withdrawn ask's wake is dropped;
   * a superseded ask's wake follows the ask that replaced it, because the
   * agent asked again about the same thing; and an answered ask's wake is
   * dropped once its answer has been read, as by `showby wait`. Needs the
   * watch scope; without it this does nothing.
   */
  async tidy(): Promise<void> {
    if (!this.mayWatch) return;
    for (const stored of this.w.waitingFor(this.server)) {
      if (stored.wake.letter || this.done) continue;
      let ask;
      try {
        ask = await this.follow(stored.wake.askId);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "forbidden" || code === "unauthorized") {
          this.mayWatch = false;
          return;
        }
        if (code === "not_found") continue;
        throw error;
      }
      let key = stored.key;
      if (ask.state === "withdrawn") {
        this.drop(key, `ask ${ask.id} was withdrawn`);
        continue;
      }
      if (ask.id !== stored.wake.askId) {
        const moved = this.move(key, ask);
        if (!moved) continue;
        key = moved;
      }
      if (ask.state === "answered" || ask.state === "returned") {
        // The letter is written with the answer, so none unread means it was read.
        const { letters } = await this.client.inbox({
          project: ask.project,
          lane: ask.lane,
          ask: ask.id,
        });
        if (letters.length === 0) this.drop(key, `the answer to ask ${ask.id} was already read`);
      }
    }
  }

  /** The ask, or the last ask in its chain of replacements. */
  private async follow(
    id: number,
  ): Promise<{ id: number; state: string; project: string; lane: string }> {
    let { ask } = await this.client.getAsk({ id });
    for (let hops = 0; ask.state === "superseded" && ask.replacedBy !== undefined; hops++) {
      if (hops >= 100) break;
      ({ ask } = await this.client.getAsk({ id: ask.replacedBy }));
    }
    return ask;
  }

  private drop(key: string, reason: string): void {
    const held = claim(this.w.o.stateDir, key);
    if (!held) return;
    held.wake.droppedReason = reason;
    held.wake.finishedAt = new Date().toISOString();
    settle(this.w.o.stateDir, held, "dropped");
    this.w.say(`dropped the wake for ask ${held.wake.askId}: ${reason}`);
  }

  /** Re-keys a wake to the ask that replaced its own. Returns the new key, if it still waits. */
  private move(key: string, to: { id: number; project: string; lane: string }): string | undefined {
    const askId = to.id;
    const stateDir = this.w.o.stateDir;
    const next = wakeKey(this.server, askId);
    const held = claim(stateDir, key);
    if (!held) return undefined;
    const from = held.wake.askId;
    if (isWaiting(stateDir, next)) {
      held.wake.droppedReason = `ask ${from} was replaced by ask ${askId}, which has a wake of its own`;
      held.wake.finishedAt = new Date().toISOString();
      settle(stateDir, held, "dropped");
      this.w.say(`dropped the wake for ask ${from}: ${held.wake.droppedReason}`);
      return undefined;
    }
    held.wake.followed = [...(held.wake.followed ?? []), from];
    held.wake.askId = askId;
    held.wake.project = to.project;
    held.wake.lane = to.lane;
    settle(stateDir, held, "waiting", next);
    this.w.say(`ask ${from} was replaced by ask ${askId}; its wake now waits for ask ${askId}`);
    return next;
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
  // With /s, cmd removes the first and last quote of what follows /c, so the
  // command is wrapped whole; a command like `"C:\x y\agent.exe" go` keeps its own.
  // It must be passed verbatim (windowsVerbatimArguments).
  if (platform === "win32") return [env.ComSpec || "cmd.exe", "/d", "/s", "/c", `"${command}"`];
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
        SHOWBY_PROJECT: wake.project,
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
