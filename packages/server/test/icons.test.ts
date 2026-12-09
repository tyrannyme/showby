// Project icons over the real core: who may set one, who wins, which bytes
// are taken, and that an icon is only ever served as an inert picture.
import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient, type ShowbyClient } from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { appFetch, memoryBlobs, ORIGIN, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
]);
const text = (value: string) => new TextEncoder().encode(value);
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect/></svg>');
const HOSTILE_SVG = text(
  `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" onload="fetch('/api/createToken')"><script>fetch("/api/listTokens")</script><circle r="5"/></svg>`,
);

/** What a browser sends for each way of loading an address. */
const DESTINATIONS = {
  document: { "Sec-Fetch-Dest": "document", Accept: "text/html,application/xhtml+xml,*/*" },
  "document without fetch metadata": { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
  iframe: { "Sec-Fetch-Dest": "iframe", Accept: "text/html,*/*" },
  image: { "Sec-Fetch-Dest": "image", Accept: "image/*" },
  fetch: { "Sec-Fetch-Dest": "empty", Accept: "*/*" },
} satisfies Record<string, Record<string, string>>;

/** Upload bytes, declared as `type` (or as nothing), and return their name. */
async function upload(client: ShowbyClient, bytes: Uint8Array, type?: string) {
  const sha = await sha256Hex(bytes);
  await client.putBlob(sha, type ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type }) : bytes);
  return sha;
}

async function rig() {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const { blobs } = memoryBlobs();
  const app = createApp({
    core,
    blobs,
    host: "local",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
  });
  const fetch = appFetch(app);
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch });
  async function agent(limit?: string) {
    const { secret } = await person.createToken({
      name: `agent-${limit ?? "any"}`,
      scopes: ["ask"],
      ...(limit ? { project: limit } : {}),
    });
    return { client: createClient({ baseUrl: ORIGIN, token: secret, fetch }), secret };
  }
  async function project(name: string) {
    const sha = await upload(person, PNG);
    await person.ask({
      project: name,
      lane: "main",
      question: "?",
      thing: "t",
      files: [{ name: "a.png", blob: sha }],
    });
  }
  function get(
    path: string,
    headers: Record<string, string> = {},
    token = PERSON_TOKEN,
    method = "GET",
  ) {
    return app.fetch(
      new Request(ORIGIN + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...headers },
      }),
    );
  }
  return { core, person, agent, project, get };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; message: string; hint?: string };
  }
  throw new Error("expected a refusal");
}

