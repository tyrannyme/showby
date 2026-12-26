import { describe, expect, test } from "bun:test";
import { SESSION_COOKIE } from "@showby/protocol";
import { MAX_JSON_BYTES } from "../src/app.ts";
import { FRAME_STYLE } from "../src/files.ts";
import type { AppDeps } from "../src/contract.ts";
import { AGENT_TOKEN, ORIGIN, PERSON_TOKEN, setup, sha256Hex } from "./fake.ts";

type App = ReturnType<typeof setup>["app"];

const XHTML = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><body><script>fetch("/api/createToken")</script></body></html>`;

/** What a browser sends for each way of loading an address. */
const DESTINATIONS = {
  document: { "Sec-Fetch-Dest": "document", Accept: "text/html,application/xhtml+xml,*/*" },
  "document without fetch metadata": { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
  iframe: { "Sec-Fetch-Dest": "iframe", Accept: "text/html,*/*" },
  image: { "Sec-Fetch-Dest": "image", Accept: "image/*" },
  video: { "Sec-Fetch-Dest": "video" },
  fetch: { "Sec-Fetch-Dest": "empty", Accept: "*/*" },
} satisfies Record<string, Record<string, string>>;

async function withTake(mime: string, overrides: Partial<AppDeps> = {}) {
  const ctx = setup(overrides);
  const bytes = new TextEncoder().encode(XHTML);
  const sha = await sha256Hex(bytes);
  await ctx.app.fetch(new Request(`${ORIGIN}/api/blobs/${sha}`, { method: "PUT", body: bytes }));
  ctx.state.files.set("1/0", { blob: sha, mime, name: "take.xhtml" });
  return ctx;
}

function get(app: App, path: string, headers: Record<string, string> = {}) {
  return app.fetch(new Request(ORIGIN + path, { headers }));
}

// Said in full, not from PAGE_SANDBOX, so a right added there is noticed here.
const PAGE_POLICY = "sandbox allow-scripts allow-pointer-lock allow-forms";

describe("a take never runs as the Showby origin", () => {
  // [stored type, served type, may it run script inside its sandbox?]
  const cases: [string, string, boolean][] = [
    ["text/xsl", "application/octet-stream", false],
    ["text/plain,text/xsl", "application/octet-stream", false],
    ["Text/XSL; charset=utf-8", "application/octet-stream", false],
    ["application/xhtml+xml", "application/octet-stream", false],
    ["application/xml", "application/octet-stream", false],
    ["image/svg", "application/octet-stream", false],
    ["", "application/octet-stream", false],
    ["text/html", "text/html", true],
    [" TEXT/HTML ; charset=UTF-8", "text/html", true],
    ["image/svg+xml", "image/svg+xml", false],
    ["image/PNG; q=1", "image/png", false],
    ["video/mp4", "video/mp4", false],
    ["audio/mpeg", "audio/mpeg", false],
    ["text/plain; charset=UTF-8; x=1", "text/plain; charset=utf-8", false],
    ["application/pdf", "application/octet-stream", false],
    ["application/javascript", "application/octet-stream", false],
  ];

  for (const [stored, served, scripts] of cases) {
    test(`a take stored as ${JSON.stringify(stored)} is served as ${served}`, async () => {
      const { app } = await withTake(stored);
      for (const [dest, headers] of Object.entries(DESTINATIONS)) {
        const response = await get(app, "/api/files/1/0", headers);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(served);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("content-security-policy")).toBe(
          scripts ? PAGE_POLICY : "sandbox",
        );
        const disposition = response.headers.get("content-disposition")!;
        if (dest.startsWith("document")) expect(disposition).toStartWith("attachment;");
        else expect(disposition).toStartWith("inline;");
      }
    });
  }

  test("HEAD and a refused range carry the same protection", async () => {
    const { app } = await withTake("text/xsl");
    const head = await app.fetch(
      new Request(`${ORIGIN}/api/files/1/0`, { method: "HEAD", headers: DESTINATIONS.document }),
    );
    expect(head.headers.get("content-type")).toBe("application/octet-stream");
    expect(head.headers.get("content-disposition")).toStartWith("attachment;");
    const beyond = await get(app, "/api/files/1/0", { Range: "bytes=99999-" });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-security-policy")).toBe("sandbox");
  });
});

describe("plugin files", () => {
  async function withPluginFile(path: string, mime: string) {
    const ctx = setup();
    const bytes = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const sha = await sha256Hex(bytes);
    await ctx.app.fetch(new Request(`${ORIGIN}/api/blobs/${sha}`, { method: "PUT", body: bytes }));
    ctx.state.plugins.set(`p/${path}`, { blob: sha, mime, name: "" });
    return ctx;
  }

  test("plugin files keep their types for modules, styles and fetches, are never a page, and a malformed type is served as bytes", async () => {
    {
      // keep their types for modules, styles and fetches, but are never a page
      for (const [path, mime] of [
        ["index.js", "text/javascript"],
        ["view.css", "text/css"],
        ["icon.svg", "image/svg+xml"],
        ["help.html", "text/html"],
      ] as const) {
        const { app } = await withPluginFile(path, mime);
        for (const dest of ["script", "style", "image", "empty"]) {
          const response = await get(app, `/plugins/p/${path}`, { "Sec-Fetch-Dest": dest });
          expect(response.headers.get("content-type")).toBe(mime);
          expect(response.headers.get("content-security-policy")).toBe("sandbox");
          expect(response.headers.get("content-disposition")).toBeNull();
        }
        const page = await get(app, `/plugins/p/${path}`, DESTINATIONS.document);
        expect(page.headers.get("content-security-policy")).toBe("sandbox");
        expect(page.headers.get("content-disposition")).toStartWith("attachment;");
      }
    }
    {
      // a malformed type is served as bytes
      const { app } = await withPluginFile("x.xsl", "text/plain,text/xsl");
      const response = await get(app, "/plugins/p/x.xsl");
      expect(response.headers.get("content-type")).toBe("application/octet-stream");
    }
  });
});

/** A body that counts how much of it was read and would never end. */
function endless() {
  let pulled = 0;
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return { body, pulled: () => pulled };
}

describe("request bodies", () => {
  const remote = { open: false, personToken: PERSON_TOKEN };

  test("a JSON body is capped, by its Content-Length before sign-in or while it streams, a body at the cap is read, and routes that need a token refuse before reading", async () => {
    {
      // a JSON body over the cap is refused by its Content-Length before sign-in
      const { app } = setup(remote);
      const stream = endless();
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/session`, {
          method: "POST",
          headers: { "Content-Length": String(800 * 1024 * 1024) },
          body: stream.body,
        }),
      );
      expect(response.status).toBe(400);
      const body = (await response.json()) as { error: { message: string } };
      expect(body.error.message).toContain(String(MAX_JSON_BYTES));
      expect(stream.pulled()).toBeLessThanOrEqual(64 * 1024);
    }
    {
      // a streamed JSON body stops being read at the cap
      const { app } = setup(remote);
      const stream = endless();
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/session`, {
          method: "POST",
          body: stream.body,
        }),
      );
      expect(response.status).toBe(400);
      expect(stream.pulled()).toBeLessThanOrEqual(MAX_JSON_BYTES + 3 * 64 * 1024);
    }
    {
      // a body at the cap is still read
      const { app } = setup(remote);
      const padded = JSON.stringify({ token: PERSON_TOKEN }).padEnd(MAX_JSON_BYTES, " ");
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/session`, { method: "POST", body: padded }),
      );
      expect(response.status).toBe(200);
    }
    {
      // routes that need a token refuse before reading the body
      const { app } = setup(remote);
      for (const path of ["/api/queue", `/api/blobs/${"a".repeat(64)}/join`]) {
        const stream = endless();
        const response = await app.fetch(
          new Request(ORIGIN + path, {
            method: "POST",
            body: stream.body,
          }),
        );
        expect(response.status).toBe(401);
        expect(stream.pulled()).toBeLessThanOrEqual(2 * 64 * 1024);
      }
    }
  });
});

