import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssets, dirSource, mapSource } from "../../src/host/assets.ts";

const dir = mkdtempSync(join(tmpdir(), "showby-assets-"));
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "index.html"), "<!doctype html><title>page</title>");
writeFileSync(join(dir, "assets", "index-B3xk9_aZ.js"), "console.log(1)");
writeFileSync(join(dir, "favicon.svg"), "<svg/>");
writeFileSync(join(dir, "shared.html"), "<!doctype html><title>shared</title>");
writeFileSync(join(tmpdir(), "showby-assets-outside.txt"), "secret");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const get = (serve: ReturnType<typeof createAssets>, path: string, method = "GET") =>
  serve(new Request(`http://127.0.0.1:4747${path}`, { method }));

describe("page assets", () => {
  for (const [name, source] of [
    ["a directory", dirSource(dir)],
    [
      "embedded files",
      mapSource({
        "/index.html": join(dir, "index.html"),
        "/assets/index-B3xk9_aZ.js": join(dir, "assets", "index-B3xk9_aZ.js"),
        "/favicon.svg": join(dir, "favicon.svg"),
        "/shared.html": join(dir, "shared.html"),
      }),
    ],
  ] as const) {
    test(`serves files from ${name} with the right caching, and index.html for page routes`, async () => {
      const serve = createAssets(source);
      const index = await get(serve, "/");
      expect(await index!.text()).toContain("<title>page</title>");
      expect(index!.headers.get("cache-control")).toBe("no-cache");
      expect(index!.headers.get("content-type")).toContain("text/html");

      const js = await get(serve, "/assets/index-B3xk9_aZ.js");
      expect(await js!.text()).toBe("console.log(1)");
      expect(js!.headers.get("cache-control")).toContain("immutable");

      const icon = await get(serve, "/favicon.svg");
      expect(icon!.headers.get("cache-control")).not.toContain("immutable");

      // Page routes fall back to index.html.
      for (const path of ["/held", "/asks/12", "/settings/themes"]) {
        const response = await get(serve, path);
        expect(await response!.text()).toContain("<title>page</title>");
        expect(response!.headers.get("cache-control")).toBe("no-cache");
      }
      // A page with its own head is served at its own route, as Cloudflare's assets do.
      const shared = await get(serve, "/shared");
      expect(await shared!.text()).toContain("<title>shared</title>");
      expect(shared!.headers.get("cache-control")).toBe("no-cache");
      // Not for the API, plugins, missing files with an extension, or other methods.
      expect(await get(serve, "/api/nothing")).toBeNull();
      expect(await get(serve, "/plugins/x/y")).toBeNull();
      expect(await get(serve, "/missing.js")).toBeNull();
      expect(await get(serve, "/held", "POST")).toBeNull();
    });
  }

  test("does not serve files outside the directory", async () => {
    const serve = createAssets(dirSource(dir));
    expect(await get(serve, "/../showby-assets-outside.txt")).toBeNull();
    expect(await get(serve, "/%2e%2e/showby-assets-outside.txt")).toBeNull();
  });

  test("without a built page, shows a note that names the command", async () => {
    const serve = createAssets(null);
    const response = await get(serve, "/");
    expect(response!.status).toBe(200);
    expect(await response!.text()).toContain("bun run build");
    expect(await get(serve, "/held")).not.toBeNull();
    expect(await get(serve, "/api/me")).toBeNull();
    expect(await get(serve, "/app.js")).toBeNull();
  });
});
