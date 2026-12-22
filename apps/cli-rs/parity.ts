// Run explicitly after cargo build --release. No installed CLI or user config.
import { VERSION } from "../cli/src/commands/local.ts";
import assert from "node:assert/strict";
import {
  chmodSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createCore } from "../../packages/core/src/index.ts";
import { createApp } from "../../packages/server/src/index.ts";
import { openSql } from "../cli/src/host/sql.ts";
import { diskBlobs } from "../cli/src/host/blobs.ts";
import {
  addWake,
  listFinished,
  listWaiting,
  lockWaker,
  rememberReader,
  rungFor,
  setHoldWake,
  setLooked,
  setRung,
  wakeKey,
  wakerRunning,
  type Wake,
} from "../cli/src/waker/store.ts";
import { makeAsk, makeLetter } from "../cli/test/helpers.ts";
import type { Letter } from "@showby/protocol";
import { deflateSync } from "node:zlib";
import {
  box,
  bytes as concat,
  el,
  f64,
  ftyp,
  mvhd,
  oggPage,
  streamInfo,
  u16le,
  u32be,
  u32le,
  zeros,
} from "../../packages/core/test/probe/fixtures.ts";

const root = mkdtempSync(join(tmpdir(), "showby-parity-"));
const home = join(root, "state");
const cwd = join(root, "repo");
const now = () => new Date("2026-01-01T00:00:00.000Z");
const rust = [
  join(import.meta.dir, "target/release/showby-rs" + (process.platform === "win32" ? ".exe" : "")),
];
const ts = [process.execPath, join(import.meta.dir, "../cli/src/main.ts")];
const token = "fixture-only-no-real-credentials";
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const requests: {
  method: string;
  path: string;
  auth: string | null;
  mime: string | null;
  raw?: string;
}[] = [];
type Reply = (path: string, input: Record<string, unknown>) => Response | undefined;
let intercept: Reply = () => undefined;
let app: ReturnType<typeof createApp>;
let live = false;
const sockets = new Set<Bun.ServerWebSocket<undefined>>();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  maxRequestBodySize: 40 * 1024 ** 2,
  async fetch(req, self) {
    const u = new URL(req.url);
    const path = u.pathname + u.search;
    const auth = req.headers.get("authorization");
    const mime = req.headers.get("content-type");
    if (path === "/api/live" && live && self.upgrade(req)) {
      requests.push({ method: req.method, path, auth, mime });
      return;
    }
    const bytes = new Uint8Array(await req.arrayBuffer());
    const raw = req.method === "PUT" ? hash(bytes) : new TextDecoder().decode(bytes);
    requests.push({ method: req.method, path, auth, mime, raw });
    const fixture = intercept(path, raw && mime === "application/json" ? JSON.parse(raw) : {});
    if (fixture) return fixture;
    return app.fetch(
      new Request(req.url, {
        method: req.method,
        headers: req.headers.toJSON(),
        body: bytes.length ? bytes : undefined,
      }),
    );
  },
  websocket: {
    open(ws) {
      sockets.add(ws);
      ws.send('{"seq":0}');
    },
    close(ws) {
      sockets.delete(ws);
    },
    message() {},
  },
});
const url = "http://127.0.0.1:" + server.port;
const env = {
  PATH: process.env.PATH,
  HOME: root,
  SHOWBY_HOME: home,
  SHOWBY_URL: url,
  SHOWBY_TOKEN: token,
  SHOWBY_PROJECT: "test",
  SHOWBY_LANE: "lane",
};
const fault = (code: string, message = "Refused.", status = 409) =>
  Response.json({ error: { code, message, hint: "A hint.", replacedBy: 12 } }, { status });
