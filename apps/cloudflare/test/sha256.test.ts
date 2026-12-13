import { afterAll, expect, test } from "bun:test";
import { Miniflare } from "miniflare";

// Cloudflare's own runtime: DigestStream exists only there.
const built = await Bun.build({ entrypoints: [`${import.meta.dir}/sha256-worker.ts`] });
const worker = new Miniflare({
  workers: [
    {
      config: {
        name: "hash",
        compatibilityDate: "2026-11-24",
        manifest: {
          mainModule: "worker.js",
          modules: { "worker.js": { type: "esm", contents: await built.outputs[0]!.text() } },
        },
      },
    },
  ],
});
afterAll(() => worker.dispose());
// Bun's fetch skips the dispatcher behind dispatchFetch, so ask workerd's own address.
const address = await worker.ready;

const hash = async (hasher: string, size: number) =>
  (await fetch(new URL(`/?hasher=${hasher}&size=${size}`, address))).text();

// The page and the command line send a file over 32 MiB in parts, then join them.
test("the native hasher matches the old one either side of 32 MiB", async () => {
  for (const size of [32 * 1024 * 1024 - 1, 32 * 1024 * 1024 + 1]) {
    const native = await hash("native", size);
    expect(native).toMatch(/^[0-9a-f]{64}$/);
    expect(native).toBe(await hash("old", size));
  }
}, 60_000);
