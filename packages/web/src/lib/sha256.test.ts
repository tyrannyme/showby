import { describe, expect, test } from "bun:test";
import { sha256Hex, sha256Plain } from "./sha256.ts";

const text = (value: string) => new TextEncoder().encode(value);

describe("sha256", () => {
  test("J9: the plain version gives the known digests", () => {
    expect(sha256Plain(text(""))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Plain(text("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("J9: it agrees with Web Crypto across block edges", async () => {
    for (const size of [55, 56, 63, 64, 65, 1000, 70_000]) {
      const bytes = new Uint8Array(size).map((_, i) => (i * 31 + 7) & 0xff);
      expect(sha256Plain(bytes)).toBe(await sha256Hex(bytes));
    }
  });
});