const ask = makeAsk();
const letter = makeLetter();
const ack = { acked: 1 };
const answers = [
  letter,
  makeLetter({ id: 2, askId: 8, kind: "return", reason: "Try again", verdict: undefined }),
  ...[
    { kind: "none", text: "Later" },
    { kind: "text", text: 'A "quote"\nand a newline' },
    { kind: "custom", control: "rating/score", value: { stars: 4 }, text: "Good" },
  ].map((answer, i) => ({
    ...letter,
    id: i + 3,
    askId: i + 9,
    verdict: { ...letter.verdict, answer },
  })),
];
function respond(routes: Record<string, unknown>): Reply {
  return (path) => {
    const value = routes[path.slice(5)];
    return value instanceof Response
      ? (value.clone() as Response)
      : value === undefined
        ? undefined
        : Response.json(value);
  };
}
const wake = (id = 7) => ({
  server: url,
  project: "test",
  lane: "lane",
  askId: id,
  command:
    'printf "%s\\n" "$SHOWBY_ASK" "$SHOWBY_PROJECT" "$SHOWBY_LANE" "$SHOWBY_URL" "$SHOWBY_LETTER" "$SHOWBY_TOKEN" > result',
  cwd,
  token: "wake-token",
  createdAt: now().toISOString(),
});
const setupWake = () => {
  addWake(home, wake());
};
type Scenario = {
  code?: number;
  env?: Record<string, string | undefined>;
  setup?: () => void | Promise<void>;
  stdin?: string;
  after?: () => unknown;
  reply?: Reply;
  lock?: boolean;
  open?: boolean;
};
function spawn(cli: string[], args: string[], extra: Scenario["env"] = {}, stdin?: string) {
  return Bun.spawn([...cli, ...args], {
    cwd,
    env: { ...env, ...extra },
    stdout: "pipe",
    stderr: "pipe",
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
  });
}
function reset(open = false) {
  for (const dir of [home, cwd, join(root, "blobs")]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(home);
  mkdirSync(cwd);
  writeFileSync(join(cwd, "a.png"), new Uint8Array([1, 0, 2, 255]));
  writeFileSync(join(cwd, "b.html"), "<b>Again</b>");
  const sql = openSql(":memory:");
  const core = createCore({ sql, now });
  core.migrate();
  app = createApp({
    core,
    blobs: diskBlobs(join(root, "blobs")),
    host: "local",
    version: VERSION,
    open,
    personToken: token,
    now,
  });
  requests.length = 0;
  return sql;
}
async function run(cli: string[], args: string[], s: Scenario) {
  const sql = reset(s.open);
  const unlock = s.lock ? lockWaker(home) : undefined;
  try {
    await s.setup?.();
    intercept = s.reply ?? (() => undefined);
    const proc = spawn(cli, args, s.env, s.stdin);
    const timer = setTimeout(() => proc.kill("SIGKILL"), 15000);
    try {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        proc.stdout.text(),
        proc.stderr.text(),
      ]);
      assert.equal(proc.signalCode, null, "command timed out or crashed");
      // The two reads in each of these commands run concurrently.
      const trace = [...requests];
      // status reads the held asks and the unseen fyis together.
      if (args[0] === "status")
        trace.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
      if (args[0] === "devices" || args[0] === "notify") {
        const last = trace.at(-1);
        const previous = trace.at(-2);
        if (
          last &&
          previous &&
          ((last.path === "/api/getSettings" && previous.path === "/api/listPushDevices") ||
            (last.path === "/api/listSessions" && previous.path === "/api/listPasskeys"))
        ) {
          trace.splice(-2, 2, last, previous);
        }
      }
      return { code, stdout, stderr, requests: trace, state: await s.after?.() };
    } finally {
      clearTimeout(timer);
    }
  } finally {
    unlock?.();
    sql.close();
  }
}
let passed = 0;
let failed = 0;
// PARITY_ONLY=<regex> runs only the cases whose arguments match, for working on a few.
const only = process.env.PARITY_ONLY ? new RegExp(process.env.PARITY_ONLY) : undefined;
const skip = (name: string) => only !== undefined && !only.test(name);
async function check(args: string[], s: Scenario = {}) {
  if (skip(args.join(" "))) return;
  try {
    const reference = await run(ts, args, s);
    const actual = await run(rust, args, s);
    // PARITY_SHOW=1 prints what the reference did, to see that a case shows what it means to.
    if (process.env.PARITY_SHOW) console.log(JSON.stringify(args), reference);
    assert.deepStrictEqual(actual, reference);
    assert.equal(reference.code, s.code ?? 0, reference.stderr);
    passed++;
  } catch (error) {
    failed++;
    console.error(JSON.stringify(args), error);
  }
}
const json = Response.json;
// The files saved under the state folder, attached ones included.
const downloaded = () => {
  const dir = join(home, "files");
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).toSorted() : [];
};
// The hold's wakes, each with its file's mode.
const holds = () => {
  const dir = join(home, "wakes/holds");
  if (!existsSync(dir)) return null;
  return readdirSync(dir).map((name) => {
    const { createdAt, ...data } = JSON.parse(readFileSync(join(dir, name), "utf8"));
    assert(Number.isFinite(Date.parse(createdAt)));
    return [name, data, statSync(join(dir, name)).mode & 0o777];
  });
};
async function suite() {
  await check([], { code: 1 });
  await check(["--version"]);
  await check(["--help"]);
  for (const name of readFileSync(join(import.meta.dir, "assets/help.txt"), "utf8").matchAll(
    /^### (\w+)$/gm,
  ))
    for (const args of [
      [name[1]!, "-h"],
      [name[1]!, "--help"],
      ["help", name[1]!],
    ])
      await check(args);
  for (const args of [
    ["unknown"],
    ["ask"],
    ["ask", "--bad"],
    ["ask", "-bad?", "a.png"],
    ["ask", "Q", "missing"],
    ["ask", "Q", "."],
    ["ask", "Q", "--choice"],
    ["ask", "Q", "--choice", "--json"],
    ["ask", "Q", "--options=x"],
    ["ask", "Q", "--choice", "Y", "--options"],
    ["ask", "Q", "a.png", "--label", "X", "--label", "Y"],
    ["ask", "Q", "a.png", "--after", "bad"],
    ["ask", "Q", "a.png", "--project", "x/y"],
    ["wait", "--ask", "x"],
    ["wait", "--timeout=-1"],
    ["show", "bad"],
    ["return", "7"],
    ["fyi"],
    ["login", "bad"],
  ])
    await check(args, { code: 1 });
  await check(["fyi", "😀".repeat(141)], { code: 2 });
  await check(["ask", "Ship?", "--choice", "Yes", "--choice=No", "--thing", "ship"]);
  await check([
    "ask",
    "What?",
    "a.png",
    "b.html",
    "a.png",
    "--options",
    "--label",
    "First",
    "--choice",
    "Keep both",
    "--after",
    "4",
    "--note",
    "A note",
    "--lane",
    "dev",
    "--project",
    "space here",
    "--json",
  ]);
  await check(["ask", "a".repeat(141), "a.png"]);
  await check(["ask", "--choice", "Y", "--", "-Q"]);
  // Each option may say what picking it means, right after it.
  await check([
    "ask",
    "Ship?",
    "--choice",
    "Yes",
    "--about",
    " Today ",
    "--choice",
    "No",
    "--json",
  ]);
  await check(["ask", "Ship?", "--choice", "Yes", "--about=Now", "--choice", "No"]);
  await check([
    "ask",
    "Which?",
    "a.png",
    "--about",
    "Plain",
    "b.html",
    "--options",
    "--label",
    "First",
    "--label",
    "Second",
    "--about",
    "Page",
    "--choice",
    "Keep both",
    "--about",
    "Try again",
  ]);
  for (const [args, code] of [
    [["Q", "--about", "x", "--choice", "Y"], 1],
    [["Q", "--choice", "Y", "--about", "a", "--about", "b"], 1],
    [["Q", "--choice", "Y", "--about", "  "], 1],
    [["Q", "--choice", "Y", "--about", "é".repeat(121)], 2],
    [["Q", "--choice", "Y", "--about", "😀".repeat(60)], 0],
    [["Q", "a.png", "--about", "x", "--choice", "Y"], 1],
    [["Q", "a.png", "b.html", "--options", "--about", "pic", "--label", "L", "--about", "page"], 0],
    [["Q", "a.png", "--about", "pic", "b.html", "--options", "--label", "L", "--about", "page"], 1],
  ] as const)
    await check(["ask", ...args], { code });
  // A note that goes through the options one by one is advised against.
  for (const note of [
    "A: ship now\nB: wait a day",
    "Shared context. (yes) means ship, (no) means wait",
    "Yes: ship. no: wait",
    "A:ship B:wait",
    "Only a: one",
  ])
    await check(["ask", "Ship?", "--choice", "Yes", "--choice", "No", "--note", note]);
  await check(["ask", "--choice", "Yes", "--", "--help"], {
    after: () => assert.equal(JSON.parse(requests[0]!.raw!).question, "--help"),
  });
  await check([
    "fyi",
    "  Done!  ",
    "a.png",
    "--label",
    "Screenshot",
    "--thing",
    "feature",
    "--json",
  ]);
  await check(["fyi", "Done"]);
  await check(["try", "--json"]);
  await check(["try"]);
  await check(["answers", "--peek"], { open: true, env: { SHOWBY_TOKEN: undefined } });
  await check(["answers", "--json"], {
    env: { SHOWBY_PROJECT: undefined, SHOWBY_LANE: undefined },
    setup() {
      mkdirSync(join(root, "main/.git/worktrees/feature"), { recursive: true });
      writeFileSync(join(cwd, ".git"), "gitdir: ../main/.git/worktrees/feature");
      writeFileSync(join(root, "main/.git/worktrees/feature/commondir"), "../..");
      writeFileSync(join(root, "main/.git/worktrees/feature/HEAD"), "ref: refs/heads/dev/sub\n");
    },
  });
  await check(["login", url + "///", "--token", token], {
    after: () => [
      readFileSync(join(home, "login.json"), "utf8"),
      statSync(join(home, "login.json")).mode & 0o777,
    ],
  });
  const saved = (login: string) => () =>
    writeFileSync(join(home, "login.json"), JSON.stringify({ url, token: login }));
  await check(["answers"], {
    env: { SHOWBY_URL: undefined, SHOWBY_TOKEN: undefined },
    setup: saved(token),
  });
  await check(["answers"], { code: 2, env: { SHOWBY_TOKEN: undefined }, setup: saved("invalid") });
  await check(["answers"], { code: 2, env: { SHOWBY_TOKEN: "invalid" } });
  await check(["answers"], {
    open: true,
    env: { SHOWBY_TOKEN: undefined },
    setup: () =>
      writeFileSync(
        join(home, "login.json"),
        JSON.stringify({ url: url + "/other", token: "must-not-leak" }),
      ),
  });
  await check(["answers"], { reply: respond({ inbox: new Response("not JSON") }), code: 1 });
  await check(["ask", "Q", "--choice", "Yes"], {
    code: 2,
    reply: respond({ ask: fault("lane_full") }),
  });
  await check(["ask", "Q", "a.png"], { code: 2, reply: () => new Response(null, { status: 403 }) });
  await check(["wait", "--timeout", "0", "--json"], { code: 3 });
  await check(["wait", "--timeout", "0.12"], { code: 3 });
  await check(["wait", "--ask", "313"], { code: 2 });
  for (const flags of [[], ["--json"], ["--peek"], ["--peek", "--json"]])
    await check(["answers", ...flags], { reply: respond({ inbox: { letters: answers }, ack }) });
  await check(["answers"], {
    reply: respond({ inbox: { letters: answers }, ack: fault("closed") }),
    code: 2,
  });
  await check(["wait", "--ask", "7", "--json"], {
    reply: respond({ getAsk: fault("forbidden"), inbox: { letters: [letter] }, ack }),
  });
  for (const state of ["withdrawn", "returned", "answered", "unseen"])
    await check(["wait", "--ask", "7"], {
      code: 2,
      reply: respond({
        getAsk: { ask: { ...ask, state, kind: state === "unseen" ? "fyi" : "ask" } },
        inbox: { letters: [] },
      }),
    });
  for (const argv of [["ask", "Q", "--choice", "Yes"], ["try"], ["wait", "--ask", "7"]]) {
    await check([...argv, ...(argv[0] === "wait" ? [] : ["--wait"]), "--json"], {
      reply: (path, q) => {
        if (path === "/api/ask") return json({ ask, replaced: [3], warnings: ["Test."] });
        if (path === "/api/getAsk")
          return json({
            ask:
              q.id === 7
                ? { ...ask, state: "superseded", replacedBy: 8 }
                : { ...ask, id: 8, state: "answered" },
          });
        if (path === "/api/inbox")
          return json({ letters: q.ask === 7 ? [] : [{ ...letter, askId: 8 }] });
        if (path === "/api/ack") return json(ack);
      },
    });
  }
  for (const withdrawn of [fault("conflict"), { ...ask, state: "withdrawn" }])
    await check(["fyi", "Done"], {
      code: 2,
      reply: respond({ ask: { ask, replaced: [], warnings: [] }, withdraw: withdrawn }),
    });
  for (const flags of [[], ["--json"]]) {
    await check(["status", ...flags], {
      reply: (path, q) =>
        path.endsWith("listAsks")
          ? json(
              q.before
                ? { asks: [makeAsk({ id: 1, state: "held" })] }
                : { asks: [ask, { ...ask, state: "unseen" }], next: 7 },
            )
          : undefined,
    });
    await check(["show", "7", ...flags], {
      reply: respond({
        getAsk: {
          ask: { ...ask, verdict: letter.verdict, choices: [{ label: "A" }, { label: "B" }] },
          history: [{ at: "then", type: "ask.created" }],
          takes: [1, 7],
        },
      }),
    });
    await check(["held", ...flags], {
      reply: respond({ held: { asks: [makeAsk({ state: "held", place: undefined })] } }),
    });
  }
  // An older server's `waitsOnFriend` is ignored: the ask is put back as any other. Sharing in
  // the history is said in words that name no friend; a kind the CLI does not know prints as it came.
  for (const flags of [[], ["--json"]])
    await check(["show", "7", ...flags], {
      reply: respond({
        getAsk: {
          ask: { ...ask, place: "snoozed", snoozedUntil: "tomorrow", waitsOnFriend: true },
          history: [
            "ask.created",
            "ask.shared",
            "ask.opinion",
            "ask.opinion_removed",
            "ask.unshared",
            "ask.someday",
          ].map((type, i) => ({ at: "then " + i, type })),
          takes: [],
        },
      }),
    });
  // Only the waiting asks are read, by state, page by page.
  const byState: Reply = (path, q) => {
    if (!path.endsWith("listAsks")) return undefined;
    if (q.state === "open")
      return json(
        q.before
          ? {
              asks: [
                makeAsk({ id: 2, kind: "quick", place: "window" }),
                // From an older server, which still says an ask waits on a friend.
                makeAsk({ id: 1, place: "snoozed", snoozedUntil: "tomorrow", waitsOnFriend: true }),
                makeAsk({ id: 0, place: "snoozed", waitsOnFriend: true }),
              ],
            }
          : { asks: [ask, makeAsk({ id: 5, place: "snoozed", snoozedUntil: "soon" })], next: 3 },
      );
    if (q.state === "held") return json({ asks: [makeAsk({ id: 6, state: "held" })] });

    return json({ asks: [makeAsk({ id: 4, kind: "fyi", state: "unseen" })] });
  };
  for (const flags of [[], ["--json"]]) await check(["status", ...flags], { reply: byState });
  await check(["status"], {
    reply: (path) => (path.endsWith("listAsks") ? json({ asks: [] }) : undefined),
  });
  await check(["status"], {
    code: 2,
    reply: respond({ listAsks: fault("forbidden", "Requires watch."), inbox: { letters: [] } }),
  });
  await check(["status"], { code: 2, reply: respond({ listAsks: fault("forbidden", "No.") }) });
  // Friends' views and attached files print under an answer, never as it.
  const file = { name: "notes.txt", kind: "page", size: 2048, blob: hash(Buffer.from("x")) };
  const views = [
    { label: "Aris", choice: 1, choiceLabel: "Not yet", text: "Too dark" },
    { label: "Bo", choice: "none" },
    { label: "Cy", text: 'Say "why"' },
    { label: "Di", choice: 0 },
    { label: "Ed" },
  ];
  const viewed = [
    { ...letter, verdict: { ...letter.verdict, views } },
    {
      ...letter,
      id: 2,
      askId: 8,
      verdict: { ...letter.verdict, id: 2, answer: { kind: "not_now", files: [file] } },
    },
    {
      ...letter,
      id: 3,
      askId: 9,
      verdict: { ...letter.verdict, id: 3, answer: { kind: "text", text: "", files: [file] } },
    },
  ];
  for (const flags of [["--peek"], ["--json", "--peek"]])
    await check(["answers", ...flags], {
      reply: (path) => {
        if (path === "/api/inbox") return json({ letters: viewed });
        if (path.startsWith("/api/answers/")) return new Response("x");
      },
      after: () => existsSync(join(home, "files/9/answer/notes.txt")),
    });
  // Several picks read as every pick's label, a friend's too; without labels, by number.
  const picked = {
    ...letter,
    id: 4,
    askId: 10,
    choiceLabel: undefined,
    pickLabels: ["Islands", "Rivers"],
    // Remarks on choices print one line each, naming the choice, picked or not.
    remarks: [
      { choice: 1, label: "Ring", text: "too thin" },
      { choice: 2, label: "Rivers", text: 'shorter, "like the first"' },
    ],
    verdict: {
      ...letter.verdict,
      id: 4,
      answer: {
        kind: "picks",
        picks: [0, 2],
        text: "Rivers most",
        remarks: [
          { choice: 1, text: "too thin" },
          { choice: 2, text: 'shorter, "like the first"' },
        ],
      },
      views: [
        { label: "Aris", picks: [1], pickLabels: ["Ring"] },
        { label: "Bo", picks: [0] },
      ],
    },
  };
  const unnamed = { ...picked, id: 5, askId: 11, pickLabels: undefined };
  for (const flags of [["--peek"], ["--json", "--peek"]])
    await check(["answers", ...flags], {
      reply: respond({ inbox: { letters: [picked, unnamed] } }),
    });
  for (const flags of [[], ["--json"]])
    await check(["show", "10", ...flags], {
      reply: respond({
        getAsk: {
          ask: {
            ...ask,
            id: 10,
            state: "answered",
            choices: [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }],
            multi: true,
            verdict: picked.verdict,
          },
          history: [],
          takes: [],
        },
      }),
    });
  // An error the client does not recognise says only its status.
  for (const error of [
    { code: "forbidden", hint: "A hint." },
    { message: "No code.", hint: "A hint.", replacedBy: 3 },
    { code: 7, message: "Odd code." },
    { code: "made_up", message: "Unknown.", hint: "A hint." },
  ])
    for (const status of [403, 418, 503])
      await check(["show", "7"], {
        reply: respond({ getAsk: Response.json({ error }, { status }) }),
        code: status === 403 ? 2 : 1,
      });
  // The files attached to an answer are saved where the agent reads them, or said to be missing.
  const download = (ok: boolean) => (path: string) => {
    if (path === "/api/inbox") return json({ letters: viewed });
    if (path === "/api/ack") return json(ack);
    if (path.startsWith("/api/answers/") || path.startsWith("/api/files/"))
      return ok ? new Response("x") : fault("not_found", "Gone.", 404);
  };
  for (const ok of [true, false]) {
    await check(["answers"], { reply: download(ok), after: downloaded });
    await check(["wait", "--json"], { reply: download(ok), after: downloaded });
  }
  for (const flags of [[], ["--json"], ["--out", "here"]])
    await check(["files", "9", ...flags], {
      reply: (path) => {
        if (path === "/api/getAsk")
          return json({
            ask: { ...ask, id: 9, verdict: viewed[2]!.verdict },
            history: [],
            takes: [],
          });
        if (path.startsWith("/api/answers/") || path.startsWith("/api/files/"))
          return new Response("x");
      },
      after: () => [
        downloaded(),
        existsSync(join(cwd, "here"))
          ? readdirSync(join(cwd, "here"), { recursive: true }).map(String).toSorted()
          : null,
      ],
    });
  for (const answer of [
    { kind: "choice", choice: 0, text: "Go", files: [file] },
    { kind: "not_now", files: [file] },
    { kind: "custom", control: "rate", value: { stars: [1, 2] } },
  ])
    await check(["show", "7"], {
      reply: respond({
        getAsk: {
          ask: {
            ...ask,
            choices: [{ label: "A", description: "The first" }, { label: "B" }],
            files: [{ name: "a.mp4", index: 0, kind: "clip", blob: "x", duration: 2.0005 }],
            verdict: { ...letter.verdict, answer, views },
          },
          history: [],
          takes: [7],
        },
      }),
    });
  await check(["status"], {
    code: 2,
    reply: respond({
      listAsks: fault("forbidden", "Requires watch."),
      inbox: { letters: [letter] },
    }),
  });
  for (const cmd of ["release", "return", "withdraw"])
    await check(
      [
        cmd,
        "7",
        "--project",
        "ignored/*",
        ...(cmd === "release"
          ? ["--question", "New?"]
          : cmd === "return"
            ? ["--reason", "Redo"]
            : []),
      ],
      { reply: respond({ [cmd]: ask }) },
    );
  for (const argv of [["ask", "Q", "--choice", "Yes"], ["try"]]) {
    for (const state of ["withdrawn", "answered", "returned"]) {
      await check([...argv, "--wait"], {
        code: 2,
        reply: respond({
          ask: { ask, replaced: [], warnings: [] },
          getAsk: { ask: { ...ask, state } },
          inbox: { letters: [] },
        }),
      });
    }
  }
  await check(["ask", "Send?", "--choice", "Y", "--wait"], {
    reply: respond({
      ask: { ask, replaced: [2], warnings: [] },
      inbox: { letters: [letter] },
      ack,
    }),
  });
  await check(["ask", "Send?", "--choice", "Y", "--thing", "ship"], {
    setup: () =>
      writeFileSync(
        join(home, "icon-hints.json"),
        JSON.stringify({ [url + " test"]: new Date().toISOString() }),
      ),
  });
  await check(["wait", "--ask", "7", "--timeout", "0"], {
    code: 3,
    reply: respond({ getAsk: { ask }, inbox: { letters: [] } }),
  });
  await check(["answers"], {
    env: {
      SHOWBY_HOME: undefined,
      XDG_DATA_HOME: join(root, "data"),
      SHOWBY_PROJECT: undefined,
      SHOWBY_LANE: undefined,
    },
    setup() {
      mkdirSync(join(cwd, ".git"));
      writeFileSync(join(cwd, ".git/HEAD"), "1234567890abcdef");
    },
  });
  await check(["login", url, "--token", "invalid"]);
  await check(["login", url], { open: true });
  await check(["settings"]);
  await check(["settings", "--json"]);
  await check(["settings", "set", "laneLimit", "6"]);
  await check(["settings", "set", "windowSeconds", "900"], { code: 1 });
  await check(["settings", "set", "notNowMinutes", "900000"], { code: 1 });
  await check(["hold", "test/*"]);
  await check(["hold", "bad"], { code: 1 });
  // A hold's wake runs for each ask the pattern holds; it is listed and removed with the hold.
  await check(["hold", "test/*", "--wake", "echo held"], { lock: true, after: holds });
  await check(["hold", "test/*", "--wake", "echo held"], {
    lock: true,
    env: { SHOWBY_URL: undefined },
    setup: () => {
      writeFileSync(join(home, "login.json"), JSON.stringify({ url, token }));
    },
    reply: respond({ getSettings: { heldLanes: ["test/*"] } }),
    after: holds,
  });
  for (const args of [["--wake", "  "], ["--wake="]])
    await check(["hold", "bad", ...args], { code: 1 });
  // Held in a T3 Code thread, the thread is rung; a --wake of its own keeps the session only.
  const thread = { T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: "/opt/t3 code/t3" };
  for (const args of [
    [],
    ["--wake", "echo mine"],
    ["--no-wake"],
    ["--wake", "/bin/t3 thread send parent 'look'"],
  ])
    await check(["hold", "test/*", ...args], { lock: true, env: thread, after: holds });
  await check(["hold", "test/*", "--no-wake", "--wake", "x"], { code: 1 });
  const held = () => {
    setHoldWake(home, {
      server: url,
      pattern: "test/*",
      command: "echo held",
      cwd,
      createdAt: now().toISOString(),
    });
    setHoldWake(home, {
      server: url + "/x",
      pattern: "other/*",
      command: "echo other",
      cwd,
      createdAt: now().toISOString(),
    });
  };
  await check(["unhold", "test/*"], {
    setup: held,
    reply: respond({ getSettings: { heldLanes: ["test/*"] } }),
    after: holds,
  });
  for (const flags of [[], ["--json"]])
    await check(["held", ...flags], {
      setup: held,
      reply: respond({ held: { asks: [makeAsk({ state: "held", place: undefined })] } }),
    });
  await check(["unhold", "test/*"], { reply: respond({ getSettings: { heldLanes: ["test/*"] } }) });
  await check(["unhold", "unknown/*"], { code: 1 });
  await check(["projects"]);
  const project = { name: "my game", open: 3, inWindow: 1, held: 1, focused: true };
  await check(["projects"], { reply: respond({ listProjects: { projects: [project] } }) });
  await check(["projects", "--json"]);
  await check(["pause", "my game"], {
    reply: respond({ queue: { focus: "my game" }, setProject: project }),
  });
  await check(["resume", "my game"], { reply: respond({ setProject: project }) });
  await check(["focus", "my game"], { reply: respond({ setFocus: { focus: "my game" } }) });
  await check(["focus", "--off"]);
  await check(["project", "icon", "a.png", "--person"], {
    reply: respond({ setProjectIcon: { project: "test", icon: { setBy: "person" } } }),
  });
  await check(["project", "icon", "--clear", "--json"], {
    reply: respond({ clearProjectIcon: { project: "test" } }),
  });
  await check(["project", "icon", "--clear"], {
    reply: respond({ clearProjectIcon: fault("forbidden") }),
    code: 2,
  });
  await notifications();
  await access();
  await plugins();
  await themes();
  await backdrops();
  await opener();
  await downloads();
  await wakes();
  await hall();
  await parts();
  await media();
  await maps();
  await snoozes();
  // A ready wake waits for its batch: 30 seconds without another answer, unless it is a retry.
  // The first three start as retries, so they run at once; the last waits out the quiet.
  for (const mode of ["socket", "poll", "change-server", "quiet"] as const) {
    if (skip("waker follow " + mode)) continue;
    try {
      const reference = await follow(ts, mode);
      const actual = await follow(rust, mode);
      assert.deepStrictEqual(actual, reference);
      passed++;
    } catch (error) {
      failed++;
      console.error("waker", mode, error);
    }
  }
}
// Snoozing: asks made on the fresh server first, then put back and brought back by both clients.
const call = async (operation: string, input: unknown) => {
  const response = await app.fetch(
    new Request(url + "/api/" + operation, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result;
};
async function snoozes() {
  const asks = async () => {
    const make = (lane: string, thing: string) =>
      call("ask", {
        project: "test",
        lane,
        question: thing + "?",
        files: [],
        thing,
        choices: [{ label: "Y" }],
      });
    await make("sound", "drum");
    await make("sound", "choir");
    await make("art", "logo");
    // The person put the choir back themselves, for longer than any agent asks.
    await call("answer", { id: 2, verdict: { kind: "not_now", minutes: 600 } });
  };
  await check(["snooze", "1", "#3", "--for", "1h30m"], { setup: asks });
  await check(["snooze", "--lane", "sound", "--for", "20m"], { setup: asks });
  await check(["snooze", "--lane", "sound", "--project", "test", "--for", "2d", "--json"], {
    setup: asks,
  });
  await check(["snooze", "--mine", "--for", "1h"], { code: 2 });
  await check(["snooze", "2", "--for", "1h"], { setup: asks, code: 2 });
  await check(["snooze", "9", "--for", "1h"], { setup: asks, code: 1 });
  await check(["unsnooze", "--lane", "sound"], {
    setup: async () => {
      await asks();
      await call("snoozeAsks", { ids: [1], minutes: 30 });
    },
  });
  await check(["unsnooze", "2", "--json"], { setup: asks, code: 2 });
  await check(["show", "2"], { setup: asks });
  await check(["status", "--lane", "sound"], { setup: asks });
  await check([
    "ask",
    "Loud?",
    "--choice",
    "Y",
    "--thing",
    "t",
    "--snooze-for",
    "45m",
    "--no-wake",
  ]);
  await check(["ask", "Loud?", "--choice", "Y", "--snooze-until", "23:59", "--no-wake"], {
    code: 2,
    reply: respond({
      ask: { ask, replaced: [], warnings: [] },
      withdraw: { ...ask, state: "withdrawn" },
    }),
  });
  await check(["snooze", "4", "--until", "6:30pm"], {
    reply: respond({
      snoozeAsks: {
        asks: [{ ...ask, snoozedUntil: "2031-03-04T05:06:00.000Z", snoozedBy: "person" }],
        left: [],
      },
    }),
  });
  await check(["unsnooze", "4"], {
    code: 2,
    reply: respond({
      unsnoozeAsks: fault("not_found", 'There is no operation called "unsnoozeAsks".', 404),
    }),
  });
  for (const argv of [
    ["snooze", "--for", "1h"],
    ["snooze", "4"],
    ["snooze", "4", "--lane", "x", "--for", "1h"],
    ["snooze", "--mine", "--lane", "x", "--for", "1h"],
    ["snooze", "--lane", " ", "--for", "1h"],
    ["snooze", "x4", "--for", "1h"],
    ["snooze", "4", "--for", "soon"],
    ["snooze", "4", "--for", "0m"],
    ["snooze", "4", "--for", "1h", "--until", "18:00"],
    ["snooze", "4", "--until", "25:00"],
    ["snooze", "4", "--until", "2001-01-01 09:00"],
    ["snooze", "4", "--until", "2099-01-01T00:00:00Z"],
    ["snooze", "4", "--until", "2026-02-30 09:00"],
    ["unsnooze"],
    ["ask", "Q", "--choice", "Y", "--snooze-for", "1h", "--snooze-until", "18:00"],
    ["ask", "Q", "--choice", "Y", "--snooze-until", "later"],
  ])
    await check(argv, {
      code:
        argv.includes("2001-01-01 09:00") ||
        argv.includes("2099-01-01T00:00:00Z") ||
        argv.includes("0m")
          ? 2
          : 1,
    });
}
// Maps are edited on the fresh server before each case, as the person and as another agent.
const mapCall = async (operation: string, input: Record<string, unknown>) => {
  const response = await app.fetch(
    new Request(url + "/api/" + operation, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ project: "test", map: "plan", ...input }),
    }),
  );
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result;
};
const mapEdit = async (edits: unknown[], lane?: string, map = "plan") =>
  (await mapCall("editMap", { map, ...(lane ? { lane } : {}), edits })) as {
    ids: number[];
    map: { id: number; rev: number };
  };
