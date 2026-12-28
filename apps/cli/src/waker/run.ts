// The waker: runs each stored wake's command when its ask's letter arrives.
// Answers that wake the same command close together run it once, for all of them.
// It never acks; the woken agent does.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { matchesPattern } from "@showby/core";
import {
  PATHS,
  type Letter,
  type Output,
  quoted,
  type ShowbyClient,
  takenBackWords,
} from "@showby/protocol";
import { selectedUrl } from "../config.ts";
import type { Out } from "../context.ts";
import { doorbellOf, questionCheck, questionOpen, sessionName, takenBackBell } from "./asker.ts";
import {
  addWake,
  readerOf,
  claim,
  hasWake,
  lastFinished,
  listFinished,
  readerLanes,
  waitAgain,
  keyOf,
  listHoldWakes,
  listWaiting,
  lockWaker,
  lookedAt,
  recover,
  rungFor,
  setRung,
  settle,
  wakeKey,
  type Claim,
  type RungAsk,
  type Stored,
  type Wake,
} from "./store.ts";

export interface LiveSocket {
  addEventListener(type: "open" | "close" | "pong", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  ping(): void;
  close(): void;
  /** Drops the connection without waiting for the other side. */
  terminate(): void;
}

export interface WakerOptions {
  stateDir: string;
  /** `token` is a wake's own, when it has one; otherwise the waker's own for that server. */
  clientFor: (server: string, token?: string) => ShowbyClient;
  tokenFor?: (server: string) => string | undefined;
  /** Opens a server's live socket. Defaults to a WebSocket to /api/live. */
  openLive?: (server: string, token: string | undefined) => LiveSocket;
  once?: boolean;
  signal?: AbortSignal;
  log?: Out;
  /** Runs one batch: wakes with the same command, each with its letter (none for a held ask's). */
  exec?: (batch: Wake[]) => Promise<number>;
  env?: Record<string, string | undefined>;
  maxAttempts?: number;
  backoffMs?: number;
  /** How often to look for new wake files. */
  scanMs?: number;
  /** How often to ping the live socket; one with no pong by the next ping is dead. */
  pingMs?: number;
  /** A batch runs once no answer has joined it for this long... */
  quietMs?: number;
  /** ...or this long after its first answer, whichever comes first. */
  maxWaitMs?: number;
  /** How long a doorbell waits before asking again whether its thread's question is answered. */
  questionMs?: number;
}

export interface WakerResult {
  ran: number;
  failed: number;
  checkFailed: boolean;
}

/** How often every wake is checked though the server said nothing, and how long a long-poll lasts. */
const SAFETY_MS = 5 * 60_000;
/**
 * A connection can die without closing, so the live socket is pinged this often. The ping is the
 * WebSocket protocol's own: Cloudflare answers it without waking the queue, and Bun by itself.
 */
const PING_MS = 25_000;
const MAX_BACKOFF_MS = 60_000;
/** Seconds each inbox request may hold when long-polling. */
const POLL_SECONDS = 25;
const QUIET_MS = 30_000;
/** How long a server whose wakes have all run is still listened to, for an answer taken back. */
const RECENT_MS = 7 * 24 * 60 * 60_000;
/**
 * A session rung for something it has not read is rung again for something new only this long
 * after its last ring, so a ring it missed (an interrupted turn, a ring taken as the answer to a
 * question) never silences it for good. Nothing rings without something new.
 */
export const RING_AGAIN_MS = 15 * 60_000;
const MAX_WAIT_MS = 120_000;
/**
 * T3 Code takes a message sent to a thread that waits on a question as the answer, so a doorbell
 * asks first and waits while one is open, asking again this often: as long as a batch waits for
 * its answers to stop coming, and cheap, since a check is one short `thread show`.
 */
const QUESTION_MS = 30_000;
/** How long T3 Code has to say; past it, the doorbell rings as it would without asking. */
const QUESTION_CHECK_MS = 5000;
/** Why a doorbell waits, in its record. */
export const OPEN_QUESTION = "the thread's open question";

export async function runWaker(options: WakerOptions): Promise<WakerResult> {
  const waker = new Waker(options);
  return options.once ? waker.once() : waker.forever();
}

export function liveUrl(server: string): string {
  return `${server.replace(/^http/, "ws")}${PATHS.live}`;
}

function openWebSocket(server: string, token: string | undefined): LiveSocket {
  // Bun's client may send headers, which a browser's cannot.
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  return new WebSocket(liveUrl(server), { headers }) as unknown as LiveSocket;
}

class Waker {
  readonly result: WakerResult = { ran: 0, failed: 0, checkFailed: false };
  private readonly links = new Map<string, Link>();
  /** Keys being run right now, so the scan does not start them twice. */
  private readonly running = new Set<string>();
  /** Sessions being rung right now: a session is rung by one batch at a time. */
  private readonly ringing = new Set<string>();
  /** Wakes started and not yet settled; each runs on its own, so a slow one holds up no other. */
  private readonly inflight = new Set<Promise<void>>();

  /** When each server's newest wake ran. */
  private readonly ranAt = new Map<string, number>();

  constructor(readonly o: WakerOptions) {
    for (const { wake } of listFinished(o.stateDir, "done")) this.ran(wake);
  }

