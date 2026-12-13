// The waker: runs each stored wake's command when its ask's letter arrives.
// It never acks; the woken agent does.
import { spawn } from "node:child_process";
import { matchesPattern } from "@showby/core";
import { PATHS, type Letter, type ShowbyClient } from "@showby/protocol";
import { selectedUrl } from "../config.ts";
import type { Out } from "../context.ts";
import {
  addWake,
  claim,
  hasWake,
  keyOf,
  listHoldWakes,
  listWaiting,
  lockWaker,
  recover,
  settle,
  wakeKey,
  type Claim,
  type Stored,
  type Wake,
} from "./store.ts";

export interface LiveSocket {
  addEventListener(type: "open" | "close", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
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
  /** `letter` is missing for a held ask's wake. */
  exec?: (wake: Wake, letter: Letter | undefined) => Promise<number>;
  env?: Record<string, string | undefined>;
  maxAttempts?: number;
  backoffMs?: number;
  /** How often to look for new wake files. */
  scanMs?: number;
}

export interface WakerResult {
  ran: number;
  failed: number;
  checkFailed: boolean;
}

/** How often every wake is checked though the server said nothing, and how long a long-poll lasts. */
const SAFETY_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60_000;
/** Seconds each inbox request may hold when long-polling. */
const POLL_SECONDS = 25;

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
  /** Wakes started and not yet settled; each runs on its own, so a slow one holds up no other. */
  private readonly inflight = new Set<Promise<void>>();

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

  /** Every server with a waiting wake or a hold's wake. */
  servers(waiting = listWaiting(this.o.stateDir)): Set<string> {
    const holds = listHoldWakes(this.o.stateDir).map((hold) => hold.server);
    return new Set([...waiting.map((stored) => stored.wake.server), ...holds]);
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
      this.runDue();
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

  /** Retries whose letter is already kept, and held asks' wakes, need no server once due. */
  private runDue(): void {
    for (const stored of listWaiting(this.o.stateDir)) {
      const { letter, held } = stored.wake;
      if ((letter || held !== undefined) && dueIn(stored.wake) <= 0) this.start(stored, letter);
    }
  }

  /** Runs the wake without waiting for it. */
  start(stored: Stored, letter: Letter | undefined): void {
    const run: Promise<void> = this.handle(stored, letter)
      .catch((error) => this.say(`the wake for ask ${stored.wake.askId} failed: ${message(error)}`))
      .finally(() => this.inflight.delete(run));
    this.inflight.add(run);
  }

  private async handle(stored: Stored, letter: Letter | undefined): Promise<void> {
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

  private async runClaimed(held: Claim, letter: Letter | undefined): Promise<void> {
    const wake = held.wake;
    const exec = this.o.exec ?? ((w: Wake, l?: Letter) => shellExec(w, l, this.o.env));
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
      this.say(
        `woke ${wake.held === undefined ? "" : "the holder of "}ask ${wake.askId} in lane ${wake.project}/${wake.lane}`,
      );
      return;
    }
    wake.attempts = (wake.attempts ?? 0) + 1;
    if (letter) wake.letter = letter;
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
    if (fresh) this.poke();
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
    await this.poll(Date.now() + SAFETY_MS);
    this.connect();
  }

  private async poll(until: number): Promise<void> {
    this.polling = true;
    try {
      while (!this.done && Date.now() < until) {
        // One long-poll per waiting wake: a lane's inbox answers at once while it holds any
        // unread letter, and the waker acks none, so polling the lane would spin.
        const lanes = this.lanes(true);
        if (lanes.length === 0 && this.holds().length === 0) return;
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
        for (const at of this.lanes()) if (!(await this.read(at))) ok = false;
        if (!(await this.readHeld())) ok = false;
      } while (this.again && !this.done);
      return ok;
    })().finally(() => (this.checking = undefined));
    return this.checking;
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

  /** Each held ask a hold's wake matches gets a wake of its own, once, run by the scan. */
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
      const letter = letters.find((each) => each.askId === stored.wake.askId);
      if (letter) this.w.start(stored, letter);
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

/** The answer's words: the text given with or instead of a choice, or a return's reason. */
function noteOf(letter: Letter | undefined): string {
  const answer = letter?.verdict?.answer;
  return (answer && "text" in answer ? answer.text : undefined) ?? letter?.reason ?? "";
}

export function shellExec(
  wake: Wake,
  letter: Letter | undefined,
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
        SHOWBY_LETTER: letter ? JSON.stringify(letter) : "",
        SHOWBY_CHOICE: letter?.choiceLabel ?? "",
        SHOWBY_NOTE: noteOf(letter),
        SHOWBY_HELD: wake.held ?? "",
        // A command that asks again must not take on the default wake of whoever started the waker.
        SHOWBY_WAKE: undefined,
        SHOWBY_TOKEN:
          wake.token ??
          (baseEnv.SHOWBY_TOKEN && selectedUrl({ env: baseEnv }) === wake.server
            ? baseEnv.SHOWBY_TOKEN
            : undefined),
      },
      stdio: ["ignore", "inherit", "inherit"],
      windowsVerbatimArguments: process.platform === "win32",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
}
