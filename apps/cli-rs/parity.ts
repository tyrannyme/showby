// Run explicitly after cargo build --release. No installed CLI or user config.
import { VERSION } from "../cli/src/commands/local.ts";
import assert from "node:assert/strict";
import {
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
  wakeKey,
  wakerRunning,
} from "../cli/src/waker/store.ts";
import { makeAsk, makeLetter } from "../cli/test/helpers.ts";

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
  setup?: () => void;
  after?: () => unknown;
  reply?: Reply;
  lock?: boolean;
  open?: boolean;
};
function spawn(cli: string[], args: string[], extra: Scenario["env"] = {}) {
  return Bun.spawn([...cli, ...args], {
    cwd,
    env: { ...env, ...extra },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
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
    s.setup?.();
    intercept = s.reply ?? (() => undefined);
    const proc = spawn(cli, args, s.env);
    const timer = setTimeout(() => proc.kill("SIGKILL"), 15000);
    try {
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        proc.stdout.text(),
        proc.stderr.text(),
      ]);
      assert.equal(proc.signalCode, null, "command timed out or crashed");
      return { code, stdout, stderr, requests: [...requests], state: s.after?.() };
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
async function check(args: string[], s: Scenario = {}) {
  try {
    const reference = await run(ts, args, s);
    const actual = await run(rust, args, s);
    assert.deepStrictEqual(actual, reference);
    assert.equal(reference.code, s.code ?? 0, reference.stderr);
    passed++;
  } catch (error) {
    failed++;
    console.error(JSON.stringify(args), error);
  }
}
const json = Response.json;
async function suite() {
  await check([], { code: 1 });
  await check(["--version"]);
  await check(["--help"]);
  for (const name of readFileSync(join(import.meta.dir, "assets/help.txt"), "utf8").matchAll(
    /^### (\w+)$/gm,
  ))
    await check([name[1]!, "-h"]);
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
    "Neither",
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
  await check(["settings", "set", "price.page", "8.5"]);
  await check(["settings", "set", "notNowMinutes", "900000"], { code: 1 });
  await check(["hold", "test/*"]);
  await check(["hold", "bad"], { code: 1 });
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
  await downloads();
  await wakes();
  await parts();
  for (const mode of ["socket", "poll", "change-server"] as const) {
    const reference = await follow(ts, mode);
    const actual = await follow(rust, mode);
    assert.deepStrictEqual(actual, reference);
    passed++;
  }
}
async function downloads() {
  const bytes = Buffer.from("The file.");
  const files = ["A.png", "a.PNG", "0-a.png", "../notes.txt", "café.txt", "cafe\u0301.txt"].map(
    (name, index) => ({
      name,
      index,
      kind: "picture",
      label: "file " + index,
      price: 5,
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
}
async function until(test: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!test()) {
    assert(Date.now() < deadline, "timed out waiting for waker: " + JSON.stringify(requests));
    await Bun.sleep(15);
  }
}

// Socket open, sequence frames and new-file scans may coalesce or race. Compare
// the distinct requests, plus the exact process output and wake side effects.
async function follow(cli: string[], mode: "socket" | "poll" | "change-server") {
  const socket = mode !== "poll";
  const changeServer = mode === "change-server";
  const sql = reset();
  live = socket;
  let ready = false;
  const login = (secret: string, server = url) =>
    writeFileSync(join(home, "login.json"), JSON.stringify({ url: server, token: secret }));
  login("old", changeServer ? url + "/primary" : url);
  addWake(home, { ...wake(), token: undefined });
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
  const timeout = setTimeout(() => proc.kill("SIGKILL"), 10000);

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
    await until(() => listFinished(home, "done").length === 1);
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
  await check(["ask", "Which?", "clip.webm", "--options", "--json"], {
    setup() {
      joins = 0;
      const data = new Uint8Array(64 * 1024 ** 2);
      data[0] = 9;
      writeFileSync(join(cwd, "clip.webm"), data);
    },
    reply: (path) => {
      if (path.endsWith("/join"))
        return ++joins === 1 ? fault("missing_blob") : json({ size: 64 * 1024 ** 2 });
      if (path.endsWith("?part"))
        return requests.length === 2
          ? new Response(null, { status: 404 })
          : json({ size: 32 * 1024 ** 2 });
      if (path.startsWith("/api/blobs/")) return new Response(null, { status: 404 });
      if (path === "/api/ask") return json({ ask, replaced: [], warnings: [] });
    },
    after: () => {
      assert.equal(joins, 2);
    },
  });
}
try {
  await suite();
  console.log(passed + " matched, " + failed + " failed");
  if (failed) process.exitCode = 1;
} finally {
  await server.stop(true);
  rmSync(root, { recursive: true, force: true });
}
