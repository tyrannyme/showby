import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, ShowbyError, type Settings } from "@showby/protocol";
import { fakeClient, harness, makeAsk, makeLetter, tempDir } from "./helpers.ts";

/** A client holding settings in memory, merged the way the core merges them. */
function settingsClient(start: Partial<Settings> = {}) {
  let settings: Settings = { ...DEFAULT_SETTINGS, ...start };
  const client = fakeClient({
    getSettings: () => settings,
    putSettings: (change: Partial<Settings>) => {
      settings = { ...settings, ...change, price: { ...settings.price, ...change.price } };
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
  test("S1: hold adds a lane pattern to heldLanes, once", async () => {
    const s = settingsClient();
    const h = harness(s.client);
    expect(await h.run(["hold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["intern/*"]);
    expect(h.out()).toContain('holding lanes matching "intern/*"');
    const again = harness(s.client);
    expect(await again.run(["hold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["intern/*"]);
    expect(again.out()).toContain("already held");
  });

  test("S1: unhold removes a pattern, and names the held ones when it is not there", async () => {
    const s = settingsClient({ heldLanes: ["intern/*", "bot/*"] });
    const h = harness(s.client);
    expect(await h.run(["unhold", "intern/*"])).toBe(0);
    expect(s.settings().heldLanes).toEqual(["bot/*"]);
    const miss = harness(s.client);
    expect(await miss.run(["unhold", "x/*"])).toBe(1);
    expect(miss.err()).toContain('Held now: "bot/*"');
  });

  test("hold without a pattern says how to give one", async () => {
    const h = harness(settingsClient().client);
    expect(await h.run(["hold"])).toBe(1);
    expect(h.err()).toContain('showby hold "intern/*"');
  });

  test("hold with a token lacking admin is refused with the scope named", async () => {
    const client = fakeClient({ getSettings: forbidden("watch") });
    const h = harness(client);
    expect(await h.run(["hold", "intern/*"])).toBe(2);
    expect(h.err()).toContain('"admin" scope');
  });

  test("held lists the held lane patterns, then the asks", async () => {
    const h = harness(settingsClient({ heldLanes: ["intern/*"] }).client);
    expect(await h.run(["held"])).toBe(0);
    expect(h.out()).toMatch(/^held lanes: intern\/\*\n\s+9 {2}held {2}intern\/a/);
  });

  test("held still lists the asks for a review-only token", async () => {
    const client = fakeClient({ held: () => ({ asks: [] }), getSettings: forbidden("watch") });
    const h = harness(client);
    expect(await h.run(["held"])).toBe(0);
    expect(h.out()).toBe("nothing is waiting for a second look\n");
  });
});

describe("settings", () => {
  test("prints every setting, prices as price.<name>", async () => {
    const h = harness(settingsClient({ heldLanes: ["intern/*"] }).client);
    expect(await h.run(["settings"])).toBe(0);
    expect(h.out()).toMatch(/^windowSeconds\s+600$/m);
    expect(h.out()).toMatch(/^price\.clipExtra\s+5$/m);
    expect(h.out()).toMatch(/^heldLanes\s+intern\/\*$/m);
  });

  test("Q1: set changes a pace number and says what it was", async () => {
    const s = settingsClient();
    const h = harness(s.client);
    expect(await h.run(["settings", "set", "windowSeconds", "900"])).toBe(0);
    expect(s.settings().windowSeconds).toBe(900);
    expect(h.out()).toBe("windowSeconds is now 900 (it was 600)\n");
  });

  test("set price.<name> keeps the other prices", async () => {
    const s = settingsClient();
    const h = harness(s.client);
    expect(await h.run(["settings", "set", "price.clipExtra", "2"])).toBe(0);
    expect(s.settings().price).toEqual({ ...DEFAULT_SETTINGS.price, clipExtra: 2 });
  });

  test("set refuses unknown keys and values out of range, before calling the server", async () => {
    const s = settingsClient();
    for (const args of [
      ["bogus", "1"],
      ["laneFront", "0"],
      ["laneWaiting", "1.5"],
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
  test("X6: installs the plugin off and gives the command that turns it on", async () => {
    const client = pluginClient();
    const h = harness(client, { cwd: pluginDir() });
    expect(await h.run(["plugin", "add", "p"])).toBe(0);
    expect(h.out()).toContain("(1 file)");
    expect(h.out()).toContain("showby plugin enable demo");
    expect(client.calls.some((c) => c.method === "setPluginEnabled")).toBe(false);
  });

  test("--enable installs and turns it on", async () => {
    const client = pluginClient();
    const h = harness(client, { cwd: pluginDir() });
    expect(await h.run(["plugin", "add", "p", "--enable"])).toBe(0);
    expect(client.calls.find((c) => c.method === "setPluginEnabled")?.args[0]).toEqual({
      id: "demo",
      enabled: true,
    });
    expect(h.out()).toContain("it is on");
  });
});

describe("status", () => {
  test("lists the lane's unanswered asks", async () => {
    const client = fakeClient({ listAsks: () => ({ asks: [makeAsk()] }) });
    const h = harness(client);
    expect(await h.run(["status"])).toBe(0);
    expect(h.out()).toContain("lane test/lane has 1 unanswered ask:");
  });

  test("an ask-only token is told it needs watch, and how many answers wait", async () => {
    const client = fakeClient({
      listAsks: forbidden("watch"),
      inbox: () => ({ letters: [makeLetter(), makeLetter({ id: 2 })] }),
    });
    const h = harness(client);
    expect(await h.run(["status"])).toBe(2);
    expect(h.err()).toContain('needs the "watch" scope');
    expect(h.err()).toContain("2 answers for lane test/lane not read yet");
    expect(h.err()).toContain("--scope ask --scope watch");
  });
});

describe("wording", () => {
  test("withdraw says it once", async () => {
    const client = fakeClient({ withdraw: () => makeAsk({ id: 4, state: "withdrawn" }) });
    const h = harness(client);
    expect(await h.run(["withdraw", "4"])).toBe(0);
    expect(h.out()).toBe("withdrew ask 4 from lane test/lane\n");
  });

  test("login says what answered in words", async () => {
    const client = fakeClient({
      me: () => ({ scopes: ["ask", "watch"], host: "cloudflare", open: false, version: "1.2.3" }),
    });
    const h = harness(client);
    expect(await h.run(["login", "https://showby.example.com", "--token", "t"])).toBe(0);
    expect(h.out()).toContain(
      "checked: Showby answers there, on Cloudflare; this token has the scopes ask, watch",
    );
  });

  test("a wait that times out counts seconds in the singular", async () => {
    const client = fakeClient({ inbox: () => ({ letters: [] }) });
    const h = harness(client);
    expect(await h.run(["wait", "--timeout", "1"])).toBe(3);
    expect(h.err()).toContain("within 1 second.");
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
  });

  test("without --remote it says nothing more", async () => {
    const h = await serve([]);
    expect(h.err()).toBe("");
  });
});