const putBlob = (bytes: Uint8Array) =>
  app.fetch(
    new Request(url + "/api/blobs/" + hash(bytes), {
      method: "PUT",
      headers: { authorization: "Bearer " + token },
      body: bytes,
    }),
  );
const mapReads = () => readFileSync(join(home, "map-reads.json"), "utf8");
// Every file under a folder with a hash of its bytes, to compare what was saved byte for byte.
const saved = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true })
        .map(String)
        .toSorted()
        .map((name) => {
          const path = join(dir, name);
          return statSync(path).isDirectory() ? name : [name, hash(readFileSync(path))];
        })
    : null;
// A WebP of one kind of chunk, its size in the chunk's own words.
const webpOf = (kind: string, body: number[]) =>
  concat("RIFF", u32le(30), "WEBP", kind, u32le(10), body, zeros(10));
async function maps() {
  const dot = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  // Frame #1 "Music" holds #2 and #3, linked by #4; #5 is loose, #6 overlaps it, #7 and #8 are removed.
  const plan = async () => {
    writeFileSync(join(cwd, "dot.png"), dot);
    await mapEdit([
      { op: "frame", ref: "m", title: "Music" },
      { op: "add", ref: "a", text: "Drums per phase\n- one\n- two", frame: "m" },
      { op: "add", text: "Choir", frame: "m", link: ["a"] },
    ]);
    await mapEdit([{ op: "add", text: "Loose **words**", x: 900, y: 600 }], "other");
    await mapEdit([
      { op: "add", text: "On top", x: 950, y: 620 },
      { op: "add", text: "Gone", x: 2000, y: 0 },
      { op: "frame", title: "Old", x: 3000, y: 0 },
    ]);
    await mapEdit([
      { op: "remove", id: 7 },
      { op: "remove", id: 8 },
    ]);
  };
  await check(["map", "list"]);
  await check(["map", "list", "--project", "other"]);
  await check(["map", "list", "--json"], { setup: plan });
  await check(["map", "list"], { setup: plan });
  await check(["map", "show", "plan"], { setup: plan, after: mapReads });
  await check(["map", "show", "test/plan", "--json"], { setup: plan, after: mapReads });
  await check(["map", "show", "nothing"], { code: 2 });
  await check(["map", "show", "nothing", "--json"], { code: 1 });
  await check(["map", "show", "plan"], {
    setup: async () => {
      await mapEdit([{ op: "frame", title: "Empty" }]);
      await mapEdit([{ op: "remove", id: 1 }]);
    },
  });
  await check(["map", "add", "plan", "First note"], { after: mapReads });
  await check(
    ["map", "add", "test/plan", "  Two  ", "--frame", "Music", "--link", "2", "--link=#3"],
    {
      setup: plan,
    },
  );
  await check(["map", "add", "plan", "--file", "dot.png", "--below", "#2"], { setup: plan });
  await check(["map", "add", "plan", "Placed", "--at", "950.5,-3", "--json"], { setup: plan });
  await check(["map", "add", "plan", "Near", "--near", "5", "--lane", "dev"], { setup: plan });
  await check(["map", "edit", "plan", "2", "New words"], { setup: plan });
  await check(["map", "edit", "plan", "#1", "Renamed"], { setup: plan });
  // A note of words takes no file; a picture's note takes a new one.
  await check(["map", "edit", "plan", "2", "--file", "dot.png"], { setup: plan, code: 1 });
  await check(["map", "edit", "plan", "9", "--file", "dot.gif"], {
    setup: async () => {
      await plan();
      writeFileSync(
        join(cwd, "dot.gif"),
        Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
      );
      await putBlob(dot);
      await mapEdit([{ op: "add", file: { name: "dot.png", blob: hash(dot) } }]);
    },
  });
  await check(["map", "move", "plan", "2", "--out"], { setup: plan });
  await check(["map", "move", "plan", "5", "--frame", "1"], { setup: plan });
  await check(["map", "move", "plan", "3", "--at", "0,0"], { setup: plan });
  await check(["map", "move", "plan", "1", "--at", "900,560"], { setup: plan });
  await check(["map", "move", "plan", "2", "--near", "5", "--json"], { setup: plan });
  await check(["map", "link", "plan", "2", "5"], { setup: plan });
  await check(["map", "unlink", "plan", "4"], { setup: plan });
  await check(["map", "unlink", "plan", "3", "#2"], { setup: plan });
  await check(["map", "frame", "plan", "Ideas", "5", "#6", "--at", "600,0"], { setup: plan });
  await check(["map", "frame", "plan", "Empty"], { setup: plan });
  await check(["map", "remove", "plan", "2", "5"], { setup: plan });
  await check(["map", "restore", "plan", "7", "8"], { setup: plan });
  const edits = [
    { op: "frame", ref: "s", title: " Sound " },
    { op: "add", ref: "d", text: "Drums", frame: "s", extra: true },
    { op: "add", text: "Bass", frame: "s", link: ["d", 2] },
    { op: "add", file: "dot.png", near: "d" },
    { op: "move", id: 5, frame: null },
    { op: "link", from: 2, to: 6 },
    { op: "unlink", id: 4 },
    { op: "edit", id: 1, title: "Beat" },
    { op: "remove", id: 3 },
    { op: "restore", id: 7 },
  ];
  const file = (name: string, text: string) => async () => {
    await plan();
    writeFileSync(join(cwd, name), text);
  };
  await check(["map", "apply", "plan", "edits.json"], {
    setup: file("edits.json", JSON.stringify(edits)),
  });
  await check(["map", "apply", "plan", "-", "--json"], {
    setup: plan,
    stdin: JSON.stringify({ op: "add", text: "One from stdin" }),
  });
  // Read, then the person changes #2: this agent's edit to it is refused until it reads again.
  await check(["map", "edit", "plan", "1", "Mine"], {
    code: 2,
    setup: async () => {
      const { map } = await mapEdit([{ op: "add", text: "Words" }], "lane");
      writeFileSync(
        join(home, "map-reads.json"),
        JSON.stringify({ [url + " test/plan lane"]: map.rev }),
      );
      await mapEdit([{ op: "edit", id: 1, text: "The person's" }]);
    },
    after: mapReads,
  });
  // A change by someone else to another note keeps the old read.
  await check(["map", "add", "plan", "More"], {
    setup: async () => {
      const { map } = await mapEdit([{ op: "add", text: "Words" }], "lane");
      writeFileSync(
        join(home, "map-reads.json"),
        JSON.stringify({ [url + " test/plan lane"]: map.rev }),
      );
      await mapEdit([{ op: "add", text: "The person's" }]);
    },
    after: mapReads,
  });

  // A picture and a clip, captioned, on the plan: #9 and #10; #11 a removed picture.
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const pictures = async () => {
    await plan();
    writeFileSync(join(cwd, "dot.gif"), gif);
    await putBlob(dot);
    await putBlob(gif);
    await mapEdit([
      { op: "add", file: { name: "dot.png", blob: hash(dot) }, caption: "A dot", x: 0, y: 900 },
      { op: "add", file: { name: "Dot.PNG", blob: hash(gif) }, w: 300, x: 400, y: 900 },
      { op: "add", file: { name: "gone.gif", blob: hash(gif) }, x: 800, y: 900 },
    ]);
    await mapEdit([{ op: "remove", id: 11 }]);
  };
  const where = () => [saved(join(home, "files")), saved(join(cwd, "here"))];
  await check(["map", "show", "plan"], { setup: pictures });
  await check(["map", "show", "plan", "--json"], { setup: pictures });
  await check(["map", "files", "plan"], { setup: pictures, after: where });
  await check(["map", "files", "plan", "--json"], { setup: pictures, after: where });
  await check(["map", "files", "test/plan", "#11", "9", "--out", "here"], {
    setup: pictures,
    after: where,
  });
  await check(["map", "files", "plan", "--out=here", "--json"], { setup: pictures, after: where });
  // A file of the same name is kept when its bytes are the same, refused when they differ,
  // and replaced with --force.
  const there = (bytes: Uint8Array) => async () => {
    await pictures();
    mkdirSync(join(cwd, "here"));
    // dot.png and Dot.PNG share a name, so each is saved under its place.
    writeFileSync(join(cwd, "here/0-dot.png"), bytes);
  };
  await check(["map", "files", "plan", "--out", "here"], { setup: there(dot), after: where });
  await check(["map", "files", "plan", "--out", "here"], {
    code: 2,
    setup: there(gif),
    after: where,
  });
  await check(["map", "files", "plan", "--out", "here", "--force"], {
    setup: there(gif),
    after: where,
  });
  await check(["map", "files", "plan", "2"], { code: 2, setup: pictures });
  await check(["map", "files", "plan", "99"], { code: 2, setup: pictures });
  await check(["map", "files", "plan"], { code: 2, setup: plan });
  await check(["map", "files", "nothing"], { code: 1 });
  await check(["map", "files", "plan", "x"], { code: 1, setup: pictures });
  await check(["map", "files", "plan", "9"], {
    code: 1,
    setup: pictures,
    reply: (path) => (path.startsWith("/api/maps/") ? fault("not_found", "Gone.", 404) : undefined),
    after: where,
  });
  // A frame's colour, and a link turned around by linking its notes the other way.
  await check(["map", "frame", "plan", "Ideas", "5", "--color", " Rose "], { setup: plan });
  await check(["map", "frame", "plan", "Ideas", "--color", "green"], { code: 1, setup: plan });
  await check(["map", "edit", "plan", "1", "--color", "ochre"], { setup: plan });
  await check(["map", "edit", "plan", "#1", "Beat", "--color=TEAL", "--json"], { setup: plan });
  await check(["map", "edit", "plan", "1", "--color", "green"], { code: 1, setup: plan });
  await check(["map", "edit", "plan", "2", "--color", "teal"], { code: 1, setup: plan });
  await check(["map", "edit", "plan", "2", "Words", "--color", "teal"], { setup: plan });
  await check(["map", "edit", "plan", "9", "Cap", "--color", "teal"], { setup: pictures });
  await check(["map", "link", "plan", "3", "2"], { setup: plan });
  await check(["map", "add", "plan", "Linked", "--link", "2", "--link", "5"], { setup: plan });
  await check(["map", "apply", "plan", "edits.json"], {
    setup: file(
      "edits.json",
      JSON.stringify([
        { op: "frame", ref: "f", title: "Coloured", color: " Violet ", notes: [5] },
        { op: "frame", title: "Next" },
        { op: "edit", id: 1, color: "SLATE" },
        { op: "edit", id: "f", title: "Again", color: "sienna" },
        { op: "link", from: 3, to: 2 },
      ]),
    ),
  });
  for (const text of [
    '[{"op":"frame","title":"x","color":5}]',
    '[{"op":"edit","id":1,"color":"' + "x".repeat(41) + '"}]',
    '[{"op":"edit","id":1,"color":"mauve"}]',
  ])
    await check(["map", "apply", "plan", "bad.json"], { code: 1, setup: file("bad.json", text) });
  // Captions and widths on the command line.
  await check(["map", "add", "plan", "--file", "dot.png", "A caption", "--width", "300"], {
    setup: plan,
  });
  await check(["map", "add", "plan", "--file", "dot.png", "--width", "0x1A0", "--json"], {
    setup: plan,
  });
  await check(["map", "add", "plan", "--file", "dot.png", "--width", "abc"], {
    code: 1,
    setup: plan,
  });
  await check(["map", "add", "plan", "--file", "dot.png", "x".repeat(141)], {
    code: 1,
    setup: plan,
  });
  await check(["map", "add", "plan", "Words", "--width", "300"], { code: 1, setup: plan });
  await check(["map", "edit", "plan", "9", "  New caption  "], { setup: pictures });
  await check(["map", "edit", "plan", "9", ""], { setup: pictures });
  await check(["map", "edit", "plan", "#10", "--width", "420"], { setup: pictures });
  await check(["map", "edit", "plan", "10", "Both", "--width", "900", "--file", "dot.gif"], {
    setup: pictures,
  });
  await check(["map", "edit", "plan", "9", "--width", "-5"], { code: 1, setup: pictures });
  await check(["map", "edit", "plan", "9", "--width=-5"], { code: 1, setup: pictures });
  await check(["map", "edit", "plan", "9", "--width=", "Cap"], { code: 1, setup: pictures });
  await check(["map", "edit", "plan", "2", "--width", "300"], { code: 1, setup: pictures });
  await check(["map", "edit", "plan", "2", "Caption", "--file", "dot.png"], {
    code: 1,
    setup: pictures,
  });
  await check(["map", "edit", "plan", "9", "--json", "Cap"], { setup: pictures });
  await check(["map", "apply", "plan", "edits.json"], {
    setup: async () => {
      await pictures();
      writeFileSync(
        join(cwd, "edits.json"),
        JSON.stringify([
          { op: "add", file: "dot.png", caption: " Applied ", w: 500 },
          { op: "edit", id: 9, caption: "" },
          { op: "edit", id: 10, w: 200.5 },
          { op: "edit", id: 9, file: "dot.gif", caption: "New", w: 636 },
        ]),
      );
    },
  });
  for (const text of [
    '[{"op":"add","text":"x","caption":5,"w":0}]',
    '[{"op":"edit","id":9,"caption":"' + "x".repeat(141) + '","w":100001}]',
    '[{"op":"edit","id":9,"w":"wide"},{"op":"add","text":"x","w":-1}]',
  ])
    await check(["map", "apply", "plan", "bad.json"], {
      code: 1,
      setup: async () => {
        await pictures();
        writeFileSync(join(cwd, "bad.json"), text);
      },
    });
  // Delete, undelete, and the list of deleted maps.
  const other = () => mapEdit([{ op: "add", text: "Other" }], undefined, "other map");
  const deleted = async () => {
    await plan();
    await other();
    await mapCall("deleteMap", {});
  };
  await check(["map", "delete", "plan"], { setup: plan });
  await check(["map", "delete", "test/plan", "--json", "--lane", "dev"], { setup: plan });
  await check(["map", "delete", "plan"], { setup: deleted });
  await check(["map", "delete", "nothing"], { code: 1 });
  await check(["map", "undelete", "plan"], { setup: deleted });
  await check(["map", "undelete", "plan", "--json"], { setup: deleted });
  await check(["map", "undelete", "plan"], { setup: plan });
  await check(["map", "list"], { setup: deleted });
  await check(["map", "list", "--deleted"], { setup: deleted });
  await check(["map", "list", "--deleted", "--json"], { setup: deleted });
  await check(["map", "list", "--deleted"], { setup: plan });
  await check(["map", "list", "--deleted", "--project", "other"], { setup: deleted });
  await check(["map", "list"], {
    setup: async () => {
      await plan();
      await mapCall("deleteMap", {});
    },
  });
  await check(["map", "list", "--project", "test"], {
    setup: async () => {
      await plan();
      await mapCall("deleteMap", { lane: "other" });
    },
  });
  for (const args of [
    ["show", "plan"],
    ["show", "plan", "--json"],
    ["add", "plan", "More"],
    ["files", "plan"],
    ["rename", "plan", "Song"],
  ])
    await check(["map", ...args], { code: 2, setup: deleted });
  // Rename: the old name still finds it, and a read under it is found by the map's id.
  await check(["map", "rename", "plan", "  Song  "], { setup: plan });
  await check(["map", "rename", "test/plan", "Song and dance", "--json"], { setup: plan });
  await check(["map", "rename", "plan", "other map"], {
    code: 2,
    setup: async () => {
      await plan();
      await other();
    },
  });
  await check(["map", "rename", "plan", "other map"], { code: 2, setup: deleted });
  await check(["map", "rename", "nothing", "Song"], { code: 1 });
  const renamed = async () => {
    await plan();
    await mapCall("renameMap", { to: "Song" });
  };
  await check(["map", "show", "plan"], { setup: renamed, after: mapReads });
  await check(["map", "show", "Song", "--json"], { setup: renamed, after: mapReads });
  await check(["map", "add", "plan", "After"], { setup: renamed, after: mapReads });
  // Read as "plan", renamed by the person, then changed by them: the read is found by its id,
  // so the edit to what they changed is refused.
  await check(["map", "edit", "Song", "1", "Mine"], {
    code: 2,
    setup: async () => {
      const { map } = await mapEdit([{ op: "add", text: "Words" }], "lane");
      writeFileSync(
        join(home, "map-reads.json"),
        JSON.stringify({
          [url + " test/plan lane"]: map.rev,
          [url + " map " + map.id + " lane"]: map.rev,
        }),
      );
      await mapCall("renameMap", { to: "Song" });
      await mapEdit([{ op: "edit", id: 1, text: "The person's" }], undefined, "Song");
    },
    after: mapReads,
  });
  await check(["map", "add", "Song", "Mine"], {
    setup: async () => {
      const { map } = await mapEdit([{ op: "add", text: "Words" }], "lane");
      writeFileSync(
        join(home, "map-reads.json"),
        JSON.stringify({ [url + " map " + map.id + " lane"]: map.rev }),
      );
      await mapCall("renameMap", { to: "Song" });
    },
    after: mapReads,
  });
  // The address is the server's, without a trailing slash, with each part encoded.
  await check(["map", "add", "Ünïcode & more!'()~ #?%", "Note"]);
  await check(["map", "add", "space here/Ünï & more (1)", "Note", "--json"], {
    env: { SHOWBY_URL: url + "/" },
  });
  await check(["map", "add", "plan", "--file", "b.html"], { code: 2 });
  for (const [name, text] of [
    ["bad.json", "not json"],
    ["bad.json", "[]"],
    ["bad.json", '[{"op":"add","text":"Fine"},{"op":"zap"}]'],
    ["bad.json", '{"op":"add","text":" ","ref":5,"frame":0,"x":"1","link":[1,""]}'],
    ["bad.json", '[{"op":"frame","notes":"x"},{"op":"link","from":1.5}]'],
    ["bad.json", '[{"op":"add","file":{"name":"a","blob":"zz","width":0}},null]'],
  ])
    await check(["map", "apply", "plan", name!], { code: 1, setup: file(name!, text!) });
  for (const text of malformed)
    await check(["map", "apply", "plan", "bad.json"], {
      code: 1,
      setup: async () => {
        await plan();
        writeFileSync(join(cwd, "bad.json"), text);
      },
    });
  for (const text of ["\ufeff[]", "\ufeffnope", "[,"])
    await check(["map", "apply", "plan", "-"], { code: 1, stdin: text, setup: plan });
  for (const args of [
    [],
    ["wrong"],
    ["--json"],
    ["show"],
    ["show", "a/b/c"],
    ["show", "a*"],
    ["show", "x".repeat(61)],
    ["add", "plan"],
    ["add", "plan", "a", "b"],
    ["add", "plan", "--width", "300"],
    ["frame", "plan", "T", "--color"],
    ["list", "--deleted=yes"],
    ["files"],
    ["files", "plan", "--out"],
    ["files", "plan", "--force=yes"],
    ["move", "plan", "2", "--force"],
    ["rename"],
    ["rename", "plan"],
    ["rename", "plan", "a", "b"],
    ["rename", "plan", "a/b"],
    ["rename", "plan", "a*"],
    ["rename", "plan", "  "],
    ["rename", "plan", "x".repeat(61)],
    ["delete"],
    ["undelete", "a*"],
    ["add", "plan", "x", "--near", "1", "--below", "2", "--at", "1,1"],
    ["add", "plan", "x", "--at", "1"],
    ["add", "plan", "x", "--at", "1,2,3"],
    ["add", "plan", "x", "--at", "a,2"],
    ["add", "plan", "x", "--link", "abc"],
    ["add", "plan", "x", "--near", "Music"],
    ["add", "plan", "x", "--bad"],
    ["add", "plan", "x", "--frame"],
    ["add", "plan", "x", "--out=yes"],
    ["add", "plan", "--file", "missing.png"],
    ["add", "plan", "--file", "."],
    ["edit", "plan"],
    ["edit", "plan", "2"],
    ["edit", "plan", "2", "a", "b"],
    ["move", "plan"],
    ["move", "plan", "2"],
    ["move", "plan", "2", "--out", "--frame", "1"],
    ["link", "plan", "2"],
    ["unlink", "plan"],
    ["unlink", "plan", "x"],
    ["frame", "plan"],
    ["frame", "plan", "T", "x"],
    ["remove", "plan"],
    ["restore", "plan", "2", "y"],
    ["apply", "plan"],
    ["apply", "plan", "missing.json"],
  ])
    await check(["map", ...args], { code: 1 });
  await check(["map", "add", "plan", "x", "--project", "a*b"], { code: 1 });
}
async function downloads() {
  const bytes = Buffer.from("The file.");
  const files = ["A.png", "a.PNG", "0-a.png", "../notes.txt", "café.txt", "cafe\u0301.txt"].map(
    (name, index) => ({
      name,
      index,
      kind: "picture",
      label: "file " + index,
      blob: hash(bytes),
    }),
  );
  const reply: Reply = (path) =>
    path === "/api/getAsk" ? json({ ask: { ...ask, files } }) : new Response(bytes);
  const existing = join(home, "files/7/0-0-A.png");
  const place = (data: Uint8Array | string) => () => {
    mkdirSync(join(home, "files/7"), { recursive: true });
    writeFileSync(existing, data);
  };
  await check(["files", "7", "--out", "pictures", "--json"], {
    reply,
    after: () => readFileSync(join(cwd, "pictures/1-a.PNG"), "utf8"),
  });
  await check(["files", "7"], { reply, setup: place(bytes) });
  await check(["files", "7"], { reply, setup: place("different"), code: 2 });
  await check(["files", "7", "--force"], {
    reply,
    setup: place("different"),
    after: () => readFileSync(existing, "utf8"),
  });
  await check(["files", "7"], {
    code: 2,
    reply: (path, q) => {
      if (path.endsWith("/7/0")) place("other")();
      return reply(path, q);
    },
    after: () => readFileSync(existing, "utf8"),
  });
}
function done() {
  const finished = listFinished(home, "done")[0]!.wake;
  assert(!finished.token);
  assert(!JSON.stringify(requests).includes("/api/ack"));
  return [readFileSync(join(cwd, "result"), "utf8"), finished.followed];
}
const seen = (path: string, key: string) =>
  requests.some((r) => r.path === "/api/" + path && r.auth === "Bearer " + key);