  private ran({ server, finishedAt }: Wake): void {
    const at = Date.parse(finishedAt ?? "") || 0;
    this.ranAt.set(server, Math.max(at, this.ranAt.get(server) ?? 0));
  }

  isRunning(key: string): boolean {
    return this.running.has(key);
  }

  say(text: string): void {
    this.o.log?.write(`waker: ${text}\n`);
  }

  get stopped(): boolean {
    return this.o.signal?.aborted ?? false;
  }

  waitingFor(server: string): Stored[] {
    return listWaiting(this.o.stateDir).filter((stored) => stored.wake.server === server);
  }

  /** Every server with a waiting wake or a hold's wake, or whose wakes ran in the last week. */
  servers(waiting = listWaiting(this.o.stateDir)): Set<string> {
    const holds = listHoldWakes(this.o.stateDir).map((hold) => hold.server);
    const recent = [...this.ranAt]
      .filter(([, at]) => Date.now() - at < RECENT_MS)
      .map(([server]) => server);
    return new Set([...waiting.map((stored) => stored.wake.server), ...holds, ...recent]);
  }

  /** Holding the lock, no other waker is alive, so every claim in running/ was left by a dead one. */
  private lock(): (() => void) | undefined {
    const release = lockWaker(this.o.stateDir);
    if (release) recover(this.o.stateDir);
    return release;
  }

  private elsewhere(): WakerResult {
    this.say(`another waker is running for ${this.o.stateDir} and runs the wakes; this one stops`);
    return this.result;
  }

  async once(): Promise<WakerResult> {
    const release = this.lock();
    if (!release) return this.elsewhere();
    try {
      for (const server of this.servers()) {
        const link = new Link(this, server, this.o.tokenFor?.(server));
        await link.tidy();
        if (!(await link.check())) this.result.checkFailed = true;
      }
      this.runDue(true);
    } finally {
      await this.finish();
      release();
    }
    return this.result;
  }

  async forever(): Promise<WakerResult> {
    const release = this.lock();
    if (!release) return this.elsewhere();
    try {
      while (!this.stopped) {
        const waiting = listWaiting(this.o.stateDir);
        const servers = this.servers(waiting);
        for (const server of servers) {
          const token = this.o.tokenFor?.(server);
          let link = this.links.get(server);
          // A new login needs a fresh socket, clients and watch-scope checks.
          if (!link || link.token !== token) {
            link?.stop();
            link = new Link(this, server, token);
            this.links.set(server, link);
            link.start();
          }
          link.notice([
            ...waiting.filter((s) => s.wake.server === server).map((s) => s.key),
            ...listHoldWakes(this.o.stateDir)
              .filter((hold) => hold.server === server)
              .map((hold) => `hold:${hold.pattern}`),
          ]);
        }
        for (const [server, link] of this.links) {
          if (servers.has(server)) continue;
          link.stop();
          this.links.delete(server);
        }
        this.runDue();
        await sleep(this.o.scanMs ?? 1000, this.o.signal);
      }
    } finally {
      for (const link of this.links.values()) link.stop();
      this.links.clear();
      // Commands already started are waited for, so each is settled and none runs twice.
      await this.finish();
      release();
    }
    return this.result;
  }

  private async finish(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all(this.inflight);
  }

  /** A wake whose letter is kept, or a held ask's, is ready. Ready wakes for the same command
   * wait together, and run as one batch once the answers stop coming; `--once` runs them all now. */
  private runDue(flush = false): void {
    const batches = new Map<string, Stored[]>();
    const ready = listWaiting(this.o.stateDir).filter(
      ({ key, wake }) => (wake.letter || wake.held !== undefined) && !this.running.has(key),
    );
    // `--once` asks again about an open question at once; a retry after a failure still waits.
    const due = (wake: Wake) => dueIn(wake) <= 0 || (flush && wake.waitingFor !== undefined);
    for (const stored of ready) {
      if (!due(stored.wake)) continue;
      const key = batchKey(stored.wake);
      batches.set(key, [...(batches.get(key) ?? []), stored]);
    }
    // Answers waiting on the same open question go with any that is due, so one check covers them.
    for (const stored of ready) {
      const batch = batches.get(batchKey(stored.wake));
      if (batch && stored.wake.waitingFor !== undefined && !due(stored.wake)) batch.push(stored);
    }
    for (const batch of batches.values()) {
      const bell = bellOf(batch[0]!.wake);
      if (bell && this.ringing.has(bell)) continue;
      if (flush || this.ripe(batch)) this.start(batch, bell);
    }
  }

  /** A retry that is due runs at once and takes every answer waiting with it; so does an answer
   * taken back, since an agent may be acting on it. */
  private ripe(batch: Stored[]): boolean {
    if (batch.some((stored) => tookBack(stored.wake))) return true;
    if (batch.some((stored) => stored.wake.attempts)) return true;
    const times = batch.map((stored) => Date.parse(stored.wake.readyAt ?? stored.wake.createdAt));
    const now = Date.now();
    return (
      now - Math.max(...times) >= (this.o.quietMs ?? QUIET_MS) ||
      now - Math.min(...times) >= (this.o.maxWaitMs ?? MAX_WAIT_MS)
    );
  }

