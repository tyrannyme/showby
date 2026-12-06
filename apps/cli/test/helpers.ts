// Fakes for driving commands without a server or a subprocess.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ask, Letter, ShowbyClient } from "@showby/protocol";
import type { Context } from "../src/context.ts";
import { run } from "../src/run.ts";

export function tempDir(prefix = "showby-cli-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface Call {
  method: string;
  args: unknown[];
}

/**
 * A client whose methods come from `handlers`. Every call is recorded, and
 * an unhandled method throws so a test notices an unexpected request.
 */
export function fakeClient(
  handlers: Record<string, (...args: never[]) => unknown>,
  calls: Call[] = [],
  events?: string[],
): ShowbyClient & { calls: Call[] } {
  return new Proxy({ calls } as ShowbyClient & { calls: Call[] }, {
    get(target, prop) {
      if (prop === "calls") return calls;
      if (typeof prop !== "string" || prop === "then") return undefined;
      return async (...args: unknown[]) => {
        calls.push({ method: prop, args });
        events?.push(`call:${prop}`);
        const handler = handlers[prop];
        if (!handler) throw new Error(`unexpected call to ${prop}`);
        return (handler as (...a: unknown[]) => unknown)(...args);
      };
    },
  });
}

export interface Harness {
  ctx: Context;
  out: () => string;
  err: () => string;
  run: (argv: string[]) => Promise<number>;
}

export function harness(
  client: ShowbyClient,
  options: { env?: Record<string, string>; cwd?: string; events?: string[] } = {},
): Harness {
  let out = "";
  let err = "";
  const home = tempDir();
  const ctx: Context = {
    env: { SHOWBY_HOME: home, SHOWBY_PROJECT: "test", SHOWBY_LANE: "lane", ...options.env },
    cwd: options.cwd ?? home,
    stdout: {
      write: (text) => {
        out += text;
        options.events?.push("stdout");
      },
    },
    stderr: { write: (text) => void (err += text) },
    makeClient: () => client,
  };
  return { ctx, out: () => out, err: () => err, run: (argv) => run(argv, ctx) };
}

export function makeAsk(overrides: Partial<Ask> = {}): Ask {
  return {
    id: 7,
    kind: "ask",
    project: "test",
    lane: "lane",
    question: "Which one?",
    choices: [],
    files: [],
    state: "open",
    place: "window",
    price: 5,
    createdAt: "2026-01-01T00:00:00.000Z",
    queuedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeLetter(overrides: Partial<Letter> = {}): Letter {
  return {
    id: 1,
    project: "test",
    lane: "lane",
    askId: 7,
    question: "Which one?",
    kind: "verdict",
    verdict: {
      id: 1,
      askId: 7,
      at: "2026-01-01T00:00:00.000Z",
      answer: { kind: "choice", choice: 1 },
    },
    choiceLabel: "B",
    at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}
