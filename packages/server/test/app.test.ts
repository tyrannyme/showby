import { describe, expect, test } from "bun:test";
import {
  createClient,
  OPERATIONS,
  SERVER_OPERATIONS,
  SESSION_COOKIE,
  ShowbyError,
} from "@showby/protocol";
import { AGENT_TOKEN, appFetch, ORIGIN, PERSON_TOKEN, setup, sha256Hex } from "./fake.ts";

type Setup = ReturnType<typeof setup>;

const remote = { open: false, personToken: PERSON_TOKEN, host: "cloudflare" as const };

// oxlint-disable-next-line typescript/no-explicit-any
const read = (response: Response): Promise<any> => response.json();

function call(app: Setup["app"], path: string, init: RequestInit = {}, base = ORIGIN) {
  return app.fetch(new Request(base + path, init));
}

function post(
  app: Setup["app"],
  name: string,
  input?: unknown,
  headers: Record<string, string> = {},
) {
  return call(app, `/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: input === undefined ? undefined : JSON.stringify(input),
  });
}

async function upload(app: Setup["app"], bytes: Uint8Array, mime = "application/octet-stream") {
  const sha = await sha256Hex(bytes);
  const response = await call(app, `/api/blobs/${sha}`, {
    method: "PUT",
    headers: { "Content-Type": mime },
    body: bytes,
  });
  return { sha, response };
}

describe("operations", () => {
  test("every operation is routed to the core, an empty body as undefined; me answers with the host's facts; an unknown one is not_found", async () => {
    {
      // every operation is routed to the core
      const { app, state } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      for (const name of Object.keys(OPERATIONS)) {
        if (name === "me") continue;
        await (client as unknown as Record<string, (input: unknown) => Promise<unknown>>)[name]!(
          name === "inbox" ? { project: "repo", lane: "main" } : { id: 1, ids: [] },
        ).catch(() => undefined);
      }
      const routed = new Set(state.calls.map((entry) => entry.name));
      // The server answers the passkey registration itself, and open mode
      // refuses pairing and sharing: nothing needs signing in there, and no friend can reach it.
      // The guest operations take only a link's guest cookie.
      const unrouted = new Set([
        "me",
        "ask",
        "startPairing",
        "shareAsk",
        "sharedAsk",
        "giveOpinion",
        "takeBackOpinion",
        ...SERVER_OPERATIONS,
      ]);
      for (const name of Object.keys(OPERATIONS)) {
        if (!unrouted.has(name)) expect(routed.has(name)).toBe(true);
      }
    }
    {
      // an empty body reaches the core as undefined
      const { app, state } = setup();
      const response = await post(app, "queue");
      expect(response.status).toBe(200);
      expect(state.calls.at(-1)).toMatchObject({ name: "queue", input: undefined });
    }
    {
      // me answers with the host's facts
      const { app } = setup();
      const me = await createClient({ baseUrl: ORIGIN, fetch: appFetch(app) }).me();
      expect(me).toEqual({
        scopes: ["ask", "review", "answer", "watch", "admin"],
        host: "local",
        open: true,
        version: "0.0.0-test",
      });
    }
    {
      // an unknown operation is not_found, with a hint that this Showby may be older than its caller
      const { app } = setup();
      const response = await post(app, "nothing");
      expect(response.status).toBe(404);
      const { error } = await read(response);
      expect(error.code).toBe("not_found");
      expect(error.hint).toContain("version 0.0.0-test");
      expect(error.hint).toContain("Update this Showby");
    }
  });
});

describe("errors", () => {
  test("a ShowbyError keeps its code, status and hint; zod errors and bodies that are not JSON are invalid; anything else is a 500 that does not leak", async () => {
    {
      // a ShowbyError keeps its code, status, hint and replacedBy
      const { app } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const error = await client.withdraw({ id: 7 }).catch((caught) => caught);
      expect(error).toBeInstanceOf(ShowbyError);
      expect(error).toMatchObject({
        code: "superseded",
        hint: "Look at 8.",
        replacedBy: 8,
        status: 409,
      });
    }
    {
      // a zod error becomes invalid
      const { app } = setup();
      const response = await post(app, "ask", { lane: "", question: "Ship it?" });
      expect(response.status).toBe(400);
      const body = await read(response);
      expect(body.error.code).toBe("invalid");
      expect(body.error.message).toContain("lane");
    }
    {
      // a body that is not JSON is invalid
      const { app } = setup();
      const response = await call(app, "/api/queue", { method: "POST", body: "{nope" });
      expect(response.status).toBe(400);
    }
    {
      // anything else is a 500 that does not leak
      const { app, state } = setup();
      const sha = "a".repeat(64);
      state.blobs.set(sha, { sha256: sha, size: 1 });
      const original = console.error;
      console.error = () => {};
      const response = await post(app, "ask", {
        lane: "boom",
        question: "Ship it?",
        files: [{ name: "a.png", blob: sha }],
      });
      console.error = original;
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(text).not.toContain("secret");
      expect(JSON.parse(text).error.code).toBe("internal");
    }
  });

  test("the client builds URLs, and turns a network failure or an answer that is not JSON into a ShowbyError", async () => {
    {
      // the client turns a network failure into a ShowbyError
      const client = createClient({
        baseUrl: "http://127.0.0.1:1",
        fetch: (async () => {
          throw new TypeError("connection refused");
        }) as unknown as typeof fetch,
      });
      const error = await client.queue().catch((caught) => caught);
      expect(error).toBeInstanceOf(ShowbyError);
      expect(error.code).toBe("unreachable");
      expect(error.message).toContain("connection refused");
    }
    {
      // the client turns an answer that is not JSON into a ShowbyError
      const client = createClient({
        baseUrl: "",
        fetch: (async () =>
          new Response("<html>proxy</html>", { status: 200 })) as unknown as typeof fetch,
      });
      const error = await client.queue().catch((caught) => caught);
      expect(error).toBeInstanceOf(ShowbyError);
      expect(error.message).toContain("not JSON");
    }
    {
      // the client builds file and plugin URLs
      const client = createClient({ baseUrl: "https://showby.example/" });
      expect(client.fileUrl(3, 1)).toBe("https://showby.example/api/files/3/1");
      expect(client.pluginUrl("model", "dist/view one.js")).toBe(
        "https://showby.example/plugins/model/dist/view%20one.js",
      );
      expect(createClient({ baseUrl: "" }).fileUrl(3, 1)).toBe("/api/files/3/1");
    }
  });
});

describe("open mode", () => {
  test("open mode serves only a loopback Host, as the person", async () => {
    {
      // a loopback Host is the person
      const { app } = setup();
      for (const base of [
        "http://localhost:4747",
        "http://127.0.0.1",
        "http://[::1]:4747",
        "http://localhost",
      ]) {
        expect((await call(app, "/api/queue", { method: "POST" }, base)).status).toBe(200);
      }
    }
    {
      // any other Host is refused, assets included
      const { app } = setup({ assets: async () => new Response("page") });
      for (const base of [
        "http://showby.example",
        "http://localhost.evil.example",
        "http://192.168.1.4:4747",
      ]) {
        const response = await call(app, "/", {}, base);
        expect(response.status).toBe(403);
        expect((await read(response)).error.message).toContain("only serves this machine");
      }
    }
  });

  test("another site cannot post to the server, with the cookie or in open mode, but a program with a bearer token can", async () => {
    {
      // another site cannot post to the open server
      const { app } = setup();
      const response = await post(app, "queue", undefined, { Origin: "https://evil.example" });
      expect(response.status).toBe(403);
      expect((await post(app, "queue", undefined, { Origin: ORIGIN })).status).toBe(200);
    }
    {
      // another site cannot use the cookie to change anything
      const { app, state } = setup(remote);
      const cookie = `${SESSION_COOKIE}=${encodeURIComponent(PERSON_TOKEN)}`;
      const response = await post(
        app,
        "answer",
        { id: 1, verdict: { kind: "none" } },
        {
          Cookie: cookie,
          Origin: "https://evil.example",
        },
      );
      expect(response.status).toBe(403);
      expect(state.calls).toHaveLength(0);
      const sameSite = await post(
        app,
        "answer",
        { id: 1, verdict: { kind: "none" } },
        { Cookie: cookie, Origin: ORIGIN },
      );
      expect(sameSite.status).toBe(200);
      // A program with a bearer token is not a browser page and is not refused.
      const program = await post(app, "queue", undefined, {
        Authorization: `Bearer ${PERSON_TOKEN}`,
        Origin: "https://elsewhere.example",
      });
      expect(program.status).toBe(200);
    }
    {
      // behind a proxy that rewrites Host, the public origin is the page's own; another site still is not
      const { app } = setup({ ...remote, publicOrigin: "https://showby.example" });
      const behindProxy = (origin: string) =>
        call(
          app,
          "/api/session",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: origin },
            body: JSON.stringify({ token: PERSON_TOKEN }),
          },
          "http://127.0.0.1:4747",
        );
      expect((await behindProxy("https://showby.example")).status).toBe(200);
      const elsewhere = await behindProxy("https://evil.example");
      expect(elsewhere.status).toBe(403);
      expect((await read(elsewhere)).error.message).toContain("Another site");
      expect((await behindProxy("http://showby.example")).status).toBe(403);
    }
  });
});

const live = (app: Setup["app"], headers: Record<string, string>, base = ORIGIN) =>
  app.liveActor(new Request(`${base}/api/live`, { headers }));

describe("the live socket", () => {
  const bearer = { Authorization: `Bearer ${PERSON_TOKEN}` };

  test("it opens from the page's own origin, the public origin or no browser at all, never another site's page", async () => {
    {
      const { app } = setup();
      expect(live(app, {})).not.toBeInstanceOf(Response);
      expect(live(app, { Origin: ORIGIN })).not.toBeInstanceOf(Response);
      for (const origin of ["https://evil.example", "http://127.0.0.1:4747.evil.example", "null"]) {
        const refused = live(app, { Origin: origin });
        expect(refused).toBeInstanceOf(Response);
        expect((refused as Response).status).toBe(403);
      }
    }
    {
      // behind a proxy that rewrites Host
      const { app } = setup({ ...remote, publicOrigin: "https://showby.example" });
      const behind = (origin: string) =>
        live(app, { ...bearer, Origin: origin }, "http://127.0.0.1:4747");
      expect(behind("https://showby.example")).not.toBeInstanceOf(Response);
      expect((behind("https://evil.example") as Response).status).toBe(403);
    }
  });

  test("a closed Showby answers closed, open mode refuses another Host, and no sign-in is unauthorized", async () => {
    {
      const { app } = setup({ open: false, personToken: "short" });
      const refused = live(app, bearer) as Response;
      expect(refused.status).toBe(503);
      expect((await read(refused)).error.code).toBe("closed");
    }
    {
      const { app } = setup();
      const refused = live(app, {}, "http://showby.example") as Response;
      expect(refused.status).toBe(403);
      expect((await read(refused)).error.message).toContain("only serves this machine");
    }
    {
      const { app } = setup(remote);
      const refused = live(app, {}) as Response;
      expect(refused.status).toBe(401);
      expect((await read(refused)).error.code).toBe("unauthorized");
      expect(live(app, bearer)).not.toBeInstanceOf(Response);
    }
  });
});

describe("remote mode", () => {
  test("remote mode serves any Host, answers nothing without a token, and gives each token only its own scopes", async () => {
    {
      // nothing is asked, shown or answered without a token
      const { app } = setup(remote);
      for (const name of ["ask", "queue", "answer", "getAsk", "me"]) {
        const response = await post(app, name, {});
        expect(response.status).toBe(401);
        expect((await read(response)).error.code).toBe("unauthorized");
      }
      expect((await call(app, "/api/files/1/0")).status).toBe(401);
      expect((await call(app, "/plugins/x/a.js")).status).toBe(401);
      expect((await call(app, `/api/blobs/${"a".repeat(64)}`, { method: "HEAD" })).status).toBe(
        401,
      );
    }
    {
      // the person's token holds every scope and an agent's token only its own
      const { app } = setup(remote);
      const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch: appFetch(app) });
      expect((await person.me()).scopes).toEqual(["ask", "review", "answer", "watch", "admin"]);
      expect(await person.queue()).toEqual({ routed: "queue" } as never);

      const agent = createClient({ baseUrl: ORIGIN, token: AGENT_TOKEN, fetch: appFetch(app) });
      expect(await agent.me()).toMatchObject({
        scopes: ["ask"],
        project: "repo",
        open: false,
        host: "cloudflare",
      });
      expect((await agent.queue().catch((caught) => caught)).code).toBe("forbidden");
      expect(
        (await call(app, "/api/files/1/0", { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }))
          .status,
      ).toBe(403);

      const stranger = createClient({ baseUrl: ORIGIN, token: "sby_wrong", fetch: appFetch(app) });
      expect((await stranger.me().catch((caught) => caught)).code).toBe("unauthorized");
    }
    {
      // remote mode serves any Host
      const { app } = setup(remote);
      const response = await post(app, "queue", undefined, {
        Authorization: `Bearer ${PERSON_TOKEN}`,
      });
      expect(response.status).toBe(200);
      const elsewhere = await call(
        app,
        "/api/queue",
        { method: "POST", headers: { Authorization: `Bearer ${PERSON_TOKEN}` } },
        "https://showby.example",
      );
      expect(elsewhere.status).toBe(200);
    }
  });

  for (const personToken of [
    undefined,
    "",
    "short-token",
    "change-me-change-me-change-me",
    "replace-with-a-long-secret-value",
  ]) {
    test(`with person token ${JSON.stringify(personToken)} everything is closed`, async () => {
      const { app } = setup({ ...remote, personToken, assets: async () => new Response("page") });
      for (const [path, init] of [
        ["/", {}],
        ["/index.html", {}],
        ["/api/me", { method: "POST" }],
        ["/api/queue", { method: "POST", headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }],
        ["/api/session", { method: "POST", body: JSON.stringify({ token: AGENT_TOKEN }) }],
      ] as const) {
        const response = await call(app, path, init);
        expect(response.status).toBe(503);
        const body = await read(response);
        expect(body.error.code).toBe("closed");
        expect(body.error.hint).toContain("SHOWBY_PERSON_TOKEN");
      }
      expect(
        app.authenticate(
          new Request(`${ORIGIN}/`, { headers: { Authorization: `Bearer ${AGENT_TOKEN}` } }),
        ),
      ).toBeNull();
    });
  }
});

describe("sessions", () => {
  test("signing in sets an HttpOnly cookie, Secure over https, that works on its own; signing out clears it; a bad token does not sign in", async () => {
    {
      // signing in sets an HttpOnly cookie that then works on its own
      const { app } = setup(remote);
      const response = await call(app, "/api/session", {
        method: "POST",
        headers: { Origin: ORIGIN },
        body: JSON.stringify({ token: AGENT_TOKEN }),
      });
      expect(response.status).toBe(200);
      expect((await read(response)).scopes).toEqual(["ask"]);
      const cookie = response.headers.get("set-cookie")!;
      expect(cookie).toContain(`${SESSION_COOKIE}=`);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie).toContain("Path=/");
      expect(cookie).toMatch(/Max-Age=\d{7,}/);
      expect(cookie).not.toContain("Secure");

      const value = cookie.split(";")[0]!;
      const me = await post(app, "me", undefined, { Cookie: value, Origin: ORIGIN });
      expect((await read(me)).scopes).toEqual(["ask"]);
      expect(
        app.authenticate(new Request(`${ORIGIN}/api/live`, { headers: { Cookie: value } })),
      ).toMatchObject({
        scopes: ["ask"],
      });
    }
    {
      // the cookie is Secure over https, and signing out clears it
      const { app } = setup(remote);
      const response = await call(
        app,
        "/api/session",
        { method: "POST", body: JSON.stringify({ token: PERSON_TOKEN }) },
        "https://showby.example",
      );
      expect(response.headers.get("set-cookie")).toContain("Secure");
      const out = await call(app, "/api/session", { method: "DELETE" }, "https://showby.example");
      expect(out.status).toBe(204);
      expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    }
    {
      // a bad token does not sign in
      const { app } = setup(remote);
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      expect((await client.signIn("sby_wrong").catch((caught) => caught)).code).toBe(
        "unauthorized",
      );
    }
  });
});

describe("blobs", () => {
  test("an upload is stored once, sniffed or probed for its type, and registered, from bytes or a stream", async () => {
    {
      // an upload is stored, probed for its declared type, and registered
      const { app, state, stored } = setup();
      const bytes = new TextEncoder().encode("plain words");
      const { sha, response } = await upload(app, bytes, "text/plain; charset=utf-8");
      expect(response.status).toBe(200);
      expect(await read(response)).toMatchObject({ sha256: sha, size: bytes.byteLength });
      expect(stored.has(sha)).toBe(true);
      expect(state.blobs.get(sha)?.size).toBe(bytes.byteLength);
      expect((await call(app, `/api/blobs/${sha}`, { method: "HEAD" })).status).toBe(200);
      expect((await call(app, `/api/blobs/${"b".repeat(64)}`, { method: "HEAD" })).status).toBe(
        404,
      );
    }
    {
      // a PNG is sniffed whatever the declared type
      const { app } = setup();
      const png = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0,
        0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
      ]);
      const { response } = await upload(app, png);
      expect((await read(response)).mime).toBe("image/png");
    }
    {
      // a blob already registered is not stored again
      const { app, state, stored } = setup();
      const bytes = new TextEncoder().encode("twice");
      const { sha } = await upload(app, bytes);
      stored.clear();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      expect(await client.hasBlob(sha)).toBe(true);
      expect(await client.putBlob(sha, bytes)).toEqual(state.blobs.get(sha)!);
      expect(stored.size).toBe(0);
    }
    {
      // the client uploads a stream
      const { app } = setup();
      const bytes = new TextEncoder().encode("streamed");
      const sha = await sha256Hex(bytes);
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      expect(await client.hasBlob(sha)).toBe(false);
      expect((await client.putBlob(sha, new Blob([bytes]).stream())).size).toBe(bytes.byteLength);
    }
  });

  test("an upload with a bad name, or bytes that do not match it, is invalid and leaves nothing stored", async () => {
    {
      // an upload whose bytes do not match its name leaves nothing stored
      const { app, state, stored } = setup();
      const sha = await sha256Hex(new TextEncoder().encode("the real bytes"));
      const response = await call(app, `/api/blobs/${sha}`, { method: "PUT", body: "other bytes" });
      expect(response.status).toBe(400);
      expect((await read(response)).error.code).toBe("invalid");
      expect(stored.size).toBe(0);
      expect(state.blobs.size).toBe(0);
    }
    {
      // a bad name is invalid
      const { app } = setup();
      expect((await call(app, "/api/blobs/NOTAHASH", { method: "PUT", body: "x" })).status).toBe(
        400,
      );
    }
  });
});

async function withFile(name: string, mime: string, text: string) {
  const ctx = setup();
  const { sha } = await upload(ctx.app, new TextEncoder().encode(text));
  ctx.state.files.set("1/0", { blob: sha, mime, name });
  return ctx;
}

describe("files", () => {
  test("a file is served with its type and safe headers, a page file sandboxed, and a missing one is not_found", async () => {
    {
      // a whole file is served with its type and safe headers
      const { app } = await withFile("clip one.mp4", "video/mp4", "0123456789");
      const response = await call(app, "/api/files/1/0");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("0123456789");
      expect(response.headers.get("content-type")).toBe("video/mp4");
      expect(response.headers.get("content-length")).toBe("10");
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-disposition")).toContain(
        'inline; filename="clip one.mp4"',
      );
      expect(response.headers.get("cache-control")).toContain("immutable");
      expect(response.headers.get("cache-control")).toContain("private");
      expect(response.headers.get("content-security-policy")).toBe("sandbox");
    }
    {
      // a page file is sandboxed away from the Showby origin
      const { app } = await withFile("site.html", "text/html", "<script>1</script>");
      const response = await call(app, "/api/files/1/0");
      expect(response.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts allow-pointer-lock allow-forms",
      );
    }
    {
      // a missing file is not_found
      const { app } = setup();
      expect((await call(app, "/api/files/9/0")).status).toBe(404);
      expect((await call(app, "/api/files/x/0")).status).toBe(404);
    }
  });

  test("Range and HEAD requests get the right bytes and headers", async () => {
    {
      // Range requests get 206 and the right bytes
      const { app } = await withFile("a.mp4", "video/mp4", "0123456789");
      const cases: [string, string, string][] = [
        ["bytes=2-5", "2345", "bytes 2-5/10"],
        ["bytes=7-", "789", "bytes 7-9/10"],
        ["bytes=-3", "789", "bytes 7-9/10"],
        ["bytes=8-100", "89", "bytes 8-9/10"],
      ];
      for (const [range, body, contentRange] of cases) {
        const response = await call(app, "/api/files/1/0", { headers: { Range: range } });
        expect(response.status).toBe(206);
        expect(await response.text()).toBe(body);
        expect(response.headers.get("content-range")).toBe(contentRange);
        expect(response.headers.get("content-length")).toBe(String(body.length));
      }
      const beyond = await call(app, "/api/files/1/0", { headers: { Range: "bytes=10-" } });
      expect(beyond.status).toBe(416);
      expect(beyond.headers.get("content-range")).toBe("bytes */10");
      const several = await call(app, "/api/files/1/0", { headers: { Range: "bytes=0-1,4-5" } });
      expect(several.status).toBe(200);
    }
    {
      // HEAD answers headers without the body
      const { app } = await withFile("a.mp4", "video/mp4", "0123456789");
      const response = await call(app, "/api/files/1/0", {
        method: "HEAD",
        headers: { Range: "bytes=0-3" },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get("content-length")).toBe("4");
      expect(await response.text()).toBe("");
    }
  });
});

describe("plugins", () => {
  test("a plugin's file is served with its type, and other paths go to the assets, else 404", async () => {
    {
      // a plugin's file is served with its type to any actor
      const { app, state } = setup();
      const { sha } = await upload(app, new TextEncoder().encode("export default 1"));
      state.plugins.set("model/dist/view one.js", { blob: sha, mime: "text/javascript", name: "" });
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const response = await call(
        app,
        new URL(client.pluginUrl("model", "dist/view one.js")).pathname,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/javascript");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await response.text()).toBe("export default 1");
      expect((await call(app, "/plugins/model/nothing.js")).status).toBe(404);
    }
    {
      // other paths go to the assets, else 404
      const withAssets = setup({
        assets: async (request) =>
          new URL(request.url).pathname === "/" ? new Response("page") : null,
      });
      expect(await (await call(withAssets.app, "/")).text()).toBe("page");
      expect((await call(withAssets.app, "/missing")).status).toBe(404);
      expect((await call(setup().app, "/")).status).toBe(404);
    }
  });
});

describe("assets", () => {});

describe("waiting", () => {
  test("a waiting inbox or events call returns as soon as something arrives for it", async () => {
    {
      // a waiting inbox returns as soon as an answer arrives
      const { app } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const changes: number[] = [];
      app.onChange((news) => changes.push(news.seq));
      const started = Date.now();
      const waiting = client.inbox({ project: "repo", lane: "main", wait: 10 });
      await Bun.sleep(30);
      await client.answer({ id: 1, verdict: { kind: "none" } });
      const { letters } = await waiting;
      expect(letters).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(changes).toEqual([1]);
    }
    {
      // a waiting events call wakes on the next event
      const { app } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const waiting = client.events({ after: 0, wait: 10 });
      await Bun.sleep(20);
      await client.withdraw({ id: 2 });
      expect((await waiting).next).toBe(1);
    }
  });

  test("a wait ends empty when the time runs out or the request is aborted, not on another lane's change", async () => {
    {
      // a waiting inbox returns empty when the time runs out
      const { app } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const started = Date.now();
      const { letters } = await client.inbox({ project: "repo", lane: "main", wait: 0.2 });
      expect(letters).toEqual([]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    }
    {
      // a change for another lane does not end the wait early
      const { app, state } = setup();
      const client = createClient({ baseUrl: ORIGIN, fetch: appFetch(app) });
      const waiting = client.inbox({ project: "repo", lane: "main", wait: 10 });
      await Bun.sleep(20);
      state.lanes.set(2, "other");
      await client.answer({ id: 2, verdict: { kind: "none" } });
      expect(await Promise.race([waiting, Bun.sleep(20).then(() => "pending")])).toBe("pending");
      expect(state.calls.filter((entry) => entry.name === "inbox").length).toBeGreaterThanOrEqual(
        2,
      );
      await client.answer({ id: 1, verdict: { kind: "none" } });
      expect((await waiting).letters.map((letter) => letter.askId)).toEqual([1]);
    }
    {
      // an aborted request stops waiting
      const { app } = setup();
      const controller = new AbortController();
      const started = Date.now();
      const waiting = app.fetch(
        new Request(`${ORIGIN}/api/inbox`, {
          method: "POST",
          body: JSON.stringify({ project: "repo", lane: "main", wait: 10 }),
          signal: controller.signal,
        }),
      );
      await Bun.sleep(20);
      controller.abort();
      await waiting.catch(() => undefined);
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });
});