  /** Keeps the letter in its wake, which makes it ready; the scan runs it. */
  keep(stored: Stored, letter: Letter): void {
    if (this.running.has(stored.key)) return;
    const held = claim(this.o.stateDir, stored.key);
    if (!held) return;
    if (!held.wake.letter) {
      held.wake.letter = letter;
      held.wake.readyAt = new Date().toISOString();
    }
    settle(this.o.stateDir, held, "waiting");
  }

  /** Runs the batch without waiting for it, so a slow one holds up no other. */
  private start(batch: Stored[], bell: string | undefined): void {
    if (bell) this.ringing.add(bell);
    for (const stored of batch) this.running.add(stored.key);
    const run: Promise<void> = this.handle(batch)
      .catch((error) =>
        this.say(`the wake for ${asksOf(batch.map((s) => s.wake))} failed: ${message(error)}`),
      )
      .finally(() => {
        for (const stored of batch) this.running.delete(stored.key);
        if (bell) this.ringing.delete(bell);
        this.inflight.delete(run);
      });
    this.inflight.add(run);
  }

  private async handle(batch: Stored[]): Promise<void> {
    const claims: Claim[] = [];
    for (const stored of batch) {
      const held = claim(this.o.stateDir, stored.key);
      if (!held) continue; // another waker has it
      if (dueIn(held.wake) > 0 && held.wake.waitingFor === undefined) {
        // Another waker ran it and failed since we listed it; its retry waits.
        settle(this.o.stateDir, held, "waiting");
        continue;
      }
      claims.push(held);
    }
    // Oldest ask first, so the command reads them in order.
    claims.sort((a, b) => a.wake.askId - b.wake.askId);
    if (claims.length > 0) await this.runClaimed(claims);
  }

  /**
   * A session rung, less than RING_AGAIN_MS ago, for something it has not read yet is not rung
   * again: these wait with it, and `showby answers` prints them all when it looks. A ring that
   * failed never counted.
   */
  private async silence(claims: Claim[], session: string): Promise<boolean> {
    if (claims.some((held) => tookBack(held.wake))) return false;
    const first = claims[0]?.wake as Wake;
    const rung = rungFor(this.o.stateDir, first.server, session);
    const unread = await this.unread(first.server, session, rung.asks, rung.at, first.token);
    if (unread.length === 0) return false;
    const wakes = claims.map((held) => held.wake);
    // The time of the last ring stays: silence never extends it.
    setRung(this.o.stateDir, first.server, session, { at: rung.at, asks: covered(unread, wakes) });
    const now = new Date().toISOString();
    for (const held of claims) {
      held.wake.silent = true;
      held.wake.finishedAt = now;
      delete held.wake.nextAt;
      settle(this.o.stateDir, held, "done");
      this.ran(held.wake);
    }
    this.say(
      `did not ring for ${asksOf(wakes)}: ${session} has not read what it was rung for, and reads these with it`,
    );
    return true;
  }

  /**
   * What a session was rung for and has not read, as Showby says now: an ask still held that
   * `showby answers` has not listed there since, or an answer to its own ask not yet read. When
   * Showby cannot say, or the last ring was RING_AGAIN_MS ago or more, it rings.
   */
  private async unread(
    server: string,
    session: string,
    rung: RungAsk[],
    at: string | undefined,
    token?: string,
  ): Promise<RungAsk[]> {
    if (rung.length === 0 || !at || Date.now() - Date.parse(at) >= RING_AGAIN_MS) return [];
    // A wake without a token of its own is read with the waker's, as its inbox is.
    const client = this.o.clientFor(server, token ?? this.o.tokenFor?.(server));
    const looked = lookedAt(this.o.stateDir, server, session) ?? "";
    try {
      // Listing held asks needs the review scope; without it, only answers count.
      const held = await client.held().then(
        ({ asks }) => new Set(asks.map((ask) => ask.id)),
        () => new Set<number>(),
      );
      const unread: RungAsk[] = [];
      for (const ask of rung) {
        if (held.has(ask.askId) && ask.at > looked) unread.push(ask);
        else if (readerOf(this.o.stateDir, server, ask.askId) === session) {
          const where = { project: ask.project, lane: ask.lane, ask: ask.askId };
          const { letters } = await client.inbox(where);
          if (letters.some((letter) => letter.id <= (ask.letter ?? Infinity))) unread.push(ask);
        }
      }
      return unread;
    } catch (error) {
      this.say(
        `could not tell whether ${session} read what it was rung for, so it rings: ${message(error)}`,
      );
      return [];
    }
  }

  /** True while the doorbell's thread waits on a question; when T3 Code cannot say, it rings. */
  private async asking(door: { cli: string; thread: string }, cwd: string): Promise<boolean> {
    const open = await askingNow(door, cwd, this.o.env);
    if (open === undefined)
      this.say(
        `could not tell whether ${sessionName(`t3:${door.thread}`)} has an open question, so it rings`,
      );
    return open === true;
  }

