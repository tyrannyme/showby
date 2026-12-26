// Runs the built binary as a person and an agent would: its local host, its commands, a wake, a
// notification and passkeys. The tests run from the source, where all of Bun is there; only this
// shows that the binary kept what showby uses.
//
//   bun run scripts/smoke.ts [<binary>]    the one in out/ for this platform, unless named
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createClient, type ShowbyClient } from "@showby/protocol";
import { softAuthenticator } from "../../../packages/server/test/authenticator.ts";
import { pushService } from "../../../packages/server/test/push-fake.ts";

const repo = resolve(import.meta.dir, "../../..");
const os = process.platform === "win32" ? "windows" : process.platform;
const exe = os === "windows" ? ".exe" : "";
const binary = resolve(
  process.argv[2] ?? join(import.meta.dir, `../out/showby-${os}-${process.arch}${exe}`),
);
const home = mkdtempSync(join(tmpdir(), "showby-smoke-"));

const PHONE_SITE = "https://push.example.net";
const phones = pushService();
const pushSite = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) =>
    phones.fetch(new Request(PHONE_SITE + new URL(request.url).pathname, request)),
});

let failures = 0;
async function step(name: string, work: () => unknown): Promise<void> {
  let problem = "";
  try {
    if ((await work()) === false) problem = "not as expected";
  } catch (error) {
    problem = String(error);
  }
  if (problem) failures++;
  console.log(problem ? `FAIL  ${name}: ${problem.slice(0, 600)}` : `ok    ${name}`);
}

async function until(done: () => unknown, seconds: number): Promise<void> {
  for (const end = Date.now() + seconds * 1000; !(await done()); await Bun.sleep(50)) {
    if (Date.now() > end) throw new Error(`nothing after ${seconds} s`);
  }
}

/** Nothing of the caller's own Showby or agent session reaches the binary. */
function environment(url: string): Record<string, string | undefined> {
  const kept = Object.entries(process.env).filter(
    ([name]) => !/^(SHOWBY|T3|CLAUDE|CODEX)/.test(name),
  );
  return {
    ...Object.fromEntries(kept),
    SHOWBY_HOME: home,
    SHOWBY_URL: url,
    SHOWBY_ORIGIN: url,
    SHOWBY_PROJECT: "smoke",
    SHOWBY_LANE: "main",
    SHOWBY_PUSH_TEST_TARGET: `http://127.0.0.1:${pushSite.port}`,
  };
}

/** A port nothing uses now. */
function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  probe.stop(true);
  return port!;
}

async function serve(flags: string[], extra: Record<string, string> = {}) {
  const port = freePort();
  const url = `http://localhost:${port}`;
  const env = { ...environment(url), ...extra };
  const child = Bun.spawn([binary, "serve", "--port", String(port), ...flags], {
    env,
    cwd: home,
    stdout: "ignore",
    stderr: "pipe",
  });
  const said = new Response(child.stderr).text();
  const answers = () =>
    fetch(url).then(
      () => true,
      () => false,
    );
  await until(async () => child.exitCode !== null || (await answers()), 20);
  if (child.exitCode !== null) throw new Error(`serve ended: ${await said}`);
  return { url, env, child, said };
}

function client(url: string, token?: string): ShowbyClient {
  const fromPage = (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", url);
    return fetch(input, { ...init, headers });
  };
  return createClient({ baseUrl: url, token, fetch: fromPage as typeof fetch });
}

