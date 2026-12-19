import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  ShowbyError,
  type Settings,
  type SettingsChange,
} from "@showby/protocol";
import { listHoldWakes } from "../src/waker/store.ts";
import { fakeClient, harness, makeAsk, makeLetter, tempDir } from "./helpers.ts";

/** A client holding settings in memory, merged the way the core merges them. */
function settingsClient(start: Partial<Settings> = {}) {
  let settings: Settings = { ...DEFAULT_SETTINGS, ...start };
  const client = fakeClient({
    getSettings: () => settings,
    putSettings: (change: SettingsChange) => {
      settings = {
        ...settings,
        ...change,
        price: { ...settings.price, ...change.price },
        theme: { ...settings.theme, ...change.theme },
        notify: { ...settings.notify, ...change.notify },
      };
      return settings;
    },
    held: () => ({
      asks: [makeAsk({ id: 9, state: "held", place: undefined, project: "intern", lane: "a" })],
    }),
  });
  return { client, settings: () => settings };
}

const forbidden = (scope: string) => () => {
  throw new ShowbyError(
    "forbidden",
    `This token may not call that: it needs the "${scope}" scope.`,
  );
};

describe("hold, unhold and held", () => {
  test("hold adds a lane pattern once, unhold removes it, and both need a pattern and admin", async () => {
    const s = settingsClient({ heldLanes: ["bot/*"] });
    const h = harness(s.client);
    expect(await h.run(["hold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["bot/*", "intern/*"]);
    expect(h.out()).toContain('holding lanes matching "intern/*"');
    expect(await h.run(["hold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["bot/*", "intern/*"]);
    expect(h.out()).toContain("already held");
    expect(await h.run(["unhold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["bot/*"]);
    expect(await h.run(["unhold", "x/*"])).toBe(1);
    expect(h.err()).toContain('Held now: "bot/*"');
    // A pattern with no project part matches nothing, so it says what to type.
    for (const args of [["hold"], ["hold", "intern"]]) {
      const bad = harness(s.client);
      expect(await bad.run(args)).toBe(1);
      expect(bad.err()).toContain('showby hold "intern/*"');
    }
    const refused = harness(fakeClient({ getSettings: forbidden("watch") }));
    expect(await refused.run(["hold", "intern/*"])).toBe(2);
    expect(refused.err()).toContain('"admin" scope');
  });

  test("hold --wake keeps a wake for the pattern on this machine, even one already held; unhold removes it", async () => {
    const s = settingsClient({ heldLanes: ["intern/*"] });
    const h = harness(s.client);
    const home = h.ctx.env.SHOWBY_HOME as string;
    expect(await h.run(["hold", "intern/*", "--wake", "wake-holder --marker-4410"])).toBe(0);
    expect(h.out()).toContain("already held");
    expect(listHoldWakes(home)).toMatchObject([
      { pattern: "intern/*", command: "wake-holder --marker-4410", cwd: h.ctx.cwd },
    ]);
    expect(JSON.stringify(s.client.calls)).not.toContain("marker-4410");
    expect(await h.run(["held"])).toBe(0);
    expect(h.out()).toContain('"intern/*" wakes: wake-holder --marker-4410');
    expect(await h.run(["unhold", "intern/*"])).toBe(0);
    expect(h.out()).toContain("its wake is removed");
    expect(listHoldWakes(home)).toEqual([]);
  });

  test("hold in a T3 Code thread rings that thread, a --wake of its own runs as given, and --no-wake keeps none", async () => {
    const thread = { T3CODE_THREAD_ID: "thread-a", T3CODE_CLI_PATH: "/bin/t3" };
    const s = settingsClient();
    const home = tempDir();
    const at = (env: Record<string, string> = {}) =>
      harness(s.client, { env: { SHOWBY_HOME: home, ...thread, ...env } });
    const own = at();
    expect(await own.run(["hold", "intern/*"])).toBe(0);
    expect(own.out()).toContain(
      "wake: this T3 Code thread (thread-a), rung for each ask held here, unless it was rung for something it has not read",
    );
    expect(listHoldWakes(home)).toMatchObject([
      {
        pattern: "intern/*",
        // Quoted for the shell the waker runs it with: sh, or cmd on Windows.
        command:
          process.platform === "win32"
            ? '"/bin/t3" thread send "thread-a" "Showby has something for you. Run showby answers and do what it says."'
            : "'/bin/t3' thread send 'thread-a' 'Showby has something for you. Run showby answers and do what it says.'",
        session: "t3:thread-a",
        doorbell: true,
      },
    ]);
    expect(await at().run(["hold", "intern/*", "--wake", "my-holder"])).toBe(0);
    expect(listHoldWakes(home)).toMatchObject([{ command: "my-holder", session: "t3:thread-a" }]);
    expect(listHoldWakes(home)[0]?.doorbell).toBeUndefined();
    expect(await at().run(["hold", "game/*", "--no-wake"])).toBe(0);
    expect(listHoldWakes(home).map((hold) => hold.pattern)).toEqual(["intern/*"]);
    expect(await at().run(["hold", "game/*", "--no-wake", "--wake", "x"])).toBe(1);
  });

  test("held lists the held lane patterns, then the asks, and only the asks for a review-only token", async () => {
    const h = harness(settingsClient({ heldLanes: ["intern/*"] }).client);
    expect(await h.run(["held"])).toBe(0);
    expect(h.out()).toMatch(/^held lanes: intern\/\*\n\s+9 {2}held {2}intern\/a/);
    const client = fakeClient({ held: () => ({ asks: [] }), getSettings: forbidden("watch") });
    const review = harness(client);
    expect(await review.run(["held"])).toBe(0);
    expect(review.out()).toBe("nothing is waiting for a second look\n");
  });
});

describe("settings", () => {
  test("prints every setting, and set changes one number, saying what it was and keeping the rest", async () => {
    const s = settingsClient({ heldLanes: ["intern/*"] });
    const h = harness(s.client);
    expect(await h.run(["settings"])).toBe(0);
    expect(h.out()).toMatch(/^windowSeconds\s+600$/m);
    expect(h.out()).toMatch(/^price\.clipExtra\s+5$/m);
    expect(h.out()).toMatch(/^heldLanes\s+intern\/\*$/m);
    const set = harness(s.client);
    expect(await set.run(["settings", "set", "windowSeconds", "900"])).toBe(0);
    expect(s.settings().windowSeconds).toBe(900);
    expect(set.out()).toBe("windowSeconds is now 900 (it was 600)\n");
    expect(await set.run(["settings", "set", "price.clipExtra", "2"])).toBe(0);
    expect(s.settings().price).toEqual({ ...DEFAULT_SETTINGS.price, clipExtra: 2 });
    // Only the key that changed is sent, so a change made elsewhere meanwhile stays.
    expect(s.client.calls.filter((c) => c.method === "putSettings").map((c) => c.args[0])).toEqual([
      { windowSeconds: 900 },
      { price: { clipExtra: 2 } },
    ]);
  });

  test("set refuses unknown keys and values out of range, before calling the server", async () => {
    const s = settingsClient();
    for (const args of [
      ["bogus", "1"],
      ["laneLimit", "0"],
      ["laneLimit", "1.5"],
      ["windowSeconds", "lots"],
      ["heldLanes", "x"],
    ]) {
      const h = harness(s.client);
      expect(await h.run(["settings", "set", ...args])).toBe(1);
    }
    expect(s.client.calls).toHaveLength(0);
  });
});

function pluginDir(): string {
  const dir = tempDir();
  mkdirSync(join(dir, "p"));
  writeFileSync(
    join(dir, "p", "showby.json"),
    JSON.stringify({ id: "demo", name: "Demo", version: "1.0.0", entry: "index.js" }),
  );
  writeFileSync(join(dir, "p", "index.js"), "export function mount() {}");
  return dir;
}

function pluginClient() {
  let enabled = false;
  return fakeClient({
    hasBlob: () => false,
    putBlob: (sha: string) => ({ sha256: sha, size: 1 }),
    putPlugin: (input: { manifest: { id: string } }) => ({ manifest: input.manifest, enabled }),
    setPluginEnabled: (input: { id: string; enabled: boolean }) => {
      enabled = input.enabled;
      return { manifest: { id: input.id }, enabled };
    },
  });
}

describe("plugin add", () => {
  test("installs the plugin off and gives the command that turns it on; --enable turns it on", async () => {
    const client = pluginClient();
    const h = harness(client, { cwd: pluginDir() });
    expect(await h.run(["plugin", "add", "p"])).toBe(0);
    expect(h.out()).toContain("(1 file)");
    expect(h.out()).toContain("showby plugin enable demo");
    expect(client.calls.some((c) => c.method === "setPluginEnabled")).toBe(false);
    const on = pluginClient();
    const h2 = harness(on, { cwd: pluginDir() });
    expect(await h2.run(["plugin", "add", "p", "--enable"])).toBe(0);
    expect(on.calls.find((c) => c.method === "setPluginEnabled")?.args[0]).toEqual({
      id: "demo",
      enabled: true,
    });
    expect(h2.out()).toContain("it is on");
  });
});

describe("status", () => {
  test("reads only the waiting asks by state, never the lane's history, and pages through each", async () => {
    const fyi = makeAsk({ kind: "fyi", state: "unseen", id: 8 });
    const client = fakeClient({
      listAsks: ({ state, before }: { state?: string; before?: number }) => {
        if (state === "open") return { asks: [makeAsk({ id: 9 }), makeAsk()] };
        if (state === "held") return { asks: [makeAsk({ id: 6, state: "held" })] };
        if (before === 9) return { asks: [fyi] };
        return { asks: Array.from({ length: 200 }, (_, i) => ({ ...fyi, id: 208 - i })), next: 9 };
      },
    });
    const h = harness(client);
    expect(await h.run(["status", "--json"])).toBe(0);
    expect(JSON.parse(h.out())).toMatchObject({
      asks: [{ id: 6 }, { id: 7 }, { id: 9 }],
      unseenFyis: 201,
    });
    const reads = client.calls.filter((c) => c.method === "listAsks").map((c) => c.args[0]);
    expect(reads).toHaveLength(4);
    for (const read of reads) expect(read).toMatchObject({ project: "test", lane: "lane" });
    expect(reads.map((read) => (read as { state?: string }).state).toSorted()).toEqual([
      "held",
      "open",
      "unseen",
      "unseen",
    ]);
  });

  test("lists the lane's unanswered asks; an ask-only token is told it needs watch, and how many answers wait", async () => {
    const client = fakeClient({
      listAsks: ({ state }: { state?: string }) => ({ asks: state === "open" ? [makeAsk()] : [] }),
    });
    const h = harness(client);
    expect(await h.run(["status"])).toBe(0);
    expect(client.calls[0]?.args[0]).toEqual({
      project: "test",
      lane: "lane",
      state: "open",
      limit: 200,
    });
    expect(h.out()).toStartWith("lane test/lane has 1 unanswered ask:");
    const askOnly = fakeClient({
      listAsks: forbidden("watch"),
      inbox: () => ({ letters: [makeLetter(), makeLetter({ id: 2 })] }),
    });
    const refused = harness(askOnly);
    expect(await refused.run(["status"])).toBe(2);
    expect(refused.err()).toContain('needs the "watch" scope');
    expect(refused.err()).toContain("2 answers for lane test/lane not read yet");
    expect(refused.err()).toContain("--scope ask --scope watch");
  });
});

describe("wording", () => {
  test("withdraw says it once, and login says what answered in words", async () => {
    const client = fakeClient({
      withdraw: () => makeAsk({ id: 4, state: "withdrawn" }),
      me: () => ({ scopes: ["ask", "watch"], host: "cloudflare", open: false, version: "1.2.3" }),
    });
    const h = harness(client);
    expect(await h.run(["withdraw", "4"])).toBe(0);
    expect(h.out()).toBe("withdrew ask 4 from lane test/lane\n");
    expect(await h.run(["login", "https://showby.example.com", "--token", "t"])).toBe(0);
    expect(h.out()).toContain(
      "checked: Showby answers there, on Cloudflare; this token has the scopes ask, watch",
    );
  });
});

async function serve(args: string[]) {
  const controller = new AbortController();
  controller.abort();
  const h = harness(fakeClient({}), {
    env: { SHOWBY_PERSON_TOKEN: "a-person-token-long-enough-to-use-0123456789" },
  });
  h.ctx.signal = controller.signal;
  expect(await h.run(["serve", "--port", "0", ...args])).toBe(0);
  return h;
}

describe("serve", () => {
  test("--remote without --host says only this machine can reach it, and how to change that", async () => {
    const h = await serve(["--remote"]);
    expect(h.out()).toContain("Showby is running at http://127.0.0.1:");
    expect(h.err()).toContain("only this machine can reach it");
    expect(h.err()).toContain("--host");
    expect(h.err()).toContain("tailscale serve");
    expect((await serve([])).err()).toBe("");
  });
});
