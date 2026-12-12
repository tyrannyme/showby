import { expect, test } from "bun:test";
import { sha256Hex } from "./sha256.ts";
import { hashedAsset } from "./shell.ts";
import { verifiedIndex } from "../sw/verify.ts";

test("only Vite's content-hashed assets are copied from the last build; the shell and the rest are fetched", () => {
  expect(hashedAsset("/assets/index-D4BsOxzv.js")).toBe(true);
  expect(hashedAsset("/assets/index-g7PVviBi.css")).toBe(true);
  expect(hashedAsset("/assets/inter-latin-wght-normal-Dx4kXJAl.woff2")).toBe(true);
  expect(hashedAsset("/assets/inter-greek-wght-normal-CkhJZR-_.woff2")).toBe(true);
  expect(hashedAsset("/index.html")).toBe(false);
  expect(hashedAsset("/manifest.webmanifest")).toBe(false);
  expect(hashedAsset("/icons/icon-192.png")).toBe(false);
  expect(hashedAsset("/favicon.svg")).toBe(false);
  expect(hashedAsset("/assets/logo.svg")).toBe(false);
  expect(hashedAsset("/assets/nested/index-D4BsOxzv.js")).toBe(false);
});

test("a worker accepts only its own offline page and can cache the checked response", async () => {
  const page = '<script type="module" src="/assets/index-aaaaaaaa.js"></script>';
  const expected = await sha256Hex(new TextEncoder().encode(page));
  const response = new Response(page);
  const verified = await verifiedIndex(response, expected);
  expect(verified).toBe(response);
  expect(await verified.text()).toBe(page);
  const next = new Response(page.replace("aaaaaaaa", "bbbbbbbb"));
  await expect(verifiedIndex(next, expected)).rejects.toThrow("changed during installation");
  await expect(verifiedIndex(new Response(page, { status: 503 }), expected)).rejects.toThrow(
    "Could not load",
  );
});