// The first waiting wake, without its time.
const storedWake = () => {
  const found = listWaiting(home)[0];
  if (!found) return null;
  const { createdAt, ...data } = found.wake;
  assert(Number.isFinite(Date.parse(createdAt)));
  return { key: found.key, data };
};
const defaults = (value: unknown) => () =>
  writeFileSync(join(home, "default-wakes.json"), JSON.stringify(value));
// The default wakes file and its mode.
const defaultWakes = () =>
  existsSync(join(home, "default-wakes.json"))
    ? [
        readFileSync(join(home, "default-wakes.json"), "utf8"),
        statSync(join(home, "default-wakes.json")).mode & 0o777,
      ]
    : null;
// What the wake commands wrote, the wakes settled in a folder, and those still waiting.
const settledIn = (folder: "done" | "failed" | "dropped") => () => [
  existsSync(join(cwd, "result")) ? readFileSync(join(cwd, "result"), "utf8") : null,
  listFinished(home, folder)
    .map(({ wake: w }) => [w.askId, w.attempts, w.lastExitCode, w.held, w.token])
    .toSorted(),
  listWaiting(home)
    .map(({ key, wake: w }) => [key, w.askId, w.attempts, w.held, !!w.letter])
    .toSorted(),
];
async function wakes() {
  await check(["ask", "Q", "--choice", "Y", "--wake", "echo do-not-send", "--json"], {
    lock: true,
    after() {
      const stored = listWaiting(home)[0]!;
      const { createdAt, ...data } = stored.wake;
      assert(Number.isFinite(Date.parse(createdAt)));
      assert(!JSON.stringify(requests).includes("do-not-send"));
      assert.equal(statSync(join(home, "wakes", stored.key + ".json")).mode & 0o777, 0o600);
      return { key: stored.key, data };
    },
  });
  // An ask names no wake: it takes SHOWBY_WAKE, then its lane's default, then its project's.
  for (const [args, extra, setup] of [
    [[], { SHOWBY_WAKE: "echo from-env" }, undefined],
    [["--json"], {}, defaults({ test: "echo project", "test/lane": "echo lane" })],
    [[], {}, defaults({ test: "echo project", "test/other": "echo lane" })],
    [["--no-wake"], { SHOWBY_WAKE: "echo from-env" }, defaults({ test: "echo project" })],
    [["--wake", "echo mine"], { SHOWBY_WAKE: "echo from-env" }, undefined],
    [["--wake", ""], { SHOWBY_WAKE: "echo from-env" }, undefined],
    [[], {}, () => writeFileSync(join(home, "default-wakes.json"), "not json")],
  ] as const)
    await check(["ask", "Q", "--choice", "Y", ...args], {
      lock: true,
      env: extra,
      setup,
      after: storedWake,
    });
  // An ask made in a T3 Code thread wakes that thread before any default, and remembers its asker.
  const thread = { T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: "/opt/t3 code/t3" };
  const asker = () => {
    const path = join(home, "wakes/askers", wakeKey(url, 7));
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  for (const [args, extra] of [
    [[], thread],
    [["--json"], thread],
    [["--wake", "echo mine"], thread],
    [["--no-wake"], thread],
    [[], { ...thread, SHOWBY_WAKE: "echo from-env" }],
    [[], { T3CODE_THREAD_ID: " it's ", T3CODE_CLI_PATH: "t3" }],
    [[], { T3CODE_THREAD_ID: "thread-a" }],
    [[], { CLAUDE_CODE_SESSION_ID: "s-1" }],
    [[], { CODEX_THREAD_ID: "c-1", T3CODE_THREAD_ID: "  " }],
  ] as const)
    await check(["ask", "Q", "--choice", "Y", ...args], {
      lock: true,
      env: extra,
      setup: defaults({ test: "echo project" }),
      after: () => [storedWake(), asker()],
    });
  // A wake that sends to one T3 Code thread makes that thread the reader, and its doorbell.
  const readers = () => {
    const dir = join(home, "wakes/readers");
    if (!existsSync(dir)) return null;
    return readdirSync(dir, { recursive: true })
      .map(String)
      .toSorted()
      .map((name) =>
        name.endsWith(".json") ? [name, readFileSync(join(dir, name), "utf8").trim()] : [name],
      );
  };
  for (const [wakeArg, extra] of [
    ["/bin/t3 thread send parent 'Run showby answers'", thread],
    ['t3 thread send "thread:delegated-task:p" go', thread],
    ["t3 thread  send\t'it'\\''s' hi", {}],
    ["t3 thread send a x; t3 thread send b y", thread],
    ['t3 thread send "$T3CODE_THREAD_ID" hi', thread],
    ["t3 thread send ; t3 thread send q", thread],
    ["printf x >> log; t3 thread send parent hi", thread],
    ["t3 thread send --wait parent hi", thread],
    ['ntfy publish x "thread send failed"', thread],
    ["t3 thread send parent", thread],
    ['t3 thread send "a b" "hi there" more', thread],
    ["xthread send a", thread],
    ["/bin/t3 thread send parent 'x'", { ...thread, SHOWBY_TOKEN: token }],
  ] as const)
    await check(["ask", "Q", "--choice", "Y", "--wake", wakeArg], {
      lock: true,
      env: extra,
      after: () => [storedWake(), asker(), readers()],
    });
  // In a session, answers reads only its own answers and those whose asker is not known.
  const askers = () => {
    mkdirSync(join(home, "wakes/askers"), { recursive: true });
    for (const [id, who] of [
      [7, "t3:thread-a"],
      [8, "t3:thread-b"],
      [10, "t3:thread-b"],
      [11, "claude-code:s-1"],
      [12, "codex:c-1"],
    ] as const)
      writeFileSync(join(home, "wakes/askers", wakeKey(url, id)), JSON.stringify(who));
  };
  const four = [7, 8, 9, 10].map((id) => ({ ...letter, id, askId: id }));
  // Another tool's session is named as its tool names it, not by Showby's key.
  const others = [11, 12].map((id) => ({ ...letter, id, askId: id }));
  for (const [args, extra, letters] of [
    [[], { T3CODE_THREAD_ID: "thread-a" }, others],
    [[], { T3CODE_THREAD_ID: "thread-a" }, [others[0]]],
    [[], { T3CODE_THREAD_ID: "thread-a" }, four],
    [["--json"], { T3CODE_THREAD_ID: "thread-a" }, four],
    [[], { T3CODE_THREAD_ID: "thread-c" }, four],
    [["--peek"], { T3CODE_THREAD_ID: "thread-c" }, [four[1]]],
    [["--json"], { T3CODE_THREAD_ID: "thread-b" }, [four[1]]],
    [[], {}, four],
  ] as const)
    await check(["answers", ...args], {
      env: extra,
      setup: askers,
      reply: respond({ inbox: { letters }, ack: { acked: 1 } }),
    });
  // With nothing unread, answers names what was read in the last day, but not another session's.
  const read = [8, 9, 7].map((askId) => ({ askId, readAt: "2026-01-01T10:00:00.000Z" }));
  for (const [args, extra, letters] of [
    [[], {}, []],
    [["--json"], {}, []],
    [[], {}, four],
    [["--json"], {}, four],
    [[], { T3CODE_THREAD_ID: "thread-a" }, []],
    [["--json"], { T3CODE_THREAD_ID: "thread-a" }, []],
    [[], { T3CODE_THREAD_ID: "thread-a" }, [four[1]]],
  ] as const)
    await check(["answers", ...args], {
      env: extra,
      setup: askers,
      reply: respond({ inbox: { letters, read }, ack: { acked: 1 } }),
    });
  // In a session that holds lanes, answers lists the asks still held for its second look.
  const holder = () => {
    askers();
    for (const [pattern, session] of [
      ["test/*", "t3:thread-a"],
      ["other/*", "t3:thread-b"],
    ])
      setHoldWake(home, { server: url, pattern, command: "ring", cwd, createdAt: "", session });
  };
  const stillHeld = {
    asks: [
      makeAsk({ id: 21, state: "held", question: "Is the hum gone?" }),
      makeAsk({ id: 22, state: "held", place: undefined, lane: "b" }),
      makeAsk({ id: 23, state: "held", project: "other" }),
    ],
  };
  const looked = () => readdirSync(join(home, "wakes/rung"), { withFileTypes: true }).length;
  for (const [args, who, held] of [
    [[], "thread-a", stillHeld],
    [["--json"], "thread-a", stillHeld],
    [["--peek"], "thread-a", stillHeld],
    [[], "thread-b", stillHeld],
    [[], "thread-a", { asks: [] }],
    [["--json"], "thread-a", fault("forbidden")],
    [[], "thread-c", stillHeld],
  ] as const)
    await check(["answers", ...args], {
      env: { T3CODE_THREAD_ID: who },
      setup: holder,
      reply: respond({ inbox: { letters: four }, ack: { acked: 1 }, held }),
      after: () => (existsSync(join(home, "wakes/rung")) ? looked() : 0),
    });
  // In a session, answers reads every lane it reads answers in, with each lane's own token; the
  // child that asked for its parent is told who reads the answer.
  const family = () => {
    rememberReader(home, url, { id: 7, project: "test", lane: "lane" }, "t3:parent");
    rememberReader(
      home,
      url,
      { id: 9, project: "pastel", lane: "kid" },
      "t3:parent",
      "child-token",
    );
    rememberReader(home, url, { id: 10, project: "pastel", lane: "kid" }, "t3:other");
  };
  const byLane: Reply = (path, q) =>
    path.endsWith("inbox")
      ? json({
          letters:
            q.lane === "kid"
              ? [9, 10].map((id) => ({ ...letter, id, askId: id, project: "pastel", lane: "kid" }))
              : [
                  { ...letter, id: 7, askId: 7 },
                  { ...letter, id: 8, askId: 8 },
                ],
        })
      : path.endsWith("ack")
        ? json({ acked: 1 })
        : undefined;
  for (const [args, who] of [
    [[], "parent"],
    [["--json"], "parent"],
    [["--peek"], "parent"],
    [["--project", "pastel", "--lane", "kid"], "child"],
    [["--project", "pastel", "--lane", "kid", "--json"], "child"],
    [[], ""],
  ] as const)
    await check(["answers", ...args], {
      env: who ? { T3CODE_THREAD_ID: who } : {},
      setup: family,
      reply: byLane,
    });
  await check(["answers"], {
    env: { T3CODE_THREAD_ID: "parent" },
    setup: family,
    reply: (path, q) =>
      q.lane === "kid" ? fault("forbidden", "Not your lane.", 403) : byLane(path, q),
  });
  await check(["ask", "Q", "--choice", "Y", "--wake", "x", "--no-wake"], { code: 1 });
  // --again asks though the ask repeats one; the server refuses a repeat without it.
  await check(["ask", "Q", "--choice", "Y", "--again", "--no-wake"]);
  await check(["ask", "Q", "--quick", "--again", "--no-wake", "--json"]);
  // --multi lets the person pick several; it needs two choices, and is never quick.
  await check(["ask", "Which apply?", "--choice", "A", "--choice", "B", "--multi", "--no-wake"]);
  await check(["ask", "Which?", "--choice", "A", "--multi", "--no-wake"], { code: 1 });
  await check(["ask", "Keep?", "--quick", "--multi", "--no-wake"], { code: 1 });
  // The server refuses a choice that only says "None of these"; both print its words.
  await check(["ask", "Which?", "--choice", "Ring", "--choice", "None", "--multi", "--no-wake"], {
    code: 1,
  });
  // A Showby from before several picks makes an ask of one choice, which is taken back.
  await check(["ask", "Which apply?", "--choice", "A", "--choice", "B", "--multi", "--no-wake"], {
    reply: respond({
      ask: { ask: makeAsk({ id: 3 }), replaced: [], warnings: [] },
      withdraw: makeAsk({ id: 3, state: "withdrawn" }),
    }),
    code: 2,
  });
  await check(["ask", "Q", "--choice", "Y", "--no-wake"], {
    reply: respond({ ask: fault("repeated", "This ask shows a file already in ask 4.") }),
    code: 2,
  });
  const some = defaults({ "test/lane": "echo lane", test: "echo project", alpha: "run a" });
  for (const [args, setup, code] of [
    [[], undefined, 0],
    [["--json"], undefined, 0],
    [[], some, 0],
    [["--json"], some, 0],
    [["set", "./after.sh --flag"], undefined, 0],
    [["set", "echo lane", "--lane", " dev ", "--project", "other"], some, 0],
    [["set", "echo again"], some, 0],
    [["clear"], some, 0],
    [["clear", "--lane", "lane"], some, 0],
    [["clear", "--project", "absent"], some, 0],
    [["set"], undefined, 1],
    [["set", "  "], undefined, 1],
    [["set", "a", "b"], undefined, 1],
    [["clear", "x"], undefined, 1],
    [["bogus"], undefined, 1],
    [["set", "x", "--project", "a/b"], undefined, 1],
  ] as const)
    await check(["wake", ...args], {
      code,
      setup,
      after: defaultWakes,
      env: { SHOWBY_PROJECT: undefined },
    });
  const once = ["waker", "--once"];
  await check(once);
  await check(once, {
    env: { SHOWBY_URL: undefined },
    setup() {
      writeFileSync(join(home, "login.json"), JSON.stringify({ url: url + "/primary" }));
      addWake(home, { ...wake(), token: undefined });
    },
    reply: respond({ getAsk: { ask }, inbox: { letters: [letter] } }),
    after() {
      const state = done();
      assert(requests.length > 0 && requests.every((r) => r.auth === null));
      assert(!JSON.stringify(state).includes(token));
      return state;
    },
  });
  // A batch never holds two sessions' answers, and SHOWBY_ASKS keeps one line per ask.
  // Each batch writes its own file: the two batches run at once, and appends to one file can mix.
  const told = 'printf "%s" "$SHOWBY_ASKS" > "asks-$SHOWBY_ASK"';
  const words = "First line\nsecond line\r\nthird line";
  await check(once, {
    setup() {
      for (const [id, session] of [
        [7, "t3:a"],
        [8, "t3:a"],
        [9, "t3:b"],
      ] as const)
        addWake(home, { ...wake(id), command: told, session });
    },
    reply: (path, q) =>
      path.endsWith("getAsk")
        ? json({ ask: { ...ask, id: q.id } })
        : json({
            letters: [
              letter,
              {
                ...letter,
                id: 2,
                askId: 8,
                choiceLabel: undefined,
                verdict: { id: 2, askId: 8, at: "", answer: { kind: "text", text: words } },
              },
              { ...letter, id: 3, askId: 9, kind: "return", reason: words, verdict: undefined },
            ],
          }),
    after: () =>
      readdirSync(cwd)
        .filter((name) => name.startsWith("asks-"))
        .toSorted()
        .map((name) => [name, readFileSync(join(cwd, name), "utf8")]),
  });
  await check(once, { lock: true });
  await check(once, {
    setup() {
      const item = wake();
      const dir = join(home, "wakes/running");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "12345~" + wakeKey(url, item.askId) + ".json"),
        JSON.stringify({ ...item, project: undefined, lane: "test/lane" }),
      );
    },
    reply: respond({ getAsk: fault("forbidden"), inbox: { letters: [letter] } }),
    after: done,
  });
  await check(once, {
    setup: setupWake,
    reply: respond({ getAsk: { ask: { ...ask, state: "returned" } }, inbox: { letters: [] } }),
    after: () => listFinished(home, "dropped")[0]!.wake.droppedReason,
  });
  await check(once, {
    setup() {
      setupWake();
      addWake(home, wake(8));
    },
    reply: (path, q) =>
      path.endsWith("getAsk")
        ? json({
            ask:
              q.id === 9
                ? { ...ask, id: 9 }
                : { ...ask, id: q.id, state: "superseded", replacedBy: Number(q.id) + 1 },
          })
        : json({ letters: [] }),
    after: () => [
      listWaiting(home).map((s) => s.wake.askId),
      listFinished(home, "dropped").map((s) => s.wake.askId),
    ],
  });
  await check(once, {
    setup: setupWake,
    reply: respond({
      getAsk: { ask: { ...ask, state: "answered" } },
      inbox: { letters: [letter] },
    }),
    after: done,
  });
  await check(once, {
    setup: setupWake,
    reply: (path, q) =>
      path.endsWith("getAsk")
        ? json({
            ask: q.id === 7 ? { ...ask, state: "superseded", replacedBy: 8 } : { ...ask, id: 8 },
          })
        : json({ letters: [{ ...letter, askId: 8 }] }),
    after: done,
  });
  await check(once, {
    setup: setupWake,
    reply: respond({ getAsk: { ask: { ...ask, state: "withdrawn" } } }),
    after: () => listFinished(home, "dropped")[0]!.wake.droppedReason,
  });
  await check(once, {
    setup: setupWake,
    reply: respond({
      getAsk: fault("forbidden"),
      inbox: fault("unauthorized", "Inbox failed.", 401),
    }),
    code: 1,
  });
  for (const attempts of [0, 4])
    await check(once, {
      setup: () => {
        addWake(home, { ...wake(), attempts, letter, command: "exit 1" });
      },
      code: attempts === 4 ? 1 : 0,
      after() {
        const record = (attempts === 4 ? listFinished(home, "failed") : listWaiting(home))[0]!.wake;
        return [record.attempts, record.lastExitCode, record.token, record.letter];
      },
    });
  await check(once, {
    setup: () => {
      setupWake();
      const other = addWake(home, wake(8));
      mkdirSync(join(home, "wakes/done"));
      const key = wakeKey(url, 8);
      writeFileSync(join(home, "wakes/done", key + ".json"), readFileSync(other));
      rmSync(other);
    },
    reply: (path, q) =>
      path.endsWith("getAsk")
        ? json({
            ask: q.id === 7 ? { ...ask, state: "superseded", replacedBy: 8 } : { ...ask, id: 8 },
          })
        : json({ letters: [{ ...letter, askId: 8 }] }),
    after: () => listFinished(home, "dropped")[0]!.wake.droppedReason,
  });
  // A doorbell asks T3 Code first and waits while the thread has a question open; when T3 Code
  // cannot say, it rings. The stand-in answers `thread show` from t3-state and logs each send.
  const t3 = join(root, "t3");
  writeFileSync(
    t3 + ".ts",
    `import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[1] === "send") appendFileSync("t3-sent", args.join(" ") + "\\n");
else {
  const state = readFileSync("t3-state", "utf8");
  if (state === "fail") process.exit(1);
  console.log(state === "nonsense" ? "Thread is lovely" : JSON.stringify({ thread: { pendingRequestCount: state === "open" ? 2 : 0 } }));
}
`,
  );
  writeFileSync(t3, `#!/bin/sh\nexec '${process.execPath}' '${t3}.ts' "$@"\n`, { mode: 0o755 });
  const bell = `'${t3}' thread send 'thread-a' 'Showby has something for you.'`;
  const rang = (id: number, extra: Partial<Wake> = {}) =>
    addWake(home, { ...wake(id), command: bell, session: "t3:thread-a", doorbell: true, ...extra });
  const asked = () => [
    existsSync(join(cwd, "t3-sent")) ? readFileSync(join(cwd, "t3-sent"), "utf8") : null,
    listWaiting(home).map(({ wake: w }) => [w.askId, w.waitingFor, w.attempts, !!w.nextAt]),
    listFinished(home, "done").map(({ wake: w }) => [w.askId, w.waitingFor, w.nextAt]),
    rungFor(home, url, "t3:thread-a").asks.map((a) => a.askId),
  ];
  const later = new Date(Date.now() + 60_000).toISOString();
  for (const [state, waiting] of [
    ["open", false],
    ["open", true],
    ["none", true],
    ["fail", false],
    ["nonsense", false],
  ] as const)
    await check(once, {
      setup() {
        writeFileSync(join(cwd, "t3-state"), state);
        rang(7);
        // Ask 8 already waits on the question; ask 7's answer joins it, and one check covers both.
        if (waiting) rang(8, { letter, waitingFor: "the thread's open question", nextAt: later });
      },
      reply: (path, q) =>
        path.endsWith("getAsk")
          ? json({ ask: { ...ask, id: q.id } })
          : json({ letters: [letter, { ...letter, id: 2, askId: 8 }] }),
      after: asked,
    });
  // A wake of its own never asks T3 Code anything.
  await check(once, {
    setup() {
      writeFileSync(join(cwd, "t3-state"), "open");
      addWake(home, { ...wake(), session: "t3:thread-a" });
    },
    reply: respond({ getAsk: { ask }, inbox: { letters: [letter] } }),
    after: () => [readFileSync(join(cwd, "result"), "utf8"), asked()],
  });
  // Ready wakes for one command run as one batch, oldest ask first, with every answer in its env.
  const dump =
    'printf "%s\\n" "$SHOWBY_ASK" "$SHOWBY_ASKS" "$SHOWBY_PROJECT" "$SHOWBY_LANE" "$SHOWBY_URL" "$SHOWBY_LETTER" "$SHOWBY_CHOICE" "$SHOWBY_NOTE" "$SHOWBY_HELD" "${SHOWBY_WAKE-unset}" "${SHOWBY_TOKEN-none}" >> result';
  const byId = (path: string, q: Record<string, unknown>) =>
    path.endsWith("getAsk")
      ? json({ ask: { ...ask, id: q.id, lane: q.id === 7 ? "lane" : "other" } })
      : json({ letters: q.lane === "lane" ? [letter] : [] });
  const views = { ...letter.verdict, views: [{ label: "Sam" }, { label: "Ana" }] };
  const kept = [
    answers[1],
    answers[2],
    answers[3],
    { ...letter, verdict: views },
    { ...letter, choiceLabel: undefined, verdict: { ...letter.verdict, answer: { kind: "none" } } },
    {
      ...letter,
      choiceLabel: undefined,
      pickLabels: ["Yes", "Maybe"],
      verdict: { ...letter.verdict, answer: { kind: "picks", picks: [0, 2], text: "Both" } },
    },
    {
      ...letter,
      remarks: [
        { choice: 1, label: "No", text: "too thin" },
        { choice: 2, label: "Maybe", text: "close" },
      ],
      verdict: views,
    },
  ];
  for (const [i, kept_] of kept.entries())
    await check(once, {
      env: { SHOWBY_WAKE: "echo default" },
      setup() {
        addWake(home, {
          ...wake(8),
          command: dump,
          letter: kept_ as Letter,
          token: i % 2 ? undefined : "own",
        });
      },
      reply: byId,
      after: settledIn("done"),
    });
  for (const command of [dump, "exit 3"])
    await check(once, {
      setup() {
        addWake(home, { ...wake(), command, token: undefined });
        addWake(home, {
          ...wake(9),
          command,
          lane: "other",
          token: undefined,
          letter: answers[1] as Letter,
        });
        addWake(home, {
          ...wake(8),
          command,
          lane: "other",
          token: undefined,
          letter: answers[2] as Letter,
          attempts: 1,
        });
      },
      reply: byId,
      after: settledIn(command === dump ? "done" : "failed"),
    });
  // A hold's wake makes a wake for each held ask its pattern matches, and runs them as one batch.
  const holding =
    (command = dump, holdToken?: string) =>
    () => {
      setHoldWake(home, {
        server: url,
        pattern: "test/*",
        command,
        cwd,
        createdAt: now().toISOString(),
        ...(holdToken ? { token: holdToken } : {}),
      });
      setHoldWake(home, {
        server: url,
        pattern: "else/x*",
        command: "exit 9",
        cwd,
        createdAt: now().toISOString(),
      });
    };
  const heldAsks = {
    asks: [
      makeAsk({ id: 12, state: "held", place: undefined, lane: "b" }),
      makeAsk({ id: 11, state: "held", place: undefined }),
      makeAsk({ id: 13, state: "held", place: undefined, project: "other" }),
    ],
  };
  await check(once, {
    setup: holding(),
    reply: respond({ held: heldAsks }),
    after: settledIn("done"),
  });
  await check(once, {
    setup: holding("exit 4", "hold-token"),
    reply: respond({ held: heldAsks }),
    after: settledIn("failed"),
  });
  await check(once, {
    setup() {
      holding()();
      const item = { ...wake(11), command: dump, held: "test/*", token: undefined };
      addWake(home, item);
    },
    reply: respond({ held: heldAsks }),
    after: settledIn("done"),
  });
  for (const reply of [
    [respond({ held: fault("forbidden") }), 0],
    [respond({ held: fault("internal", "Broken.", 500) }), 1],
  ] as const)
    await check(once, {
      setup: holding(),
      reply: reply[0],
      code: reply[1],
      after: settledIn("done"),
    });
  // A session's doorbell rings once for its answers and held asks together, and not again while
  // anything it was rung for is unread: an ask still held it has not listed, or its own answer.
  const session = "t3:x";
  const rungDir = join(home, "wakes/rung");
  let rungAt: string | undefined;
  const doorbell = (covered: [number, string][], lookedAt?: string, minutes?: number) => () => {
    rungAt =
      minutes === undefined ? undefined : new Date(Date.now() - minutes * 60_000).toISOString();
    setHoldWake(home, {
      server: url,
      pattern: "test/*",
      command: dump,
      cwd,
      createdAt: now().toISOString(),
      session,
      doorbell: true,
    });
    for (const id of [7, 5]) {
      mkdirSync(join(home, "wakes/askers"), { recursive: true });
      writeFileSync(join(home, "wakes/askers", wakeKey(url, id)), JSON.stringify(session));
    }
    addWake(home, { ...wake(7), command: dump, token: undefined, session, doorbell: true });
    if (covered.length > 0)
      setRung(home, url, session, {
        at: rungAt,
        asks: covered.map(([askId, at]) => ({ askId, project: "test", lane: "lane", at })),
      });
    if (lookedAt) setLooked(home, url, session, now().toISOString());
  };
  const rungNow = () => {
    const files = existsSync(rungDir) ? readdirSync(rungDir).toSorted() : [];
    const rung = rungFor(home, url, session);
    const asks = rung.asks.map((a) => [a.askId, a.project, a.lane]);
    // Whether the time of the last ring stayed, moved to this ring, or is not there.
    const at = rung.at === undefined ? "none" : rung.at === rungAt ? "kept" : "moved";
    return [
      files,
      asks,
      at,
      listFinished(home, "done")
        .map(({ wake: w }) => [w.askId, w.held, w.silent, w.session, w.doorbell])
        .toSorted(),
      existsSync(join(cwd, "result")) ? readFileSync(join(cwd, "result"), "utf8") : null,
    ];
  };
  const mine = { ...letter, askId: 5, id: 5 };
  const before = "2000-01-01T00:00:00.000Z";
  // Each last rang a minute ago, so that ring still silences, or 16 minutes ago, so it does not.
  for (const [covered, inbox, held, looked_, minutes] of [
    // Nothing rung for before: it rings, once, for the answer and the held asks.
    [[], [letter], heldAsks, false, 1],
    // Rung for held ask 11, still held and not listed since: no ring, and the time stays.
    [[[11, before]], [letter], heldAsks, false, 1],
    // ... listed by showby answers since: it rings.
    [[[11, before]], [letter], heldAsks, true, 1],
    // Rung for its own ask 5, whose answer is unread: no ring.
    [[[5, before]], [letter, mine], heldAsks, false, 1],
    // ... but that ring was 16 minutes ago: it rings again.
    [[[5, before]], [letter, mine], heldAsks, false, 16],
    // ... with no time of a last ring kept: it rings.
    [[[5, before]], [letter, mine], heldAsks, false, undefined],
    // ... read: it rings.
    [[[5, before]], [letter], heldAsks, false, 1],
    // Showby cannot say: it rings.
    [[[5, before]], fault("internal", "Broken.", 500), { asks: [] }, false, 1],
  ] as const)
    await check(once, {
      setup: doorbell(covered as [number, string][], looked_ ? "now" : undefined, minutes),
      reply: (path, q) =>
        path.endsWith("getAsk")
          ? json({ ask: { ...ask, id: q.id } })
          : path.endsWith("held")
            ? json(held)
            : inbox instanceof Response
              ? q.ask === 5
                ? (inbox.clone() as Response)
                : json({ letters: [letter] })
              : json({
                  letters: (inbox as Letter[]).filter(
                    (l) => q.ask === undefined || l.askId === q.ask,
                  ),
                }),
      after: rungNow,
    });
}
// The hall of fame: the list, one entry, writing how, the notices, the files of another
// project's ask and the record's words.
async function hall() {
  const picture = (name: string, index: number, size = 300_000) => ({
    name,
    index,
    kind: "picture",
    blob: "x",
    size,
  });
  const clip = (index: number, duration: number) => ({
    name: `take-${index}.webm`,
    index,
    kind: "clip",
    blob: "x",
    size: 800,
    duration,
  });
  const answered = (answer: unknown) => ({ ...letter.verdict, answer });
  const worlds = makeAsk({
    id: 1,
    project: "pastel",
    question: "Which world?",
    state: "answered",
    place: undefined,
    note: "The world's shape.\nEach map is an illustration.",
    files: [picture("Islands.png", 0), picture("Ring.png", 1, 900_000)],
    choices: [
      { label: "Islands", description: "Floating islands", file: 0 },
      { label: "Ring", file: 1 },
    ],
    verdict: answered({ kind: "choice", choice: 0, text: 'A "beautiful" one' }),
  });
  const jump = makeAsk({
    id: 12,
    question: "Does the jump feel right, with the new run-up and the softer landing?",
    state: "answered",
    place: undefined,
    files: [clip(0, 8.25)],
    choices: [{ label: "Yes" }, { label: "No" }],
    verdict: answered({ kind: "choice", choice: 0 }),
  });
  const mixed = makeAsk({
    id: 3,
    question: "Wörds — ünïcode?",
    state: "answered",
    place: undefined,
    files: [
      clip(0, 2.0005),
      picture("a.png", 1),
      clip(2, 12.04),
      { ...picture("x.bin", 3, 512), kind: "other" },
    ],
    choices: [{ label: "A" }],
    verdict: answered({ kind: "none", text: "Keep both" }),
  });
  const words = makeAsk({
    id: 4,
    question: "Which plan?",
    state: "answered",
    place: undefined,
    choices: [{ label: "Now" }, { label: "Later" }, { label: "Never" }],
    verdict: answered({ kind: "text", text: "Do it later" }),
  });
  const unanswered = makeAsk({ id: 5, question: "Odd?", choices: [{ label: "X" }] });
  const custom = makeAsk({
    id: 6,
    question: "Rate?",
    state: "answered",
    verdict: answered({ kind: "custom", control: "rate", value: { stars: 4 } }),
  });
  const several = makeAsk({
    id: 8,
    question: "Which apply?",
    state: "answered",
    place: undefined,
    multi: true,
    choices: [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }],
    verdict: answered({ kind: "picks", picks: [0, 2] }),
  });
  const entry = (a: unknown, extra: Record<string, unknown> = {}) => ({
    since: "2026-01-02T03:04:05.000Z",
    ...extra,
    ask: a,
  });
  const how = {
    how: "One decision.\nEach option at full size.",
    howAt: "2026-01-03T00:00:00.000Z",
  };
  const entries = [
    entry(worlds, { why: "Seven real directions.", ...how }),
    entry(jump, { why: "Eight seconds, sound on." }),
    entry(mixed),
    entry(words, { why: "Each plan in two lines.", ...how }),
    entry(unanswered),
    entry(custom, { why: "Odd." }),
    entry(several, { why: "Pick any." }),
  ];
  for (const flags of [[], ["--json"]]) {
    await check(["fame", ...flags], { reply: respond({ hall: { entries } }) });
    await check(["fame", ...flags]);
    for (const one of entries)
      await check(["fame", String(one.ask.id), ...flags], {
        reply: respond({ hall: { entries: [one] } }),
      });
    await check(["fame", "9", ...flags], { code: 2 });
    await check(["fame", "how", "7", "Drew each at full size.", ...flags], {
      reply: respond({ writeHow: entry(ask, how) }),
    });
    await check(["fame", "how", "7", "--clear", "--lane", "dev", ...flags], {
      reply: respond({ writeHow: entry(ask) }),
    });
  }
  await check(["fame", "how", "7", "Mine"], {
    code: 2,
    reply: respond({ writeHow: fault("forbidden", "Only the lane that made ask 7 may write.") }),
  });
  for (const args of [
    ["fame", "x"],
    ["fame", "1", "2"],
    ["fame", "how"],
    ["fame", "how", "x", "y"],
    ["fame", "how", "7"],
    ["fame", "how", "7", "a", "b"],
    ["fame", "how", "7", "  "],
    ["fame", "how", "7", "x", "--clear"],
    ["fame", "how", "7", "x", "--project", "a/b"],
    ["fame", "--bad"],
  ])
    await check(args, { code: 1 });
  // answers and status say so, every time, until the maker writes how.
  // Told while the ask went in less than 14 days ago; the jump went in long ago.
  const recent = { since: new Date(Date.now() - 13 * 86_400_000).toISOString() };
  const notice = {
    hall: {
      entries: [
        entry(ask, { why: "Clear.", ...recent }),
        entry(jump),
        entry(worlds, { ...recent, why: "Seven real directions." }),
        entry(words, recent),
      ],
    },
  };
  for (const flags of [[], ["--json"]]) {
    for (const inbox of [[], [letter]])
      await check(["answers", "--peek", ...flags], {
        reply: respond({ inbox: { letters: inbox }, ...notice }),
      });
    await check(["answers", ...flags], {
      reply: respond({
        inbox: { letters: [] },
        hall: fault("not_found", "No such operation.", 404),
      }),
    });
    await check(["status", ...flags], {
      reply: (path, q) =>
        path.endsWith("listAsks")
          ? json({ asks: q.state === "open" ? [ask] : [] })
          : respond(notice)(path, q),
    });
  }
  // In a session, the notice reads every lane the session reads answers in and keeps only its
  // own asks, naming the ask's lane in the command when it is not the one the agent is in.
  const family = () => {
    rememberReader(home, url, { id: 7, project: "test", lane: "lane" }, "t3:parent");
    rememberReader(home, url, { id: 9, project: "pastel", lane: "kid" }, "t3:parent", "kid-token");
    rememberReader(home, url, { id: 10, project: "pastel", lane: "kid" }, "t3:other");
  };
  const kid = (id: number) => entry({ ...ask, id, project: "pastel", lane: "kid" }, recent);
  const byLane: Reply = (path, q) =>
    path.endsWith("hall")
      ? json({
          entries:
            q.lane === "kid"
              ? [kid(9), kid(10)]
              : [entry(ask, recent), entry({ ...ask, id: 8 }, recent)],
        })
      : path.endsWith("listAsks")
        ? json({ asks: [] })
        : respond({ inbox: { letters: [] } })(path, q);
  for (const who of ["parent", "other", ""])
    for (const command of ["answers", "status"])
      for (const flags of [[], ["--json"]])
        await check([command, ...flags], {
          env: who ? { T3CODE_THREAD_ID: who } : {},
          setup: family,
          reply: byLane,
        });
  await check(["show", "7"], {
    reply: respond({
      getAsk: {
        ask,
        history: [
          ...["in", "why", "out", "how", "how cleared", "later"].map((change, i) => ({
            at: "then " + i,
            type: "hall.changed",
            data: { change },
          })),
          { at: "then 6", type: "hall.changed" },
        ],
        takes: [],
      },
    }),
  });
  // A token that may not read another project's record opens the files of an ask in the hall.
  for (const found of [[entry(worlds)], []])
    for (const flags of [[], ["--json"]])
      await check(["files", "1", ...flags], {
        code: found.length ? 0 : 2,
        reply: (path) => {
          if (path === "/api/getAsk") return fault("forbidden", "Not your project.", 403);
          if (path === "/api/hall") return json({ entries: found });
          if (path.startsWith("/api/files/")) return new Response("x");
        },
        after: downloaded,
      });
}
async function until(test: () => boolean, ms = 6000) {
  const deadline = Date.now() + ms;
  while (!test()) {
    assert(Date.now() < deadline, "timed out waiting for waker: " + JSON.stringify(requests));
    await Bun.sleep(15);
  }
}

