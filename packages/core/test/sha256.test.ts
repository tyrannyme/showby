import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { createSha256, sha256Hex } from "../src/sha256.ts";

function reference(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

describe("sha256", () => {
  test("known vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("matches a reference at every length around the block edges", () => {
    for (let n = 0; n < 200; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
      expect(sha256Hex(bytes)).toBe(reference(bytes));
    }
    expect(sha256Hex("héllo wörld ✓")).toBe(reference("héllo wörld ✓"));
  });

  test("chunks of any size give the same digest as one update", () => {
    const bytes = new Uint8Array(5000).map((_, i) => (i * 7) & 255);
    for (const size of [1, 3, 63, 64, 65, 1000]) {
      const hasher = createSha256();
      for (let i = 0; i < bytes.length; i += size) hasher.update(bytes.subarray(i, i + size));
      expect(hasher.digest()).toBe(reference(bytes));
    }
  });
});
