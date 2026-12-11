import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient, ShowbyError } from "@showby/protocol";
import { saveLogin } from "../src/config.ts";
import { fakeClient, harness } from "./helpers.ts";

describe("starting a local Showby", () => {
  test("something that takes the connection and never answers is an error, not a hang", async () => {
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    try {
      const url = `http://127.0.0.1:${listener.port}`;
      const h = harness(fakeClient({}), { env: { SHOWBY_URL: url } });
      h.ctx.makeClient = (options) => createClient(options);
      h.ctx.checkTimeoutMs = 200;
      const started: string[][] = [];
      h.ctx.background = (args) => void started.push(args);
      const at = Date.now();
      expect(await h.run(["answers"])).toBe(1);
      expect(Date.now() - at).toBeLessThan(3000);
      expect(h.err()).toContain(`Showby at ${url} did not answer within 0.2 seconds.`);
      expect(h.err()).toContain("accepted the connection but did not answer");
      expect(started).toEqual([]);
    } finally {
      listener.stop(true);
    }
  });

  test("a start that exits at once is reported at once, with only what it wrote to the log", async () => {
    const client = fakeClient({
      me: () => {
        throw new ShowbyError("unreachable", "nothing there");
      },
    });
    const h = harness(client, { env: { SHOWBY_URL: "http://127.0.0.1:47871" } });
    const log = join(h.ctx.env.SHOWBY_HOME!, "serve.log");
    mkdirSync(h.ctx.env.SHOWBY_HOME!, { recursive: true });
    writeFileSync(log, "an old line from an earlier start\n");
    h.ctx.background = async (_args, file) => {
      appendFileSync(file, "Another Showby is already serving /data.\n");
    };
    const at = Date.now();
    expect(await h.run(["answers"])).toBe(1);
    expect(Date.now() - at).toBeLessThan(3000);
    expect(h.err()).toContain("Showby stopped right after it was started.");
    expect(h.err()).toContain("  Another Showby is already serving /data.");
    expect(h.err()).not.toContain("an old line");
  });
});

function refuse(): never {
  throw new ShowbyError("unauthorized", "This Showby needs a token.", {
    hint: "Send it as `Authorization: Bearer <token>`, or sign in on the page.",
  });
}

describe("a refused token", () => {
  test("says the token was not accepted, where it came from, and how to replace it", async () => {
    const env = { SHOWBY_URL: "https://showby.example", SHOWBY_TOKEN: "sby_wrong" };
    const h = harness(fakeClient({ inbox: refuse }), { env });
    expect(await h.run(["answers"])).toBe(2);
    expect(h.err()).toContain(
      "Showby at https://showby.example did not accept the token from SHOWBY_TOKEN",
    );
    expect(h.err()).toContain("showby login https://showby.example --token <token>");
    expect(h.err()).toContain("showby token new <name> --scope ask");
    expect(h.err()).not.toContain("Authorization: Bearer");

    const saved = harness(fakeClient({ inbox: refuse }));
    saveLogin(saved.ctx.env.SHOWBY_HOME!, { url: "https://showby.example", token: "sby_old" });
    expect(await saved.run(["answers"])).toBe(2);
    expect(saved.err()).toContain("did not accept the token from the saved login");
  });

  test("with no token, the server's own words stay", async () => {
    const h = harness(fakeClient({ inbox: refuse }), {
      env: { SHOWBY_URL: "https://showby.example" },
    });
    expect(await h.run(["answers"])).toBe(2);
    expect(h.err()).toContain("This Showby needs a token.");
  });
});
