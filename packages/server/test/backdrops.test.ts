// The empty queue's backdrop over the real core: which bytes are taken,
// who may set one, and that it is only ever served as an inert picture.
import { describe, expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient, type ShowbyClient } from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { appFetch, memoryBlobs, ORIGIN, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const text = (value: string) => new TextEncoder().encode(value);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
const WEBP = text("RIFF\x10\x00\x00\x00WEBPVP8 ");
const GIF = text("GIF89a\x01\x00\x01\x00\x00\x00\x00;");
const AVIF = text("\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf");
const HOSTILE = text(
  '<html><body><script>fetch("/api/createToken",{method:"POST"})</script></body></html>',
);

const DESTINATIONS = {
  document: { "Sec-Fetch-Dest": "document", Accept: "text/html,application/xhtml+xml,*/*" },
  "document without fetch metadata": { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
  iframe: { "Sec-Fetch-Dest": "iframe", Accept: "text/html,*/*" },
  image: { "Sec-Fetch-Dest": "image", Accept: "image/*" },
  fetch: { "Sec-Fetch-Dest": "empty", Accept: "*/*" },
} satisfies Record<string, Record<string, string>>;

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
  async function token(scopes: ("ask" | "answer" | "watch" | "review")[]) {
    const { secret } = await person.createToken({ name: scopes.join("-"), scopes });
    return { client: createClient({ baseUrl: ORIGIN, token: secret, fetch }), secret };
  }
  function get(
    path: string,
    headers: Record<string, string> = {},
    auth = PERSON_TOKEN,
    method = "GET",
  ) {
    return app.fetch(
      new Request(ORIGIN + path, {
        method,
        headers: { Authorization: `Bearer ${auth}`, ...headers },
      }),
    );
  }
  return { core, person, token, get };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; message: string; hint?: string };
  }
  throw new Error("expected a refusal");
}