describe("project icons", () => {
  test("an agent sets an icon, another replaces it, the person's beats an agent's until removed, and the record keeps each", async () => {
    {
      // an agent sets an icon, another agent replaces it, the person removes it, and the record keeps each
      const { person, agent, project, get, core } = await rig();
      await project("game");
      const a = (await agent("game")).client;
      const b = (await agent()).client;

      const first = await upload(a, PNG);
      const set = await a.setProjectIcon({ project: "game", blob: first });
      expect(set.project).toBe("game");
      expect(set.icon?.setBy).toBe("agent");
      expect(set.icon?.url).toMatch(/^\/api\/projects\/game\/icon\?v=\d+$/);
      let listed = (await person.listProjects()).projects[0]!;
      expect(listed.icon).toEqual(set.icon!);

      const second = await upload(b, SVG);
      const replaced = await b.setProjectIcon({ project: "game", blob: second });
      expect(replaced.icon?.url).not.toBe(set.icon?.url);
      const served = await get(replaced.icon!.url, DESTINATIONS.image);
      expect(served.headers.get("content-type")).toBe("image/svg+xml");
      expect(served.headers.get("cache-control")).toContain("immutable");
      // The old address still answers, with the current icon, and is not kept for good.
      const old = await get(set.icon!.url, DESTINATIONS.image);
      expect(old.headers.get("content-type")).toBe("image/svg+xml");
      expect(old.headers.get("cache-control")).toBe("private, no-cache");

      const cleared = await person.clearProjectIcon({ project: "game" });
      expect(cleared).toEqual({ project: "game" });
      listed = (await person.listProjects()).projects[0]!;
      expect(listed.icon).toBeUndefined();
      expect(listed.iconRemovedAt).toBeString();
      expect((await get(set.icon!.url)).status).toBe(404);

      const events = (await person.events()).events.filter((e) => e.type === "project.icon");
      expect(events.map((e) => (e.data as { by: string }).by)).toEqual([
        "agent",
        "agent",
        "person",
      ]);
      expect(events.map((e) => (e.data as { was: string | null }).was)).toEqual([
        null,
        first,
        second,
      ]);
      // Nothing is deleted: both icons' bytes are still in the record.
      expect(core.getBlob(first)).not.toBeNull();
      expect(core.getBlob(second)).not.toBeNull();

      // After the person removed it, agents may set one again.
      expect((await a.setProjectIcon({ project: "game", blob: first })).icon?.setBy).toBe("agent");
    }
    {
      // the person's icon beats an agent's, until the person removes it
      const { person, agent, project } = await rig();
      await project("game");
      const a = (await agent("game")).client;
      const mine = await upload(person, SVG);
      expect((await person.setProjectIcon({ project: "game", blob: mine })).icon?.setBy).toBe(
        "person",
      );
      const theirs = await upload(a, PNG);
      const refused = await refusal(a.setProjectIcon({ project: "game", blob: theirs }));
      expect(refused.code).toBe("conflict");
      expect(refused.message).toContain("The person chose the icon");
      // As the command line does on the person's own machine: the person's
      // credentials, set as an agent's choice. That may not replace it either.
      const asAgent = await refusal(
        person.setProjectIcon({ project: "game", blob: theirs, by: "agent" }),
      );
      expect(asAgent.code).toBe("conflict");
      // An agent may not claim to be the person.
      expect(
        (await refusal(a.setProjectIcon({ project: "game", blob: theirs, by: "person" }))).code,
      ).toBe("forbidden");
      // The person replaces their own, and after removing it an agent may set one.
      expect((await person.setProjectIcon({ project: "game", blob: theirs })).icon?.setBy).toBe(
        "person",
      );
      await person.clearProjectIcon({ project: "game" });
      expect((await a.setProjectIcon({ project: "game", blob: mine })).icon?.setBy).toBe("agent");
      // An agent's icon the person may replace.
      expect((await person.setProjectIcon({ project: "game", blob: theirs })).icon?.setBy).toBe(
        "person",
      );
    }
  });

  test("a project-limited token sets only its project's icon, a project must exist first, and an ask says whether its project has one", async () => {
    {
      // a token limited to a project sets only that project's icon and learns nothing of others
      const { person, agent, project, get } = await rig();
      await project("game");
      await project("secret");
      const { client: a, secret: token } = await agent("game");
      const sha = await upload(a, PNG);
      const outside = await refusal(a.setProjectIcon({ project: "secret", blob: sha }));
      const missing = await refusal(a.setProjectIcon({ project: "nowhere", blob: sha }));
      expect(outside.code).toBe("not_found");
      expect(outside.message).toBe(missing.message.replace("nowhere", "secret"));
      expect(outside.hint).toBe(missing.hint);
      expect((await refusal(a.clearProjectIcon({ project: "game" }))).code).toBe("forbidden");

      await a.setProjectIcon({ project: "game", blob: sha });
      const theirs = await person.setProjectIcon({ project: "secret", blob: sha });
      // Its own project's icon it may fetch; another's is as if there were none.
      const own = (await person.listProjects()).projects.find((p) => p.name === "game")!;
      expect((await get(own.icon!.url, DESTINATIONS.image, token)).status).toBe(200);
      const other = await get(theirs.icon!.url, DESTINATIONS.image, token);
      expect(other.status).toBe(404);
      expect(await other.text()).not.toContain("secret");
      // Without a token, nothing.
      const stranger = await get(own.icon!.url, DESTINATIONS.image, "sby_wrong");
      expect(stranger.status).toBe(401);
    }
    {
      // a project that does not exist yet is refused with a hint to ask first
      const { person, project } = await rig();
      const sha = await upload(person, PNG);
      const refused = await refusal(person.setProjectIcon({ project: "new", blob: sha }));
      expect(refused.code).toBe("not_found");
      expect(refused.hint).toContain("showby try");
      await project("new");
      const never = await refusal(person.setProjectIcon({ project: "new", blob: "a".repeat(64) }));
      expect(never.code).toBe("missing_blob");
    }
    {
      // an ask says whether its project has an icon, so the command line can suggest one
      const { person, agent, project } = await rig();
      await project("game");
      const a = (await agent("game")).client;
      const sha = await upload(a, PNG);
      const ask = () =>
        a.ask({
          project: "game",
          lane: "main",
          question: "?",
          thing: "t",
          files: [{ name: "a.png", blob: sha }],
        });
      expect((await ask()).projectIcon).toBe("none");
      await a.setProjectIcon({ project: "game", blob: sha });
      expect((await ask()).projectIcon).toBe("agent");
      await person.setProjectIcon({ project: "game", blob: sha });
      expect((await ask()).projectIcon).toBe("person");
      await person.clearProjectIcon({ project: "game" });
      expect((await ask()).projectIcon).toBe("removed");
    }
  });

  test("only PNG, JPEG, WebP and SVG of at most 256 KB, sniffed from the bytes whatever they claim", async () => {
    const { person, project, get } = await rig();
    await project("game");
    const refused: [string, Uint8Array, string][] = [
      ["a GIF", text("GIF89a\x01\x00\x01\x00\x00\x00\x00;"), "image/gif"],
      [
        "an HTML page called icon.svg",
        text("<!doctype html><html><body>hi</body></html>"),
        "image/svg+xml",
      ],
      ["text called icon.png", text("just some words, not a picture"), "image/png"],
      ["an SVG inside an HTML page", text("<html><svg></svg></html>"), "image/svg+xml"],
      [
        "an SVG with an entity subset",
        text('<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>'),
        "image/svg+xml",
      ],
      ["a PDF", text("%PDF-1.7\n"), "image/png"],
      ["a Windows icon", new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]), "image/x-icon"],
    ];
    for (const [what, bytes, declared] of refused) {
      const sha = await upload(person, bytes, declared);
      const error = await refusal(person.setProjectIcon({ project: "game", blob: sha }));
      expect(`${what}: ${error.code}`).toBe(`${what}: invalid`);
      expect(error.message).toContain("PNG, JPEG, WebP or SVG file of at most 256 KB");
    }

    // A real picture declared as something else is taken, as what it is.
    const accepted: [Uint8Array, string, string][] = [
      [PNG, "text/plain", "image/png"],
      [
        new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]),
        "image/png",
        "image/jpeg",
      ],
      [text("RIFF\x10\x00\x00\x00WEBPVP8 "), "application/octet-stream", "image/webp"],
      [
        text('﻿<?xml version="1.0"?><!-- logo --><svg xmlns="http://www.w3.org/2000/svg"/>'),
        "text/html",
        "image/svg+xml",
      ],
    ];
    for (const [bytes, declared, sniffed] of accepted) {
      const sha = await upload(person, bytes, declared);
      const set = await person.setProjectIcon({ project: "game", blob: sha });
      const served = await get(set.icon!.url, DESTINATIONS.image);
      expect(served.headers.get("content-type")).toBe(sniffed);
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(bytes));
    }

    const limit = 256 * 1024;
    const fits = new Uint8Array(limit);
    fits.set(PNG);
    await person.setProjectIcon({ project: "game", blob: await upload(person, fits) });
    const big = new Uint8Array(limit + 1);
    big.set(PNG);
    const tooBig = await refusal(
      person.setProjectIcon({ project: "game", blob: await upload(person, big, "image/png") }),
    );
    expect(tooBig.code).toBe("invalid");
    expect(tooBig.message).toBe(
      "That file is 257 KB. An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB.",
    );
  });
});

describe("an SVG icon never runs as the Showby origin", () => {
  test("an SVG icon with a script and an onload handler is served inert, and as a download when opened as a page", async () => {
    const { person, project, get } = await rig();
    await project("game");
    const sha = await upload(person, HOSTILE_SVG, "text/html");
    const { icon } = await person.setProjectIcon({ project: "game", blob: sha });
    for (const [dest, headers] of Object.entries(DESTINATIONS)) {
      for (const method of ["GET", "HEAD"]) {
        const response = await get(icon!.url, headers, PERSON_TOKEN, method);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/svg+xml");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("content-security-policy")).toBe("sandbox");
        const disposition = response.headers.get("content-disposition")!;
        if (dest.startsWith("document")) expect(disposition).toStartWith("attachment;");
        else expect(disposition).toStartWith("inline;");
      }
    }
  });
});
