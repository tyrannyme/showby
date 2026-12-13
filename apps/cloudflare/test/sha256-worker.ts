// Run in workerd by sha256.test.ts: hashes `size` made-up bytes, fed in uneven chunks.
import { createSha256 } from "@showby/core";
import { digestSha256 } from "../src/sha256.ts";

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    const size = Number(url.searchParams.get("size"));
    const hasher = url.searchParams.get("hasher") === "old" ? createSha256() : digestSha256();
    for (let offset = 0, turn = 0; offset < size; turn++) {
      const chunk = new Uint8Array(Math.min(turn % 2 ? 65_537 : 1_000_003, size - offset));
      for (let i = 0; i < chunk.length; i++) chunk[i] = Math.imul(offset + i, 2_654_435_761) >>> 24;
      await hasher.update(chunk);
      offset += chunk.length;
    }
    return new Response(await hasher.digest());
  },
};