describe("the closed state", () => {
  const closed = { open: false, personToken: undefined, assets: async () => new Response("page") };

  test("a closed Showby gives a browser a page that says how to set the token, and an API request the JSON error", async () => {
    {
      // a browser opening the page gets a page that says how to set the token
      const { app } = setup(closed);
      const navigations: Record<string, string>[] = [
        { "Sec-Fetch-Dest": "document" },
        { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      ];
      for (const headers of navigations) {
        const response = await get(app, "/", headers);
        expect(response.status).toBe(503);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        const html = await response.text();
        expect(html).toContain("SHOWBY_PERSON_TOKEN");
        expect(html).toContain("openssl rand -base64 32");
        expect(html).not.toMatch(/<script|<link|src=/i);
      }
    }
    {
      // API requests still get the JSON error
      const { app } = setup(closed);
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/me`, {
          method: "POST",
          headers: { "Sec-Fetch-Dest": "empty", Accept: "*/*" },
        }),
      );
      expect(response.status).toBe(503);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe("closed");
    }
  });
});

describe("the session cookie", () => {
  async function signIn(app: App, headers: Record<string, string>) {
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ token: AGENT_TOKEN }),
      }),
    );
    return response.headers.get("set-cookie") ?? "";
  }

  test("the cookie is Secure behind a proxy that says https in remote mode, never in open mode", async () => {
    {
      // is Secure behind a proxy that says the request came over https, in remote mode
      const { app } = setup({ open: false, personToken: PERSON_TOKEN });
      expect(await signIn(app, { "X-Forwarded-Proto": "https" })).toContain("; Secure");
      expect(await signIn(app, { "X-Forwarded-Proto": "https, http" })).toContain("; Secure");
      expect(await signIn(app, { "X-Forwarded-Proto": "http" })).not.toContain("Secure");
      expect(await signIn(app, {})).toContain(`${SESSION_COOKIE}=`);
      expect(await signIn(app, {})).not.toContain("Secure");
    }
    {
      // ignores X-Forwarded-Proto in open mode
      const { app } = setup();
      expect(await signIn(app, { "X-Forwarded-Proto": "https" })).not.toContain("Secure");
    }
  });
});

describe("a page take in the page's frame", () => {
  async function withPage(body: string, mime = "text/html") {
    const ctx = setup();
    const bytes = new TextEncoder().encode(body);
    const sha = await sha256Hex(bytes);
    await ctx.app.fetch(new Request(`${ORIGIN}/api/blobs/${sha}`, { method: "PUT", body: bytes }));
    ctx.state.files.set("1/0", { blob: sha, mime, name: "page.html" });
    return ctx;
  }
  const PAGE = "<!doctype html><title>t</title><p>long</p>";
  const style = new TextDecoder().decode(FRAME_STYLE);

  test("a page take in the frame gets thin scrollbars after its bytes, with HEAD giving that length; anything else is served exactly as stored", async () => {
    {
      // gets thin, neutral scrollbars after its own bytes, which its own styles override
      const { app } = await withPage(PAGE);
      const response = await get(app, "/api/files/1/0", DESTINATIONS.iframe);
      const text = await response.text();
      expect(text).toBe(PAGE + style);
      expect(text.startsWith("<!doctype html>")).toBe(true);
      expect(style).toContain(":where(");
      expect(response.headers.get("content-length")).toBe(String(text.length));
      expect(response.headers.get("content-security-policy")).toBe(PAGE_POLICY);
    }
    {
      // a download, a fetch, a range and anything but a page are served exactly as stored
      const { app } = await withPage(PAGE);
      for (const dest of ["document", "fetch", "image"] as const) {
        expect(await (await get(app, "/api/files/1/0", DESTINATIONS[dest])).text()).toBe(PAGE);
      }
      const part = await get(app, "/api/files/1/0", { ...DESTINATIONS.iframe, Range: "bytes=0-4" });
      expect(await part.text()).toBe(PAGE.slice(0, 5));
      const plain = await withPage("hello", "text/plain");
      expect(await (await get(plain.app, "/api/files/1/0", DESTINATIONS.iframe)).text()).toBe(
        "hello",
      );
      const wide = await withPage(PAGE, "text/html; charset=utf-16");
      expect(await (await get(wide.app, "/api/files/1/0", DESTINATIONS.iframe)).text()).toBe(PAGE);
    }
    {
      // HEAD gives the length the frame will get
      const { app } = await withPage(PAGE);
      const head = await app.fetch(
        new Request(`${ORIGIN}/api/files/1/0`, { method: "HEAD", headers: DESTINATIONS.iframe }),
      );
      expect(head.headers.get("content-length")).toBe(String(PAGE.length + FRAME_STYLE.length));
    }
  });
});