  /** Not rung, and not counted as rung: the batch waits and asks again at its next check. */
  private waitForQuestion(claims: Claim[], door: { thread: string }): void {
    const fresh = claims.some((held) => held.wake.waitingFor === undefined);
    const ms = this.o.questionMs ?? QUESTION_MS;
    const nextAt = new Date(Date.now() + ms).toISOString();
    for (const held of claims) {
      held.wake.waitingFor = OPEN_QUESTION;
      held.wake.nextAt = nextAt;
      settle(this.o.stateDir, held, "waiting");
    }
    if (fresh)
      this.say(
        `did not ring yet for ${asksOf(claims.map((held) => held.wake))}: waiting for the open question in ${sessionName(`t3:${door.thread}`)} to be answered, since a message sent now would answer it. Checking again every ${Math.round(ms / 1000)}s.`,
      );
  }

  /**
   * Says that these answers are being given to a command, which reads them without marking them
   * read, so that one taken back later is told. One taken back meanwhile is not given: its wake
   * waits for the next. A Showby too old to know, or out of reach, changes nothing.
   */
  private async handOver(claims: Claim[]): Promise<Claim[]> {
    const ids = claims.flatMap(({ wake }) => (wake.letter ? [wake.letter.id] : []));
    if (ids.length === 0) return claims;
    const { server, token } = claims[0]!.wake;
    try {
      const client = this.o.clientFor(server, token ?? this.o.tokenFor?.(server));
      const { standing } = await client.handOver({ ids });
      const gone = claims.filter(({ wake }) => wake.letter && !standing.includes(wake.letter.id));
      for (const held of gone) {
        waitAgain(held.wake);
        settle(this.o.stateDir, held, "waiting");
      }
      return claims.filter((held) => !gone.includes(held));
    } catch {
      return claims;
    }
  }

  private async runClaimed(claimed: Claim[]): Promise<void> {
    let claims = claimed;
    // A doorbell's thread reads its answers itself, and marks them read.
    if (!claims[0]!.wake.doorbell) claims = await this.handOver(claims);
    if (claims.length === 0) return;
    const wakes = claims.map((held) => held.wake);
    const first = wakes[0] as Wake;
    const what = `${first.held === undefined ? "" : "the holder of "}${asksOf(wakes)}`;
    const bell = first.doorbell ? first.session : undefined;
    if (bell && (await this.silence(claims, bell))) return;
    const door = doorbellOf(first.command);
    if (door && (await this.asking(door, first.cwd))) return this.waitForQuestion(claims, door);
    for (const held of claims) delete held.wake.waitingFor;
    const exec = this.o.exec ?? ((batch: Wake[]) => shellExec(batch, this.o.env));
    let code: number;
    try {
      const taken = wakes.filter(tookBack).map((wake) => wake.askId);
      const told = bell && door && taken.length > 0 ? takenBackBell(door, taken) : undefined;
      code = await exec(told ? wakes.map((wake) => ({ ...wake, command: told })) : wakes);
    } catch (error) {
      this.say(`could not start the wake for ${asksOf(wakes)}: ${message(error)}`);
      code = -1;
    }
    const now = new Date().toISOString();
    if (code === 0) {
      for (const held of claims) {
        held.wake.lastExitCode = code;
        held.wake.finishedAt = now;
        delete held.wake.nextAt;
        settle(this.o.stateDir, held, "done");
        this.ran(held.wake);
        this.result.ran++;
      }
      // Rung: nothing it was rung for before was unread, so the ring covers these alone.
      if (bell)
        setRung(this.o.stateDir, first.server, bell, {
          at: new Date().toISOString(),
          asks: covered([], wakes),
        });
      this.say(`woke ${what}`);
      return;
    }
    const max = this.o.maxAttempts ?? 5;
    // The batch stays together: every wake in it waits as long as the one tried most.
    const attempts = Math.max(...wakes.map((wake) => wake.attempts ?? 0)) + 1;
    const delay = (this.o.backoffMs ?? 5000) * 2 ** (attempts - 1);
    let retrying = false;
    for (const held of claims) {
      const wake = held.wake;
      wake.lastExitCode = code;
      wake.attempts = (wake.attempts ?? 0) + 1;
      if (wake.attempts >= max) {
        wake.finishedAt = now;
        settle(this.o.stateDir, held, "failed");
        this.result.failed++;
        this.say(
          `gave up on the wake for ask ${wake.askId} after ${wake.attempts} tries (last exit code ${code}). Its record is in wakes/failed/${held.key}.json; run its command yourself: ${wake.command}`,
        );
        continue;
      }
      wake.nextAt = new Date(Date.now() + delay).toISOString();
      settle(this.o.stateDir, held, "waiting");
      retrying = true;
    }
    if (retrying)
      this.say(
        `the wake for ${what} exited with ${code}; trying again in ${Math.round(delay / 1000)}s (${attempts} of ${max})`,
      );
  }
}

/** The folder an ask was made in, or, when it is gone (a worktree removed since), the nearest one
 * above it that is still there. A command cannot start in a folder that is not. */
export function standing(cwd: string): string {
  let dir = cwd;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

/**
 * Whether the T3 Code thread a doorbell rings waits on a question now. Undefined when T3 Code
 * cannot say: an older CLI, an error, output it does not understand, or no answer in time.
 */
function askingNow(
  door: { cli: string; thread: string },
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): Promise<boolean | undefined> {
  const [file, ...args] = shellArgv(questionCheck(door), process.platform, env);
  return new Promise((resolve) => {
    let output = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file as string, args, {
        cwd: standing(cwd),
        env,
        stdio: ["ignore", "pipe", "ignore"],
        windowsVerbatimArguments: process.platform === "win32",
        windowsHide: true,
      });
    } catch {
      return resolve(undefined);
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve(undefined);
    }, QUESTION_CHECK_MS);
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
    child.once("error", () => (clearTimeout(timer), resolve(undefined)));
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? questionOpen(output) : undefined);
    });
  });
}