describe("the empty queue's backdrop", () => {
  test("PNG, JPEG, WebP, AVIF and GIF of at most 8 MB are taken as what their bytes say; anything else is refused whatever it is called", async () => {
    {
      // PNG, JPEG, WebP, AVIF and GIF are taken as what their bytes say, whatever they are called
      const { person, get } = await rig();
      const cases: [Uint8Array, string, string][] = [
        [PNG, "text/plain", "image/png"],
        [JPEG, "image/png", "image/jpeg"],
        [WEBP, "application/octet-stream", "image/webp"],
        [AVIF, "image/jpeg", "image/avif"],
        [GIF, "image/svg+xml", "image/gif"],
      ];
      for (const [bytes, declared, sniffed] of cases) {
        const page = await person.setBackdrop({ blob: await upload(person, bytes, declared) });
        expect(page.dark!.mime).toBe(sniffed);
        const served = await get(page.dark!.url, DESTINATIONS.image);
        expect(served.headers.get("content-type")).toBe(sniffed);
        expect(served.headers.get("cache-control")).toContain("immutable");
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(bytes));
      }
    }
    {
      // anything else is refused from its bytes, with a lying name or type
      const { person } = await rig();
      const refused: [string, Uint8Array, string][] = [
        [
          "an SVG called backdrop.png",
          text('<svg xmlns="http://www.w3.org/2000/svg"/>'),
          "image/png",
        ],
        [
          "an SVG declared as SVG",
          text('<svg xmlns="http://www.w3.org/2000/svg"/>'),
          "image/svg+xml",
        ],
        ["an HTML page called backdrop.jpg", HOSTILE, "image/jpeg"],
        ["text called backdrop.webp", text("just some words"), "image/webp"],
        ["a PDF", text("%PDF-1.7\n"), "image/png"],
        ["an MP4 clip", text("\0\0\0\x18ftypisom\0\0\0\0isommp41"), "image/avif"],
        ["a Windows icon", new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]), "image/x-icon"],
      ];
      for (const [what, bytes, declared] of refused) {
        const error = await refusal(
          person.setBackdrop({ blob: await upload(person, bytes, declared) }),
        );
        expect(`${what}: ${error.code}`).toBe(`${what}: invalid`);
        expect(error.message).toContain("PNG, JPEG, WebP, AVIF or GIF file of at most 8 MB");
      }
      expect((await person.emptyPage()).dark).toBeUndefined();
    }
    {
      // at most 8 MB
      const { person } = await rig();
      const limit = 8 * 1024 * 1024;
      const fits = new Uint8Array(limit);
      fits.set(PNG);
      expect((await person.setBackdrop({ blob: await upload(person, fits) })).dark!.size).toBe(
        limit,
      );
      const big = new Uint8Array(limit + 1);
      big.set(PNG);
      const tooBig = await refusal(
        person.setBackdrop({ blob: await upload(person, big, "image/png") }),
      );
      expect(tooBig.code).toBe("invalid");
      expect(tooBig.message).toBe(
        "That file is 8.0 MB. A backdrop is a PNG, JPEG, WebP, AVIF or GIF file of at most 8 MB.",
      );
    }
  });

  test("only the person's devices set a backdrop, and the light scheme falls back to the dark picture, an old address checked again", async () => {
    {
      // an ask-only token may not set or clear it; the person's devices may, and upload for it
      const { person, token } = await rig();
      const agent = (await token(["ask"])).client;
      const sha = await upload(agent, PNG);
      expect((await refusal(agent.setBackdrop({ blob: sha }))).code).toBe("forbidden");
      expect((await refusal(agent.clearBackdrop({}))).code).toBe("forbidden");
      expect((await refusal(agent.setEmptyWords({ headline: "Hi" }))).code).toBe("forbidden");
      // A paired phone holds answer, review and watch, never ask or admin.
      const phone = (await token(["answer", "review", "watch"])).client;
      const own = await upload(phone, JPEG, "image/jpeg");
      expect((await phone.setBackdrop({ scheme: "light", blob: own })).light!.mime).toBe(
        "image/jpeg",
      );
      expect((await person.emptyPage()).light).toBeDefined();
    }
    {
      // the light scheme falls back to the dark picture, and an old address is checked again
      const { person, get } = await rig();
      const first = await person.setBackdrop({ blob: await upload(person, PNG) });
      expect(first.light).toBeUndefined();
      const second = await person.setBackdrop({ scheme: "dark", blob: await upload(person, GIF) });
      const old = await get(first.dark!.url, DESTINATIONS.image);
      expect(old.headers.get("content-type")).toBe("image/gif");
      expect(old.headers.get("cache-control")).toBe("private, no-cache");
      expect((await get("/api/backdrop/light", DESTINATIONS.image)).status).toBe(404);
      await person.clearBackdrop({ scheme: "both" });
      expect((await get(second.dark!.url, DESTINATIONS.image)).status).toBe(404);
      expect((await get("/api/backdrop/other", DESTINATIONS.image)).status).toBe(404);
    }
  });
});

describe("a backdrop never runs as the Showby origin", () => {
  test("a picture is served inert, and as a download when opened as a page", async () => {
    const { person, get, token } = await rig();
    // A real PNG header with a page after it: still only ever an image.
    const sneaky = new Uint8Array([...PNG, ...HOSTILE]);
    const { dark } = await person.setBackdrop({ blob: await upload(person, sneaky, "text/html") });
    for (const [dest, headers] of Object.entries(DESTINATIONS)) {
      for (const method of ["GET", "HEAD"]) {
        const response = await get(dark!.url, headers, PERSON_TOKEN, method);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("content-security-policy")).toBe("sandbox");
        const disposition = response.headers.get("content-disposition")!;
        if (dest.startsWith("document")) expect(disposition).toStartWith("attachment;");
        else expect(disposition).toStartWith("inline;");
      }
    }
    // Only someone who may see the page reads it.
    const agent = await token(["ask"]);
    expect((await get(dark!.url, DESTINATIONS.image, agent.secret)).status).toBe(403);
    expect((await get(dark!.url, DESTINATIONS.image, "sby_wrong")).status).toBe(401);
  });
});
