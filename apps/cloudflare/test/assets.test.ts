import { expect, test } from "bun:test";
import { cacheAsset } from "../src/assets.ts";

test("hashed scripts, styles and fonts keep their bytes and validators for a year", async () => {
  for (const path of [
    "/assets/app-AB12_C-d.js",
    "/assets/app-AB12_C-d.css",
    "/assets/ui-AB12_C-d.woff2",
  ]) {
    const original = new Response("asset", {
      headers: { etag: '"abc"', "cache-control": "no-cache" },
    });
    const result = cacheAsset(path, original);
    expect(result.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(result.headers.get("etag")).toBe('"abc"');
    expect(await result.text()).toBe("asset");
  }
});

test("HTML fallbacks and stable entry points revalidate, other responses keep their policy", () => {
  for (const path of [
    "/",
    "/record",
    "/assets/old-12345678.js",
    "/sw.js",
    "/manifest.webmanifest",
  ]) {
    const type =
      path === "/sw.js"
        ? "text/javascript"
        : path.endsWith("webmanifest")
          ? "application/manifest+json"
          : "text/html; charset=utf-8";
    const response = new Response(null, { headers: { "content-type": type } });
    expect(cacheAsset(path, response).headers.get("cache-control")).toBe("no-cache");
  }
  for (const response of [
    new Response(null, { status: 404 }),
    new Response(null, { headers: { "set-cookie": "changed" } }),
  ]) {
    expect(cacheAsset("/assets/app-12345678.js", response)).toBe(response);
  }
  const plain = new Response();
  expect(cacheAsset("/assets/app.js", plain)).toBe(plain);
});