/** Its letter says that the person took their answer back. */
const tookBack = (wake: Wake) => wake.letter?.kind === "taken_back";

/** A doorbell's session, by server: what one ring at a time is kept for. */
function bellOf(wake: Wake): string | undefined {
  return wake.doorbell && wake.session ? JSON.stringify([wake.server, wake.session]) : undefined;
}

/** What a ring covers: the asks still unread, and these, once each. */
function covered(unread: RungAsk[], wakes: Wake[]): RungAsk[] {
  const at = new Date().toISOString();
  const asks = [...unread];
  for (const { askId, project, lane, letter } of wakes)
    if (!asks.some((ask) => ask.askId === askId))
      asks.push({ askId, project, lane, at, ...(letter ? { letter: letter.id } : {}) });
  return asks;
}

/** Wakes with the same command, run the same way, are one batch; a session's doorbell rings once
 * for its answers and its held asks alike. */
function batchKey(wake: Wake): string {
  if (wake.doorbell && wake.session)
    return JSON.stringify([wake.server, wake.token ?? "", "doorbell", wake.session]);
  return JSON.stringify([
    wake.server,
    wake.command,
    wake.cwd,
    wake.token ?? "",
    wake.held !== undefined,
    wake.session ?? "",
  ]);
}

/** "ask 7 in lane p/l", or "asks 7 (p/a), 8 (p/b)" for a batch. */
function asksOf(wakes: Wake[]): string {
  const [one] = wakes;
  if (wakes.length === 1 && one) return `ask ${one.askId} in lane ${one.project}/${one.lane}`;
  return `asks ${wakes.map((w) => `${w.askId} (${w.project}/${w.lane})`).join(", ")}`;
}

/** A lane, read with a wake's own token or, without one, the waker's. */
interface At {
  project: string;
  lane: string;
  token: string | undefined;
  /** Only this ask's letters: a long-poll for one wake, which old unread letters cannot end. */
  ask?: number;
}

const REFUSED = new Set(["forbidden", "unauthorized"]);

class Link {
  private readonly clients = new Map<string | undefined, ShowbyClient>();
  private socket: LiveSocket | undefined;
  private stopped = false;
  private failures = 0;
  private known = new Set<string>();
  /** A check is running; `again` asks for one more after it. */
  private checking: Promise<boolean> | undefined;
  private again = false;
  /** Tokens that turned out not to have the watch scope. */
  private readonly blind = new Set<string | undefined>();
  /** Tokens refused the held asks, said once each. */
  private readonly unheld = new Set<string | undefined>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private polling = false;
  private listened = false;
  /**
   * Nothing to follow and no socket: wait for a new wake or hold before connecting again, rather
   * than reconnecting at once over and over.
   */
  private idle = false;

  constructor(
    private readonly w: Waker,
    private readonly server: string,
    readonly token: string | undefined,
  ) {}

  private client(token: string | undefined): ShowbyClient {
    let client = this.clients.get(token);
    if (!client) {
      client = this.w.o.clientFor(this.server, token);
      this.clients.set(token, client);
    }
    return client;
  }

  private get done(): boolean {
    return this.stopped || this.w.stopped;
  }

  start(): void {
    void this.tidy();
    this.connect();
    const safety = () =>
      this.later(SAFETY_MS, async () => {
        await this.tidy();
        this.poke();
        safety();
      });
    safety();
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.closeSocket();
  }

  /** The scan saw these waiting wakes and holds; a new one gets a check of its own. */
  notice(seen: string[]): void {
    const keys = new Set(seen);
    const fresh = [...keys].some((key) => !this.known.has(key));
    this.known = keys;
    if (!fresh) return;
    this.poke();
    if (this.idle) {
      this.idle = false;
      this.connect();
    }
  }