// Socket open, sequence frames and new-file scans may coalesce or race. Compare
// the distinct requests, plus the exact process output and wake side effects.
async function follow(cli: string[], mode: "socket" | "poll" | "change-server" | "quiet") {
  const socket = mode !== "poll";
  const quiet = mode === "quiet";
  const changeServer = mode === "change-server";
  const sql = reset();
  live = socket;
  let ready = false;
  const login = (secret: string, address = url) =>
    writeFileSync(join(home, "login.json"), JSON.stringify({ url: address, token: secret }));
  login("old", changeServer ? url + "/primary" : url);
  addWake(home, { ...wake(), token: undefined, ...(quiet ? {} : { attempts: 1 }) });
  intercept = (path, input) => {
    if (path === "/api/getAsk") return json({ ask });
    if (path === "/api/inbox")
      return json({ letters: (socket ? ready : input.wait === 25) ? [letter] : [] });
    return new Response(null, { status: 404 });
  };
  const proc = spawn(cli, ["waker"], {
    SHOWBY_URL: undefined,
    SHOWBY_TOKEN: changeServer ? token : undefined,
  });
  const timeout = setTimeout(() => proc.kill("SIGKILL"), quiet ? 50000 : 10000);

  try {
    if (socket) {
      const initial = changeServer ? null : "Bearer old";
      await until(
        () =>
          requests.some((r) => r.path === "/api/inbox" && r.auth === initial) && sockets.size > 0,
      );
      assert(wakerRunning(home), "Bun must recognize the active lock");
      login("new");
      await until(() => seen("live", "new") && seen("inbox", "new") && seen("getAsk", "new"));
      await Bun.sleep(200);
      ready = true;
      for (const ws of sockets) ws.send('{"seq":1}');
    }
    await until(() => listFinished(home, "done").length === 1, quiet ? 40000 : 6000);
    assert(existsSync(join(cwd, "result")));
    if (changeServer) {
      assert(requests.every((r) => r.auth !== "Bearer " + token));
      assert(!readFileSync(join(cwd, "result"), "utf8").includes(token));
    }
    assert(!requests.some((r) => r.path === "/api/ack"));
    if (!socket) assert(requests.some((r) => r.raw?.includes('"wait":25')));
    proc.kill("SIGTERM");
    assert.equal(await proc.exited, 0);
    return {
      stdout: await proc.stdout.text(),
      stderr: await proc.stderr.text(),
      requests: [...new Set(requests.map((r) => JSON.stringify(r)))].toSorted(),
      result: readFileSync(join(cwd, "result"), "utf8"),
    };
  } finally {
    if (proc.exitCode === null) proc.kill("SIGKILL");
    await proc.exited;
    clearTimeout(timeout);
    for (const ws of sockets) ws.close();
    live = false;
    sql.close();
  }
}

