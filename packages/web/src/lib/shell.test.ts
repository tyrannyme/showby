import { expect, test } from "bun:test";
import { hashedAsset } from "./shell.ts";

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