  private later(ms: number, then: () => void): void {
    if (this.done) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.done) then();
    }, ms);
    this.timers.add(timer);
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
    // Every valid token hears every change, so one socket serves the wakes of all tokens.
    const token =
      this.token ??
      [...this.w.waitingFor(this.server).map((s) => s.wake), ...this.holds()].find((w) => w.token)
        ?.token;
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
      alive = true;
      if (!this.listened) this.w.say(`listening for changes at ${this.server}`);
      this.listened = true;
      this.failures = 0;
      this.poke();
    });
    socket.addEventListener("message", (event) => {
      if (current() && typeof event.data === "string" && /"seq"/.test(event.data)) this.poke();
    });
    const closed = () => {
      if (!current()) return;
      this.socket = undefined;
      if (opened) {
        // It was working: catch up on anything missed, then reconnect.
        this.poke();
        this.later(this.backoff(), () => this.connect());
      } else {
        void this.noSocket();
      }
    };
    socket.addEventListener("close", closed);

    let alive = false;
    socket.addEventListener("pong", () => (alive = true));
    const ping = () =>
      this.later(this.w.o.pingMs ?? PING_MS, () => {
        if (!current()) return;
        if (!alive) {
          this.w.say(`the live feed of ${this.server} went silent; connecting again`);
          closed();
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
        ping();
      });
    ping();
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
    if (await this.poll(Date.now() + SAFETY_MS)) this.idle = true;
    else this.connect();
  }

  /** Long-polls until then; true when it stopped early because nothing was left to follow. */
  private async poll(until: number): Promise<boolean> {
    this.polling = true;
    try {
      while (!this.done && Date.now() < until) {
        await this.readReopened();
        // One long-poll per waiting wake: a lane's inbox answers at once while it holds any
        // unread letter, and the waker acks none, so polling the lane would spin.
        const lanes = this.lanes(true);
        if (lanes.length === 0 && this.holds().length === 0) return !this.done;
        const started = Date.now();
        const answered = await Promise.all([
          ...lanes.map((at) => this.read(at, POLL_SECONDS)),
          this.readHeld(),
        ]);
        if (answered.includes(false)) await sleep(this.backoff(), this.w.o.signal);
        // A server that answers at once instead of holding must not make this spin; nor must
        // held asks, which have no request that holds.
        else if (Date.now() - started < 100)
          await sleep(lanes.length > 0 ? 500 : POLL_SECONDS * 1000, this.w.o.signal);
      }
      return false;
    } finally {
      this.polling = false;
    }
  }

  private holds() {
    return listHoldWakes(this.w.o.stateDir).filter((hold) => hold.server === this.server);
  }

  /** Each lane, within its project, with a waiting wake, once per token; or each wake's ask. */
  private lanes(perAsk = false): At[] {
    const lanes = new Map<string, At>();
    for (const stored of this.w.waitingFor(this.server)) {
      if (stored.wake.letter || stored.wake.held !== undefined) continue;
      const { project, lane, token = this.token, askId } = stored.wake;
      const ask = perAsk ? askId : undefined;
      lanes.set(JSON.stringify([token, project, lane, ask]), { project, lane, token, ask });
    }
    return [...lanes.values()];
  }

  poke(): void {
    if (!this.done && !this.polling) void this.check();
  }

  check(): Promise<boolean> {
    if (this.checking) {
      this.again = true;
      return this.checking;
    }
    this.checking = (async () => {
      let ok = true;
      do {
        this.again = false;
        await this.readReopened();
        for (const at of this.lanes()) if (!(await this.read(at))) ok = false;
        if (!(await this.readHeld())) ok = false;
      } while (this.again && !this.done);
      return ok;
    })().finally(() => (this.checking = undefined));
    return this.checking;
  }

  /**
   * An ask whose answer was taken back waits for a new one, so its wake waits again: one that ran
   * comes back, and one that has not run yet lets go of the old answer. A Showby too old to know
   * of it, or out of reach (which reading the lanes says), changes nothing.
   */
  private async readReopened(): Promise<void> {
    const tokens = this.w.waitingFor(this.server).map((stored) => stored.wake.token ?? this.token);
    for (const token of new Set([this.token, ...tokens])) {
      const asks = await this.client(token)
        .reopened()
        .then(
          (output) => output.asks,
          () => [],
        );
      if (this.done) return;
      for (const ask of asks) this.waitForNext(ask);
    }
  }

  private waitForNext(ask: Output<"reopened">["asks"][number]): void {
    const { stateDir } = this.w.o;
    const key = wakeKey(this.server, ask.id);
    if (this.w.isRunning(key)) return;
    const waiting = this.w.waitingFor(this.server).find((stored) => stored.key === key);
    if (waiting) {
      if (!waiting.wake.letter || ask.unread.includes(waiting.wake.letter.id)) return;
      const held = claim(stateDir, key);
      if (!held) return;
      waitAgain(held.wake);
      settle(stateDir, held, "waiting");
      return;
    }
    const wake = lastFinished(stateDir, key);
    if (!wake) return;
    waitAgain(wake);
    // Every letter it could run for is one it ran for already.
    if (!ask.open && !ask.unread.some((id) => id > wake.after!)) return;
    // A finished wake keeps no token; its session's lanes keep the one its ask was made with.
    const token =
      wake.session &&
      readerLanes(stateDir, this.server, wake.session).find(
        (lane) => lane.project === ask.project && lane.lane === ask.lane,
      )?.token;
    addWake(stateDir, { ...wake, ...(token ? { token } : {}) });
    this.w.say(`the answer to ask ${ask.id} was taken back; its wake waits for the next one`);
  }

  private async read(at: At, wait?: number): Promise<boolean> {
    const where = {
      project: at.project,
      lane: at.lane,
      ...(at.ask === undefined ? {} : { ask: at.ask }),
    };
    try {
      const { letters } = await this.client(at.token).inbox(
        wait === undefined ? where : { ...where, wait },
      );
      if (!this.done) this.deliver(letters, at.token);
      return true;
    } catch (error) {
      const lane = `${at.project}/${at.lane}`;
      this.w.say(
        REFUSED.has((error as { code?: string }).code ?? "")
          ? `${this.server} refused to show lane ${lane} with the token its wake uses: ${message(error)} Ask again with --wake and a token that may use the lane, or log in with one.`
          : `could not reach ${this.server} for lane ${lane}: ${message(error)}`,
      );
      return false;
    }
  }

  /** Each held ask a hold's wake matches gets a wake of its own, once, run by the scan with any
   * other held asks for the same command. */
  private async readHeld(): Promise<boolean> {
    const holds = this.holds();
    let ok = true;
    for (const token of new Set(holds.map((hold) => hold.token ?? this.token))) {
      if (this.unheld.has(token)) continue;
      let asks;
      try {
        ({ asks } = await this.client(token).held());
      } catch (error) {
        if (!REFUSED.has((error as { code?: string }).code ?? "")) {
          this.w.say(`could not read the held asks of ${this.server}: ${message(error)}`);
          ok = false;
          continue;
        }
        this.unheld.add(token);
        this.w.say(
          `${this.server} refused to list held asks with the token a hold's wake uses: ${message(error)} Hold with --wake again using a token with the "review" scope, or log in with one.`,
        );
        continue;
      }
      if (this.done) return ok;
      for (const ask of asks) {
        const where = `${ask.project}/${ask.lane}`;
        const hold = holds.find(
          (each) => (each.token ?? this.token) === token && matchesPattern(each.pattern, where),
        );
        if (!hold) continue;
        const wake: Wake = {
          server: this.server,
          project: ask.project,
          lane: ask.lane,
          askId: ask.id,
          command: hold.command,
          cwd: hold.cwd,
          createdAt: new Date().toISOString(),
          held: hold.pattern,
          ...(hold.token ? { token: hold.token } : {}),
          ...(hold.session ? { session: hold.session } : {}),
          ...(hold.doorbell ? { doorbell: true } : {}),
        };
        if (hasWake(this.w.o.stateDir, keyOf(wake))) continue;
        addWake(this.w.o.stateDir, wake);
        this.w.say(`ask ${ask.id} in lane ${where} is held; waking its holder`);
      }
    }
    return ok;
  }

  private deliver(letters: Letter[], token?: string): void {
    if (letters.length === 0) return;
    for (const stored of this.w.waitingFor(this.server)) {
      // A retry, or a held ask's wake, is run by the scan when due.
      if (stored.wake.letter || stored.wake.held !== undefined) continue;
      if ((stored.wake.token ?? this.token) !== token) continue;
      const letter = letters.find(
        (each) => each.askId === stored.wake.askId && each.id > (stored.wake.after ?? 0),
      );
      if (letter) this.w.keep(stored, letter);
    }
  }

  /** A withdrawn ask's wake is dropped, a superseded one's follows its replacement, and an answered
   * one's is dropped once its answer was read. Needs the watch scope; without it does nothing. */
  async tidy(): Promise<void> {
    try {
      await this.tidyEach();
    } catch (error) {
      this.w.say(`could not look up the asks of the wakes for ${this.server}: ${message(error)}`);
    }
  }

  private async tidyEach(): Promise<void> {
    for (const stored of this.w.waitingFor(this.server)) {
      const token = stored.wake.token ?? this.token;
      if (stored.wake.letter || stored.wake.held !== undefined) continue;
      if (this.done || this.blind.has(token)) continue;
      const client = this.client(token);
      let ask;
      try {
        ask = await this.follow(client, stored.wake.askId);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (REFUSED.has(code ?? "")) {
          this.blind.add(token);
          continue;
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
        const { letters } = await client.inbox({
          project: ask.project,
          lane: ask.lane,
          ask: ask.id,
        });
        if (letters.length === 0) this.drop(key, `the answer to ask ${ask.id} was already read`);
      }
    }
  }

  private async follow(
    client: ShowbyClient,
    id: number,
  ): Promise<{ id: number; state: string; project: string; lane: string }> {
    let { ask } = await client.getAsk({ id });
    for (
      let hops = 0;
      hops < 100 && ask.state === "superseded" && ask.replacedBy !== undefined;
      hops++
    ) {
      ({ ask } = await client.getAsk({ id: ask.replacedBy }));
      // Let a newer wake follow the rest of the chain itself.
      if (ask.state === "superseded" && hasWake(this.w.o.stateDir, wakeKey(this.server, ask.id)))
        break;
    }
    return ask;
  }

  /** Delivery can save a retry while cleanup is looking up the ask or its letter. */
  private claimForCleanup(key: string): Claim | undefined {
    if (this.done) return undefined;
    const held = claim(this.w.o.stateDir, key);
    if (!held?.wake.letter) return held;
    settle(this.w.o.stateDir, held, "waiting");
    return undefined;
  }

  private drop(key: string, reason: string): void {
    const held = this.claimForCleanup(key);
    if (held) this.retire(held, reason);
  }

  private retire(held: Claim, reason: string): void {
    held.wake.droppedReason = reason;
    held.wake.finishedAt = new Date().toISOString();
    settle(this.w.o.stateDir, held, "dropped");
    this.w.say(`dropped the wake for ask ${held.wake.askId}: ${reason}`);
  }

  private move(key: string, to: { id: number; project: string; lane: string }): string | undefined {
    const askId = to.id;
    const stateDir = this.w.o.stateDir;
    const next = wakeKey(this.server, askId);
    const held = this.claimForCleanup(key);
    if (!held) return undefined;
    const from = held.wake.askId;
    if (hasWake(stateDir, next)) {
      this.retire(held, `ask ${from} was replaced by ask ${askId}, which has a wake of its own`);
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

export function shellArgv(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  // With /s, cmd strips the first and last quote after /c, so the command is wrapped whole and
  // passed verbatim (windowsVerbatimArguments); `"C:\x y\agent.exe" go` keeps its own quotes.
  if (platform === "win32") return [env.ComSpec || "cmd.exe", "/d", "/s", "/c", `"${command}"`];
  return ["sh", "-c", command];
}

/** The answer's words: the text given with or instead of a choice, a return's reason, or that the
 * answer was taken back. */
function noteOf(letter: Letter | undefined): string {
  if (letter?.kind === "taken_back") return takenBackWords();
  const answer = letter?.verdict?.answer;
  return (answer && "text" in answer ? answer.text : undefined) ?? letter?.reason ?? "";
}

/** One line for an ask in SHOWBY_ASKS: `7 in p/l: "Yes", and wrote "Ship it"`. */
export function lineOf(wake: Wake): string {
  const where = `${wake.askId} in ${wake.project}/${wake.lane}`;
  const letter = wake.letter;
  if (!letter) return where;
  // A line break in the words is written as \n, so each ask stays on one line.
  const note = noteOf(letter).replace(/\r?\n/g, "\\n");
  if (letter.kind === "taken_back") return `${where}: ${note}`;
  if (letter.kind === "return") return `${where}: returned${note ? `, saying "${note}"` : ""}`;
  const choice = letter.choiceLabel;
  const names = (letter.verdict?.views ?? []).map((view) => view.label);
  // Only the names: the views themselves are in SHOWBY_LETTER, so the line stays one answer.
  const views = names.length > 0 ? `; sent with friends' views from ${names.join(", ")}` : "";
  // Only the choices remarked on: the remarks themselves are in SHOWBY_LETTER.
  const remarked = (letter.remarks ?? []).map((r) => r.label);
  const remarks = remarked.length > 0 ? `; with remarks on ${quoted(remarked)}` : "";
  const after = `${remarks}${views}`;
  const wrote = note ? `, and wrote "${note}"` : "";
  if (choice) return `${where}: "${choice}"${wrote}${after}`;
  if (letter.pickLabels) return `${where}: ${quoted(letter.pickLabels)}${wrote}${after}`;
  return `${where}: ${note ? `wrote "${note}"` : "answered"}${after}`;
}

const distinct = (values: string[]) => [...new Set(values)].join(" ");

/** The environment a batch's command sees. A batch of one reads exactly as a single wake. */
export function wakeEnv(
  batch: Wake[],
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const wake = batch[0] as Wake;
  const one = batch.length === 1 ? wake.letter : undefined;
  return {
    ...baseEnv,
    SHOWBY_ASK: batch.map((w) => w.askId).join(" "),
    SHOWBY_ASKS: batch.map(lineOf).join("\n"),
    SHOWBY_PROJECT: distinct(batch.map((w) => w.project)),
    SHOWBY_LANE: distinct(batch.map((w) => w.lane)),
    SHOWBY_URL: wake.server,
    SHOWBY_LETTER:
      batch.length === 1
        ? one
          ? JSON.stringify(one)
          : ""
        : JSON.stringify(batch.flatMap((w) => (w.letter ? [w.letter] : []))),
    // Each answer's own choice and words are in SHOWBY_ASKS; one choice cannot speak for several.
    // Several picks are one label per line, so a script written for one choice still compares whole lines.
    SHOWBY_CHOICE: one?.choiceLabel ?? one?.pickLabels?.join("\n") ?? "",
    SHOWBY_NOTE: noteOf(one),
    SHOWBY_HELD: distinct(batch.flatMap((w) => (w.held === undefined ? [] : [w.held]))),
    // A command that asks again must not take on the default wake of whoever started the waker.
    SHOWBY_WAKE: undefined,
    SHOWBY_TOKEN:
      wake.token ??
      (baseEnv.SHOWBY_TOKEN && selectedUrl({ env: baseEnv }) === wake.server
        ? baseEnv.SHOWBY_TOKEN
        : undefined),
  };
}

export function shellExec(
  batch: Wake[],
  baseEnv: Record<string, string | undefined> = process.env,
): Promise<number> {
  const wake = batch[0] as Wake;
  const [file, ...args] = shellArgv(wake.command, process.platform, baseEnv);
  return new Promise((resolve, reject) => {
    const child = spawn(file as string, args, {
      cwd: standing(wake.cwd),
      env: wakeEnv(batch, baseEnv),
      stdio: ["ignore", "inherit", "inherit"],
      windowsVerbatimArguments: process.platform === "win32",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}