async function parts() {
  let joins = 0;
  for (const args of [
    ["ask", "Which?", "clip.webm", "--options", "--json"],
    ["plugin", "add", "large"],
  ]) {
    const plugin = args[0] === "plugin";
    const manifest = { id: "large", name: "Large", version: "1" };
    await check(args, {
      setup() {
        joins = 0;
        const data = new Uint8Array(64 * 1024 ** 2);
        data[0] = 9;
        if (plugin) {
          mkdirSync(join(cwd, "large"));
          writeFileSync(join(cwd, "large/showby.json"), JSON.stringify(manifest));
        }
        writeFileSync(join(cwd, plugin ? "large/clip.webm" : "clip.webm"), data);
      },
      reply: (path) => {
        if (path.endsWith("/join"))
          return ++joins === 1 ? fault("missing_blob") : json({ size: 64 * 1024 ** 2 });
        if (path.endsWith("?part"))
          return requests.length === 2
            ? new Response(null, { status: 404 })
            : json({ size: 32 * 1024 ** 2 });
        if (path.startsWith("/api/blobs/")) return new Response(null, { status: 404 });
        if (path === "/api/putPlugin") return json({ manifest, enabled: false });
        if (path === "/api/ask") return json({ ask, replaced: [], warnings: [] });
      },
      after: () => {
        assert.equal(joins, 2);
      },
    });
  }
}

// Files built in code, each with just the structure the probe reads.
const trak = (handler: string, entry: string, w = 0, h = 0, offsets: number[] = []) =>
  box(
    "trak",
    ...(w ? [box("tkhd", zeros(76), u32be(w * 65536), u32be(h * 65536))] : []),
    box(
      "mdia",
      box("hdlr", zeros(8), handler, zeros(12)),
      box(
        "minf",
        box(
          "stbl",
          box("stsd", zeros(4), u32be(1), box(entry, zeros(16))),
          box("stco", zeros(4), u32be(offsets.length), ...offsets.map(u32be)),
        ),
      ),
    ),
  );
/** An MP4 of `ms` milliseconds whose video is `codec`, `w`×`h`, with `media` bytes of mdat. */
function mp4(options: {
  ms?: number;
  codec?: string;
  w?: number;
  h?: number;
  media?: number;
  last?: boolean;
  brand?: string;
  extra?: Uint8Array;
}) {
  const { ms = 2000, codec = "avc1", w = 0, h = 0, media: size = 64, last = false } = options;
  const head = ftyp(options.brand ?? "isom");
  const mdat = box("mdat", zeros(size));
  const moov = (at: number) =>
    box("moov", mvhd(1000, ms), trak("vide", codec, w, h, [at, at + 8]), options.extra ?? []);
  return last
    ? concat(head, mdat, moov(head.length + 8))
    : concat(head, moov(head.length + moov(0).length + 8), mdat);
}
const ebmlHeader = (doc: string) => el(0x1a45dfa3, el(0x4282, doc));
const mkvInfo = (ms: number) =>
  el(0x1549a966, el(0x2ad7b1, [0x0f, 0x42, 0x40]), el(0x4489, f64(ms)));
const mkvTracks = (...entries: [number, string][]) =>
  el(
    0x1654ae6b,
    ...entries.map(([t, codec]) => el(0xae, el(0xd7, [1]), el(0x83, [t]), el(0x86, codec))),
  );
function mp3(frames: number, xing?: number) {
  // MPEG-1 layer III, 32 kbit/s, 44.1 kHz: 104 bytes a frame.
  const frame = (first: boolean) => {
    const f = zeros(104);
    f.set([0xff, 0xfb, 0x10, 0x00]);
    if (first && xing !== undefined) f.set(concat("Xing", u32be(1), u32be(xing)), 36);
    return f;
  };
  return concat(...Array.from({ length: frames }, (_, i) => frame(i === 0)));
}
function adts(frames: number) {
  const f = zeros(100);
  f.set([
    0xff,
    0xf1,
    0x50,
    0x80 | ((100 >> 11) & 3),
    (100 >> 3) & 0xff,
    ((100 & 7) << 5) | 0x1f,
    0xfc,
  ]);
  return concat(...Array.from({ length: frames }, () => f));
}
const wav = (seconds: number) =>
  concat(
    "RIFF",
    u32le(36 + seconds * 100),
    "WAVE",
    "fmt ",
    u32le(16),
    u16le(1),
    u16le(1),
    u32le(100),
    u32le(100),
    u16le(1),
    u16le(8),
    "data",
    u32le(seconds * 100),
    zeros(seconds * 100),
  );