/** Runs one command. Never blocks: the phones' site it may reach is served from here. */
async function command(env: Record<string, string | undefined>, argv: string[]): Promise<string> {
  const run = Bun.spawn([binary, ...argv], {
    env,
    cwd: home,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  const [out, err] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (run.exitCode !== 0) throw new Error(`exit ${run.exitCode}: ${out}${err}`);
  return out;
}

async function refused(work: Promise<unknown>): Promise<boolean> {
  return work.then(
    () => false,
    () => true,
  );
}

async function smoke(): Promise<void> {
  const { url, env, child, said } = await serve([]);
  const person = client(url);
  const showby = (...argv: string[]) => command(env, argv);

  const icon = join(repo, "packages/web/public/icons/icon-192.png");
  await Bun.write(join(home, "page.css"), "h1 { color: red }");
  await Bun.write(join(home, "page.html"), '<link rel="stylesheet" href="page.css"><h1>hello</h1>');
  await Bun.write(join(home, "note.md"), "# A note");

  await step("the page and its script are inside", async () => {
    const page = await (await fetch(url)).text();
    const script = /\/assets\/index-[^"]+\.js/.exec(page)?.[0];
    return script !== undefined && (await (await fetch(url + script)).text()).length > 100_000;
  });

  const heard: string[] = [];
  const live = new WebSocket(`${url.replace("http", "ws")}/api/live`);
  live.addEventListener("message", (event) => heard.push(String(event.data)));
  await step("the live socket opens", () => until(() => heard.length > 0, 5));

  await step("ask, with files and a wake", async () => {
    await showby("ask", "Which one?", icon, "page.html", "--options", "--wake", "echo x> woke");
  });
  const id = (await person.listAsks({ project: "smoke" })).asks[0]!.id;
  await step("the ask is heard live", () => until(() => heard.length > 1, 5));
  await step("a page opens with its files, sandboxed, and a range of a file is sent", async () => {
    const view = await person.openPage(id, 1);
    const page = await fetch(url + view.url);
    const style = await fetch(new URL("page.css", url + view.url));
    const part = await fetch(`${url}/api/files/${id}/0`, { headers: { range: "bytes=1-3" } });
    const policy = page.headers.get("content-security-policy") ?? "";
    const styled = (await style.text()).includes("color: red");
    return (
      styled && policy.includes("sandbox") && part.status === 206 && (await part.text()) === "PNG"
    );
  });
  await step("the answer wakes the asker and is read", async () => {
    await person.answer({ id, verdict: { kind: "choice", choice: 1, text: "ñ, warmer" } });
    // The waker waits 30 s for more answers before it rings.
    await until(() => existsSync(join(home, "woke")), 60);
    const first = await showby("answers");
    return first.includes("ñ, warmer") && (await showby("answers")).includes(`ask ${id} at`);
  });
  // Twice, since the second time finds two finished wakes of the ask to choose from.
  for (const time of ["", ", and again"]) {
    await step(`an answer taken back wakes the asker at once${time}`, async () => {
      if (time) {
        await person.answer({ id, verdict: { kind: "choice", choice: 0 } });
        await showby("answers");
      }
      rmSync(join(home, "woke"));
      await person.takeBack({ id });
      await until(() => existsSync(join(home, "woke")), 10);
      return (await showby("answers")).includes("ANSWER TAKEN BACK");
    });
  }
  await person.answer({ id, verdict: { kind: "choice", choice: 1 } });

  await step("a notification is signed, encrypted and delivered", async () => {
    await person.subscribePush(await phones.subscribe("Phone"));
    await showby("notify", "on");
    await showby("notify", "test");
    await until(() => phones.received.length > 0, 10);
  });

  const commands: string[][] = [
    ["fyi", "Done", "note.md"],
    ["status"],
    ["show", String(id)],
    ["files", String(id)],
    ["projects"],
    ["project", "icon", icon],
    ["settings"],
    ["notify", "log"],
    ["devices"],
    ["token", "new", "smoke", "--scope", "ask"],
    ["token", "list"],
    ["theme", "new", "smoke", "--scheme", "light"],
    ["theme", "add", "smoke.json"],
    ["theme", "preview", "smoke"],
    ["theme", "use", "smoke"],
    ["backdrop", "set", icon],
    ["backdrop", "show"],
    ["plugin", "add", join(repo, "plugins/rating"), "--enable"],
    ["plugin", "list"],
    ["map", "add", "plan", "First words"],
    ["map", "add", "plan", "--file", icon],
    ["map", "show", "plan"],
    ["hold", "other/*"],
    ["held"],
    ["wake"],
    ["fame"],
    ["try"],
    ["snooze", "--mine", "--for", "2h"],
  ];
  for (const argv of commands) {
    const words = argv.map((word) => word.replace(repo, "").replace(/^[\\/]/, ""));
    await step(`showby ${words.join(" ")}`, async () => void (await showby(...argv)));
  }

  live.close();
  child.kill();
  await child.exited;
  await step("the host reports no error", async () => {
    const text = await said;
    if (/error|removed/i.test(text)) throw new Error(text);
  });
}

/** Open mode has no sign-in, so this host asks for one. */
async function passkeys(): Promise<void> {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const { url, env, child } = await serve(["--remote", "--data", join(home, "guarded")], {
    SHOWBY_PERSON_TOKEN: token,
    SHOWBY_TOKEN: token,
  });
  const person = client(url, token);
  const stranger = client(url);
  await step("showby signin", async () => void (await command(env, ["signin", "--label", "x"])));
  await step("a caller with no token is refused", () => refused(stranger.queue()));
  for (const [name, algorithm] of [
    ["ES256", -7],
    ["RS256", -257],
    ["Ed25519", -8],
  ] as const) {
    await step(`a ${name} passkey signs in, and a bad signature does not`, async () => {
      const key = await softAuthenticator(algorithm);
      const made = await key.register(await person.passkeyRegisterOptions(), url);
      await person.passkeyRegister(made);
      await stranger.passkeySignIn(await key.sign(await stranger.passkeyOptions(), url));
      const bad = await key.sign(await stranger.passkeyOptions(), url, { badSignature: true });
      return refused(stranger.passkeySignIn(bad));
    });
  }
  child.kill();
  await child.exited;
}

console.log(`${binary}, ${(statSync(binary).size / 1024 ** 2).toFixed(1)} MB`);
await step("the local host and the commands", smoke);
await step("sign-in", passkeys);
pushSite.stop(true);
try {
  rmSync(home, { recursive: true, force: true });
} catch {
  // Windows keeps a folder while the waker, which ends by itself, still runs in it.
}
console.log(failures === 0 ? "The binary works." : `${failures} failed.`);
process.exit(failures === 0 ? 0 : 1);