const opus = (seconds: number) =>
  concat(
    oggPage(7, 0, concat("OpusHead", [1, 2], u16le(312), u32le(48000), u16le(0), [0]), true),
    oggPage(7, seconds * 48000 + 312, zeros(40)),
  );
const vorbis = (seconds: number) =>
  concat(
    oggPage(9, 0, concat("\x01vorbis", u32le(0), [2], u32le(44100), zeros(16)), true),
    oggPage(9, seconds * 44100, zeros(40)),
  );
function theora(frames: number) {
  const id = zeros(42);
  id.set(concat("\x80theora"));
  id.set(u32be(25), 22);
  id.set(u32be(1), 26);
  id[40] = 0;
  id[41] = 6 << 5;
  return concat(oggPage(3, 0, id, true), oggPage(3, frames << 6, zeros(40)));
}
const gifFrame = (delay: number) =>
  concat([0x21, 0xf9, 4, 0], u16le(delay), [0, 0, 0x2c], zeros(8), [0, 2, 2, 0x44, 0x01, 0]);
function gif(...delays: number[]) {
  return concat("GIF89a", u16le(3), u16le(2), [0, 0, 0], ...delays.map(gifFrame), [0x3b]);
}
const pngChunk = (type: string, data: Uint8Array) =>
  concat(u32be(data.length), type, data, zeros(4));
function pngImage(color: number, depth: number, rows: number[][], extra: Uint8Array[] = []) {
  const channels = [1, 0, 3, 1, 2, 0, 4][color]!;
  const width = (rows[0]!.length * 8) / (channels * depth);
  const ihdr = concat(u32be(width), u32be(rows.length), [depth, color, 0, 0, 0]);
  const raw = concat(...rows.map((row) => [0, ...row]));
  return concat(
    "\x89PNG\r\n\x1a\n",
    pngChunk("IHDR", ihdr),
    ...extra,
    pngChunk("IDAT", new Uint8Array(deflateSync(raw))),
    pngChunk("IEND", zeros(0)),
  );
}

// A private ffmpeg that writes a fixed still and keeps its arguments, less the folder a copy is in.
const ffmpegDir = () => join(root, "bin");
function fakeFfmpeg(script = 'printf "\\377\\330\\377still"') {
  return () => {
    mkdirSync(ffmpegDir(), { recursive: true });
    writeFileSync(
      join(ffmpegDir(), "ffmpeg"),
      `#!/bin/sh\nprintf "%s\\n" "$@" >> "${cwd}/ffmpeg-args"\n${script}\n`,
    );
    chmodSync(join(ffmpegDir(), "ffmpeg"), 0o755);
  };
}
const ffmpegArgs = () =>
  existsSync(join(cwd, "ffmpeg-args"))
    ? readFileSync(join(cwd, "ffmpeg-args"), "utf8").replace(
        /^.*showby-clip-[^/\n]*\//gm,
        "<copy>/",
      )
    : "";

// Writes a case's file in the working folder.
const writeCase = (name: string, data: Uint8Array) => () => writeFileSync(join(cwd, name), data);
// Writes a case's file and the private ffmpeg.
const withFfmpeg = (name: string, data: Uint8Array, script?: string) => () => {
  writeCase(name, data)();
  fakeFfmpeg(script)();
};
async function media() {
  const files: Record<string, Uint8Array> = {
    "long.mp4": mp4({ ms: 20123 }),
    "tie.mp4": mp4({ ms: 15250 }),
    "long.m4a": mp4({ ms: 30000, brand: "M4A " }),
    "long.mov": mp4({ ms: 16000, brand: "qt  " }),
    "long.webm": concat(
      ebmlHeader("webm"),
      el(0x18538067, mkvInfo(20000), mkvTracks([1, "V_VP9"])),
    ),
    "long.mka": concat(
      ebmlHeader("matroska"),
      el(0x18538067, mkvInfo(17500), mkvTracks([2, "A_OPUS"])),
    ),
    "short.webm": concat(
      ebmlHeader("webm"),
      el(0x18538067, mkvInfo(2000), mkvTracks([1, "V_VP8"])),
    ),
    "long.mp3": mp3(800),
    "xing.mp3": mp3(20, 1000),
    "tagged.mp3": concat("ID3", [3, 0, 0, 0, 0, 0, 10], zeros(10), mp3(800)),
    "long.aac": adts(900),
    "long.flac": concat("fLaC", [0x80, 0, 0, 34], streamInfo(44100, 44100 * 21)),
    "long.wav": wav(20),
    "long.opus": opus(19),
    "long.ogg": vorbis(22),
    "long.ogv": theora(500),
    "long.gif": gif(800, 900),
    "fast.gif": gif(1, 1),
  };
  for (const [name, data] of Object.entries(files))
    await check(["ask", "Quick?", name, "--quick"], {
      code: name.startsWith("long") || name === "tie.mp4" || name.endsWith(".mp3") ? 2 : 0,
      setup: writeCase(name, data),
    });
  // Browsers cannot play these, so they are refused before anything goes up.
  for (const [name, data] of [
    ["part2.mp4", mp4({ codec: "mp4v" })],
    ["hevc.mov", mp4({ codec: "hvc1", brand: "qt  " })],
    [
      "hevc.mkv",
      concat(
        ebmlHeader("matroska"),
        el(0x18538067, mkvTracks([2, "A_AAC"], [1, "V_MPEGH/ISO/HEVC"])),
      ),
    ],
    ["theora.webm", concat(ebmlHeader("webm"), el(0x18538067, mkvTracks([1, "V_THEORA"])))],
  ] as const)
    await check(["ask", "Which?", name, "--choice", "Y"], {
      code: 2,
      setup: writeCase(name, data),
    });
  const ffmpegEnv = { PATH: ffmpegDir() + ":" + process.env.PATH };
  // A clip whose index sits at the end goes up with it in front; its still goes beside it.
  for (const args of [
    ["ask", "Which?", "late.mp4", "--options", "--json"],
    ["fyi", "Done", "late.mp4"],
  ])
    await check(args, {
      env: ffmpegEnv,
      setup: withFfmpeg("late.mp4", mp4({ last: true, w: 640, h: 360, media: 400_000 })),
      after: ffmpegArgs,
    });
  await check(["ask", "Which?", "ok.mp4", "short.webm", "--options"], {
    env: ffmpegEnv,
    setup: () => {
      withFfmpeg("ok.mp4", mp4({ w: 1920, h: 1080, media: 900_000, ms: 1000 }))();
      writeCase("short.webm", files["short.webm"]!)();
    },
    after: ffmpegArgs,
  });
  // The still at half a second fails, so the first frame is taken; one too big is not sent.
  for (const script of [
    '[ "$5" = "0.5" ] && exit 1; printf "\\377\\330\\377first"',
    "head -c 300000 /dev/zero",
    "exit 1",
  ])
    await check(["ask", "Which?", "a.mp4", "--choice", "Y"], {
      env: ffmpegEnv,
      setup: withFfmpeg("a.mp4", mp4({}), script),
      after: ffmpegArgs,
    });
  // A sound nobody could hear is refused before it goes up: a WAV from its samples, any other
  // from ffmpeg's volumedetect. A clip's sound track is never checked, and a sound ffmpeg cannot
  // read goes through.
  const wav16 = (sample: number[]) =>
    concat(
      "RIFF",
      u32le(36 + 1600),
      "WAVE",
      "fmt ",
      u32le(16),
      u16le(1),
      u16le(1),
      u32le(8000),
      u32le(16000),
      u16le(2),
      u16le(16),
      "data",
      u32le(1600),
      ...Array.from({ length: 800 }, () => sample),
    );
  for (const [args, code] of [
    [["ask", "Which?", "soft.wav", "hush.wav", "faint.wav", "--options"], 2],
    [["ask", "Ok?", "hush.wav", "--quick"], 2],
    [["fyi", "Done", "faint.wav"], 2],
    [["ask", "Soft?", "soft.wav", "--choice", "Y"], 0],
  ] as const)
    await check([...args], {
      code,
      setup: () => {
        writeCase("hush.wav", wav16([0, 0]))();
        writeCase("faint.wav", wav16([7, 0]))();
        writeCase("soft.wav", wav16([0, 16]))();
      },
    });
  const volume =
    'case "$*" in *hush*) v=-91.0;; *odd*) exit 1;; *) v=-8.2;; esac; echo "max_volume: $v dB" >&2';
  for (const [args, code] of [
    [["ask", "Which?", "good.mp3", "hush.mp3", "--options"], 2],
    [["ask", "Which?", "good.mp3", "odd.mp3", "--options"], 0],
    [["ask", "Which?", "hush.mp4", "--choice", "Y"], 0],
  ] as const)
    await check([...args], {
      code,
      env: ffmpegEnv,
      setup: () => {
        for (const [i, name] of ["good.mp3", "hush.mp3", "odd.mp3"].entries())
          writeCase(name, mp3(40 + i))();
        withFfmpeg("hush.mp4", mp4({}), volume)();
      },
      after: ffmpegArgs,
    });
  // An index that cannot be moved is said, and the clip goes as it is.
  for (const [name, data] of [
    ["frag.mp4", mp4({ last: true, extra: box("mvex", box("trex", zeros(24))) })],
    ["frag2.mp4", concat(mp4({ last: true }), box("moof", zeros(8)))],
    ["cmov.mov", concat(ftyp("qt  "), box("mdat", zeros(8)), box("moov", box("cmov", zeros(8))))],
    [
      "wide.mp4",
      concat(
        ftyp("isom"),
        box("mdat", zeros(8)),
        box(
          "moov",
          box(
            "trak",
            box("mdia", box("minf", box("stbl", box("stco", zeros(4), u32be(5), u32be(0))))),
          ),
        ),
      ),
    ],
  ] as const)
    await check(["ask", "Which?", name, "--choice", "Y"], {
      env: ffmpegEnv,
      setup: withFfmpeg(name, data),
      after: ffmpegArgs,
    });
  // A PNG with no visible pixel is refused; one with a pixel, or a palette with one, is not.
  const clear = pngImage(6, 8, [
    [0, 0, 0, 0, 9, 9, 9, 0],
    [1, 2, 3, 0, 0, 0, 0, 0],
  ]);
  for (const [name, data, code] of [
    ["clear.png", clear, 2],
    ["seen.png", pngImage(6, 8, [[0, 0, 0, 1]]), 0],
    ["grey16.png", pngImage(4, 16, [[5, 5, 0, 0, 7, 7, 0, 0]]), 2],
    ["grey16b.png", pngImage(4, 16, [[5, 5, 0, 1]]), 0],
    ["rgb.png", pngImage(2, 8, [[0, 0, 0]]), 0],
    [
      "palette.png",
      pngImage(
        3,
        8,
        [[0]],
        [concat(u32be(6), "PLTE", zeros(6), zeros(4)), concat(u32be(2), "tRNS", [0, 0], zeros(4))],
      ),
      2,
    ],
    [
      "palette2.png",
      pngImage(
        3,
        8,
        [[0]],
        [concat(u32be(6), "PLTE", zeros(6), zeros(4)), concat(u32be(1), "tRNS", [0], zeros(4))],
      ),
      0,
    ],
    ["broken.png", clear.subarray(0, clear.length - 20), 0],
  ] as const)
    await check(["ask", "Which?", name, "--choice", "Y"], { code, setup: writeCase(name, data) });
  // A map takes a picture's or a clip's size, and refuses a sound.
  const jpeg = concat(
    [0xff, 0xd8, 0xff, 0xe0],
    [0, 4, 0, 0],
    [0xff, 0xc0, 0, 11, 8],
    [0, 7, 0, 9],
    zeros(8),
  );
  for (const [name, data, code] of [
    ["a.jpg", jpeg, 0],
    ["x.webp", webpOf("VP8X", [0, 0, 0, 0, 0x3f, 1, 0, 0x1f, 0, 0]), 0],
    ["l.webp", webpOf("VP8L", [0x2f, 0x13, 0x40, 0x08, 0]), 0],
    ["s.webp", webpOf("VP8 ", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x20, 0x01, 0x30, 0x02]), 0],
    ["clip.mp4", mp4({ w: 640, h: 360 }), 0],
    ["late.mp4", mp4({ last: true, w: 320, h: 240, ms: 1000, media: 200_000 }), 0],
    ["tone.wav", wav(2), 2],
    ["part2.mp4", mp4({ codec: "mp4v" }), 2],
    ["clear.png", clear, 2],
  ] as const)
    await check(["map", "add", "plan", "--file", name], {
      code,
      env: ffmpegEnv,
      setup: withFfmpeg(name, data),
      after: ffmpegArgs,
    });
}

async function notifications() {
  const device = { id: 3, label: "Phone", scopes: ["answer", "review"] };
  const push = {
    devices: [device, { ...device, failed: true }, { ...device, scopes: [] }],
    looking: [device],
  };
  const entry = { at: now().toISOString(), kind: "queue", device, attempt: 2 };
  const next = now().toISOString();
  const entries = [
    { ...entry, outcome: "sent", service: "localhost", status: 201, ms: 10 },
    { ...entry, outcome: "failed", next, error: "No reply" },
    { ...entry, outcome: "failed", kind: "test", status: 410 },
    { ...entry, outcome: "failed", kind: "held" },
    { ...entry, outcome: "off", kind: "held" },
    ...["looking", "gap", "nothing", "no_devices", "off"].flatMap((outcome) =>
      ["queue", "opinion", "held"].map((kind) => ({ ...entry, kind, outcome, next })),
    ),
    { ...entry, kind: "opinion", outcome: "sent", status: 201 },
    { ...entry, kind: "opinion", outcome: "failed", attempt: 1, error: "Gone" },
    { ...entry, kind: "other", outcome: "sent" },
    { ...entry, kind: "constructor", outcome: "nothing" },
    { ...entry, kind: undefined, outcome: "gap" },
  ];
  await check(["notify"]);
  for (const flags of [[], ["--json"]]) {
    await check(["notify", ...flags], {
      reply: respond({
        getSettings: { notify: { enabled: false, held: false, minGapMinutes: 3 } },
        listPushDevices: push,
      }),
    });
    await check(["notify", "log", ...flags], { reply: respond({ pushLog: { entries } }) });
  }
  for (const args of [
    ["on"],
    ["off", "--json"],
    ["held", "off"],
    ["held", "on"],
    ["gap", "1.5"],
    ["gap", "0"],
    ["log"],
  ])
    await check(["notify", ...args]);
  for (const args of [
    ["gap", "1441"],
    ["gap", "NaN"],
    ["held", "no"],
    ["off", "more"],
  ])
    await check(["notify", ...args], { code: 1 });
  await check(["notify", "test"], { reply: respond({ testPush: { sent: true, devices: 1 } }) });
  await check(["notify", "test", "--json"], {
    reply: respond({ testPush: { sent: false } }),
    code: 1,
  });
  await check(["notify", "log"], { reply: respond({ pushLog: fault("forbidden") }), code: 2 });
  await check(["notify", "on"], { reply: respond({ putSettings: fault("forbidden") }), code: 2 });
}

async function access() {
  const me = {
    open: false,
    scopes: ["ask", "answer", "watch", "admin"],
    project: "app",
    lane: "work*",
  };
  const pairing = { url: url + "/pair#fixture", code: "AA22-BB33", expiresAt: now().toISOString() };
  const reply = respond({ me, startPairing: pairing });
  for (const flags of [
    [],
    ["--no-qr", "--admin"],
    ["--scope", "answer", "--scope", "watch", "--label", "Mobile", "--admin", "--json"],
  ])
    await check(["signin", ...flags], { reply });
  for (const size of [32, 55, 80, 110, 160, 215, 300, 700, 1500, 2200]) {
    const link = pairing.url + "f".repeat(size);
    await check(["signin", "--scope", "answer"], {
      reply: respond({ startPairing: { ...pairing, url: link } }),
    });
  }
  await check(["signin", "--no-qr", "--scope", "admin", "--admin"], {
    reply: respond({
      me,
      startPairing: { ...pairing, expiresAt: new Date(Date.now() + 600_000).toISOString() },
    }),
  });
  await check(["signin"], {
    code: 1,
    reply: respond({ startPairing: { ...pairing, url: pairing.url + "f".repeat(2400) } }),
  });
  await check(["signin"], { code: 1, open: true, env: { SHOWBY_TOKEN: undefined } });
  await check(["signin", "--scope", "bad"], { code: 1 });
  await check(["signin"], { code: 2, reply: respond({ startPairing: fault("forbidden") }) });
  const session = {
    ...me,
    id: 42,
    label: "Mobile",
    via: "token",
    lastUsedAt: "yesterday",
    descendants: 2,
  };
  const sessions = [
    session,
    { ...session, id: 43, state: "left" },
    { ...session, id: 44, state: "lapsed" },
  ];
  const passkeys = [
    { ...session, createdAt: "today" },
    { ...session, createdAt: "today", lastUsedAt: undefined },
  ];
  const madeBy = { kind: "session", id: 3, label: "Desk", state: "left" };
  const info = { ...me, name: "fixture", id: 9, madeBy, descendants: 1 };
  const createToken = { token: info, secret: "fixture-secret" };
  await check(["devices"]);
  await check(["token", "list"]);
  for (const flags of [[], ["--json"]]) {
    await check(["devices", ...flags], {
      reply: respond({ listSessions: { sessions }, listPasskeys: { passkeys } }),
    });
    await check(
      [
        "token",
        "new",
        "fixture",
        "--scope",
        "ask",
        "--scope",
        "watch",
        "--project",
        "app",
        "--lane",
        "work*",
        ...flags,
      ],
      { reply: respond({ createToken }) },
    );
    await check(["token", "list", ...flags], {
      reply: respond({ listTokens: { tokens: [info, { ...info, madeBy: undefined }] } }),
    });
  }
  await check(["token", "new", "fixture", "--scope", "ask"], { reply: respond({ createToken }) });
  for (const [cmd, verb, op] of [
    ["devices", "revoke", "revokeSession"],
    ["devices", "remove-passkey", "removePasskey"],
    ["token", "revoke", "revokeToken"],
  ] as const) {
    await check([cmd, verb, "bad"], { code: 1 });
    for (const ok of [true, false]) {
      const result = {
        [op === "removePasskey" ? "removed" : "revoked"]: ok,
        ended: ok ? (cmd === "devices" ? 1 : 2) : 0,
        pluginsOff: ok ? 2 : 0,
      };
      await check([cmd, verb, "9"], { reply: respond({ [op]: result }) });
    }
    await check([cmd, verb, "9"], { reply: respond({ [op]: fault("forbidden") }), code: 2 });
  }
  for (const args of [
    ["devices", "bad"],
    ["token"],
    ["token", "new"],
    ["token", "new", "name", "--scope", "unknown"],
    ["token", "list", "--scope", "ask"],
    ["token", "revoke", "1", "--json"],
  ])
    await check(args, { code: 1 });
}

async function plugins() {
  const manifest = {
    name: "Demo",
    id: "demo",
    version: "1.0",
    entry: "lib/app.js",
    kinds: [{ kind: "demo", name: "Demo", match: { ext: [".test"] } }],
    panels: [{ slot: "page", id: "main", name: "Demo" }],
    controls: [{ id: "score", name: "Score", answers: true }],
  };
  const setup = () => {
    mkdirSync(join(cwd, "demo/lib"), { recursive: true });
    writeFileSync(join(cwd, "demo/showby.json"), JSON.stringify({ ...manifest, ignored: true }));
    writeFileSync(join(cwd, "demo/.hidden"), "skip");
    writeFileSync(join(cwd, "demo/lib/app.js"), "export default {}");
    writeFileSync(join(cwd, "demo/lib/.skip"), "skip");
    writeFileSync(join(cwd, "demo/demo.css"), "body {}");
  };
  const plugin = { manifest, enabled: true, madeBy: { kind: "person" } };
  await check(["plugin", "list"]);
  for (const flags of [[], ["--enable"], ["--enable", "--json"]]) {
    await check(["plugin", "add", "demo", ...flags], { setup });
    await check(["plugin", "list", ...flags], {
      reply: respond({ listPlugins: { plugins: [plugin] } }),
    });
  }
  for (const verb of ["enable", "disable", "remove"]) {
    await check(["plugin", verb, "demo"], {
      reply: respond({
        setPluginEnabled: { ...plugin, enabled: verb === "enable" },
        deletePlugin: { deleted: true },
      }),
    });
    await check(["plugin", verb], { code: 1 });
  }
  await check(["plugin", "remove", "absent"]);
  await check(["plugin", "add", "demo"], {
    setup,
    reply: respond({ putPlugin: fault("forbidden") }),
    code: 2,
  });
  for (const args of [["plugin"], ["plugin", "add"], ["plugin", "add", "missing"]])
    await check(args, { code: 1 });
  for (const input of [
    "{",
    "{}",
    JSON.stringify({ ...manifest, id: "A", kinds: [{ kind: "Bad" }] }),
    ...malformed,
  ]) {
    await check(["plugin", "add", "."], {
      code: 1,
      setup() {
        writeFileSync(join(cwd, "showby.json"), input);
      },
    });
  }
}

async function backdrops() {
  const picture = {
    mime: "image/png",
    size: 1025,
    fit: "cover",
    anchor: "center",
    pixels: "auto",
    scrim: null,
  };
  const page = { dark: picture, headline: "Ready", line: "All done" };
  await check(["backdrop", "show"]);
  for (const flags of [[], ["--json"]]) {
    await check(["backdrop", "show", ...flags], { reply: respond({ emptyPage: page }) });
    await check(["backdrop", "clear", "--scheme", "light", ...flags]);
    await check(
      [
        "backdrop",
        "set",
        "a.png",
        "--fit",
        "contain",
        "--pixels",
        "crisp",
        "--anchor",
        "top-left",
        "--scrim",
        "0.2",
        ...flags,
      ],
      { reply: respond({ setBackdrop: page }) },
    );
  }
  await check(["backdrop", "clear"]);
  const dot = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const png = () => writeFileSync(join(cwd, "dot.png"), dot);
  await check(["backdrop", "set", "dot.png", "--json"], { setup: png });
  await check(["backdrop", "set", "dot.png", "--scheme", "dark", "--scrim", "0.5"], { setup: png });
  await check(["backdrop", "set", "a.png"], { code: 1 });
  await check(["backdrop", "set", "--scheme", "light", "--scrim", "1"], {
    reply: respond({ setBackdrop: { light: { ...picture, scrim: 1 } } }),
  });
  await check(["backdrop", "set", "a.png"], {
    code: 2,
    reply: respond({ me: { scopes: ["ask"] } }),
  });
  await check(["backdrop", "clear"], {
    code: 2,
    reply: respond({ clearBackdrop: fault("forbidden") }),
  });
  await check(["backdrop", "set", "big.png"], {
    code: 2,
    setup() {
      writeFileSync(join(cwd, "big.png"), new Uint8Array(9 * 1024 ** 2));
    },
  });
  for (const args of [
    [],
    ["set"],
    ["set", "missing"],
    ["set", "a", "b"],
    ["show", "--scheme", "bad"],
    ["set", "--fit", "bad"],
    ["set", "--anchor", "bad"],
    ["set", "--pixels", "bad"],
    ["set", "--scrim", "2"],
  ])
    await check(["backdrop", ...args], { code: 1 });
}

async function opener() {
  // A private PATH makes it impossible to launch an actual browser.
  const openerEnv = { PATH: cwd };
  await check(["open", "--bad"], { code: 1, env: openerEnv });
  if (process.platform === "win32") return;
  await check(["open"], { code: 1, env: openerEnv });
  const file = join(cwd, process.platform === "darwin" ? "open" : "xdg-open");
  await check(["open"], {
    env: openerEnv,
    setup() {
      writeFileSync(file, '#!/bin/sh\nprintf "%s" "$1" > opened\n');
      chmodSync(file, 0o700);
    },
    async after() {
      const path = join(cwd, "opened");
      await until(() => existsSync(path) && readFileSync(path, "utf8") === url);
      return readFileSync(path, "utf8");
    },
  });
}

// Only the unauthenticated loopback probe has a deadline. Exercise the real
// ten-second timeout for all eight clients at once, on an isolated listener.
async function probeTimeouts() {
  let probes = 0;
  const silent = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    async fetch(req) {
      assert.equal(new URL(req.url).pathname, "/api/me");
      assert.equal(req.method, "POST");
      assert.equal(req.headers.get("authorization"), null);
      probes++;
      await new Promise<void>((resolve) =>
        req.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return new Response(null, { status: 503 });
    },
  });
  const address = "http://127.0.0.1:" + silent.port;
  const commands = [
    ["notify"],
    ["signin"],
    ["devices"],
    ["token", "list"],
    ["plugin", "list"],
    ["theme", "list"],
    ["backdrop", "show"],
    ["open"],
  ];
  async function timeout(cli: string[], args: string[]) {
    const child = spawn(cli, args, {
      PATH: cwd,
      SHOWBY_HOME: join(root, "probe"),
      SHOWBY_URL: address,
      SHOWBY_TOKEN: undefined,
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      const [code, out, err] = await Promise.all([
        child.exited,
        child.stdout.text(),
        child.stderr.text(),
      ]);
      assert.equal(child.signalCode, null, args.join(" ") + ": " + err);
      return { code, out, err };
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    if (skip("probe timeouts")) return;
    const pairs = await Promise.all(
      commands.map((args) => Promise.all([timeout(ts, args), timeout(rust, args)])),
    );
    assert.equal(probes, commands.length * 2);
    for (const [reference, actual] of pairs) {
      assert.equal(reference.code, 1);
      assert.match(reference.err, /did not answer within 10 seconds/);
      assert.deepStrictEqual(actual, reference);
      passed++;
    }
  } finally {
    await silent.stop(true);
  }
}

// Malformed JSON, as files are written: each reader must fail in the words Bun's JSON.parse uses.
const malformed: (string | Buffer)[] = [
  '[{"op":"add","text":"Fi',
  '[{"op":"add","text":"x",}]',
  '[{"op":"add","text":"x"},]',
  '[{"op:"add"}]',
  "",
  "  \n",
  "not json",
  "\ufeff[]",
  '{"op":"add"}}',
  '{"a":tru}',
  '["\\x"]',
  '["\\u12"]',
  '["\\u00zz"]',
  "[1e]",
  "[1.e5]",
  "[-]",
  "{'a':1}",
  "[\u00a0]",
  "[\u0001]",
  '["a\nb"]',
  "[1;]",
  "[1]//",
  Buffer.from([0x5b, 0xff, 0x5d]),
  Buffer.from([0x22, 0xc3, 0x22]),
];
const writeFixture = (file: string, data: unknown) => () => {
  writeFileSync(join(cwd, file), typeof data === "string" ? data : JSON.stringify(data));
};
const readFixture = (file: string) => () => readFileSync(join(cwd, file), "utf8");

async function themes() {
  const calm = {
    id: "calm",
    name: 'Calm <&>"',
    scheme: "light",
    tokens: { accent: "#0071e3", dim: "#ddd" },
  };
  const saved = { listThemes: { themes: [calm] } };
  const current = { getSettings: { theme: { follow: "system", light: "calm", dark: "room" } } };
  const setup = writeFixture("calm.json", {
    ...calm,
    tokens: { "--accent": "#0071e3", dim: "#ddd" },
  });
  for (const flags of [[], ["--json"]]) {
    await check(["theme", "tokens", ...flags]);
    await check(["theme", "list", ...flags], { reply: respond(saved) });
    await check(["theme", "show", "room", ...flags]);
    await check(["theme", "show", "calm", ...flags], { reply: respond(saved) });
    await check(["theme", "add", "calm.json", ...flags], { setup });
  }
  await check(["theme", "new", "calm-dark", "--scheme", "dark"], {
    after: readFixture("calm-dark.json"),
  });
  await check(
    ["theme", "new", "custom", "--name", "Quiet", "--scheme", "light", "--out", "custom.txt"],
    { after: readFixture("custom.txt") },
  );
  await check(["theme", "new", "simple", "--scheme", "light", "-"]);
  await check(["theme", "new", "simple", "--scheme", "dark", "a.png"], {
    code: 1,
    after: readFixture("a.png"),
  });
  await check(["theme", "check", "calm.json"], { setup });
  const css = writeFixture(
    "Bright Day.css",
    "/* ignored */ :root { --accent: #123; --space: .3rem; } .x { --a: 3 } :root{ --accent: hsl(.5turn 80% 55%); --type-ui: Inter, sans-serif }",
  );
  await check(["theme", "check", "Bright Day.css", "--scheme", "light"], { setup: css });
  await check(["theme", "add", "Bright Day.css", "--scheme", "dark"], { setup: css });
  await check(["theme", "check", "Bright Day.css"], { code: 1, setup: css });
  for (const tokens of [
    {
      background: "#eee",
      foreground: "rgb(250 222 205 / 75%)",
      accent: "hsl(120deg, 50%, 50%)",
      dim: "rgba(10, 35, 70, .2)",
    },
    {
      background: "white",
      foreground: "oklab(0.9 0.01 -.1)",
      accent: "oklch(80% 0.08 280)",
      dim: "salmon",
    },
    { background: "#aaa8", accent: "light-dark(#000, #fff)", foreground: "currentColor" },
    {
      accent: "color-mix(in srgb, blue 20%, red)",
      dim: "color(display-p3 1 0 0 / .5)",
      ok: "hwb(120deg 3% 5%)",
    },
  ])
    await check(["theme", "check", "theme.json"], {
      setup: writeFixture("theme.json", { ...calm, tokens }),
    });
  for (const input of [
    { ...calm, id: "room" },
    {
      ...calm,
      tokens: {
        border: "blue",
        acccent: "#333",
        accent: "bad",
        space: "small",
        Unknown: "?",
        dim: "foo;bar",
        radius: "",
        "z-unknown-thing": "?",
      },
    },
    { ...calm, tokens: { accent: "rgb(1,2)", foreground: "color-mix(red, blue)", space: "10" } },
  ])
    await check(["theme", "add", "bad.json"], { setup: writeFixture("bad.json", input), code: 2 });
  for (const bad of [
    "{",
    {},
    { ...calm, id: "Bad", scheme: "bad", tokens: { space: 5 } },
    ...malformed,
  ])
    await check(["theme", "check", "bad.json"], {
      setup: Buffer.isBuffer(bad)
        ? () => writeFileSync(join(cwd, "bad.json"), bad)
        : writeFixture("bad.json", bad),
      code: 1,
    });
  await check(["theme", "check", "empty.css", "--scheme", "dark"], {
    code: 1,
    setup: writeFixture("empty.css", ".body { --accent: red }"),
  });
  await check(["theme", "preview", "calm.json"], {
    setup,
    after: readFixture("calm-preview.html"),
  });
  await check(["theme", "preview", "room", "--out", "-"]);
  await check(["theme", "preview", "calm", "--out", "demo.html"], {
    reply: respond(saved),
    after: readFixture("demo.html"),
  });
  await check(["theme", "add", "calm.json"], {
    setup,
    reply: respond({ ...saved, ...current, putTheme: calm }),
  });
  for (const code of ["invalid", "forbidden"])
    await check(["theme", "add", "calm.json"], {
      setup,
      code: 2,
      reply: respond({ putTheme: fault(code, "This theme cannot be saved:\n  Check the accent.") }),
    });
  await check(["theme", "use", "room"]);
  for (const mode of ["light", "dark", "system"]) {
    await check(["theme", "use", "calm"], {
      reply: respond({
        ...saved,
        getSettings: { theme: { follow: mode, light: "paper", dark: "room" } },
        putSettings: {},
      }),
    });
  }
  await check(["theme", "remove", "calm"], {
    reply: respond({ ...saved, ...current, putSettings: {}, deleteTheme: { deleted: true } }),
  });
  await check(["theme", "remove", "calm"], {
    reply: respond({ ...saved, deleteTheme: fault("forbidden") }),
    code: 2,
  });
  await check(["theme", "use", "paper"], {
    reply: respond({ putSettings: fault("forbidden") }),
    code: 2,
  });
  for (const args of [
    [],
    ["wrong"],
    ["new"],
    ["new", "bad"],
    ["new", "BAD", "--scheme", "dark"],
    ["new", "paper", "--scheme", "light"],
    ["check"],
    ["add", "missing.css"],
    ["show"],
    ["use", "missing"],
    ["remove", "room"],
  ])
    await check(["theme", ...args], { code: 1 });
}

try {
  await suite();
  await probeTimeouts();
  console.log(passed + " matched, " + failed + " failed");
  if (failed) process.exitCode = 1;
} finally {
  await server.stop(true);
  rmSync(root, { recursive: true, force: true });
}
