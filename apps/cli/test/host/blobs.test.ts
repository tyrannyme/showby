import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskBlobs } from "../../src/host/blobs.ts";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup() {
  dir = mkdtempSync(join(tmpdir(), "showby-blobs-"));
  return diskBlobs(dir);
}

const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const bytes = new TextEncoder().encode("0123456789abcdefghij");

function streamOf(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

/** Every file under the root, temp files included. */
function allFiles(): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
}

describe("Blobs adapter", () => {
  test("stores a stream under <first two hex>/<sha256> and reads it back", async () => {
    const blobs = setup();
    const id = sha(bytes);
    expect(await blobs.put(id, streamOf(bytes.slice(0, 7), bytes.slice(7)))).toEqual({ size: 20 });
    expect(await blobs.head(id)).toEqual({ size: 20 });
    expect(await Bun.file(join(dir, id.slice(0, 2), id)).text()).toBe("0123456789abcdefghij");
    const got = await blobs.get(id);
    expect(got?.size).toBe(20);
    expect(await new Response(got!.body).text()).toBe("0123456789abcdefghij");
    // Storing it again is harmless.
    expect(await blobs.put(id, streamOf(bytes))).toEqual({ size: 20 });
    expect(allFiles()).toEqual([id]);
  });

  test.skipIf(process.platform === "win32")(
    "a stored blob and its folder are readable by the owner only",
    async () => {
      const blobs = setup();
      const id = sha(bytes);
      await blobs.put(id, streamOf(bytes));
      expect(statSync(join(dir, id.slice(0, 2), id)).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, id.slice(0, 2))).mode & 0o777).toBe(0o700);
    },
  );

  test("deletes a blob, and deleting a missing one is fine", async () => {
    const blobs = setup();
    const id = sha(bytes);
    await blobs.put(id, streamOf(bytes));
    await blobs.delete!(id);
    expect(await blobs.head(id)).toBeNull();
    await blobs.delete!(id);
    await expect(blobs.delete!("../x")).rejects.toThrow();
  });

  test("reads a range", async () => {
    const blobs = setup();
    const id = sha(bytes);
    await blobs.put(id, streamOf(bytes));
    const part = await blobs.get(id, { offset: 5, length: 4 });
    expect(part?.size).toBe(20);
    expect(await new Response(part!.body).text()).toBe("5678");
    const tail = await blobs.get(id, { offset: 16 });
    expect(await new Response(tail!.body).text()).toBe("ghij");
    const over = await blobs.get(id, { offset: 18, length: 100 });
    expect(await new Response(over!.body).text()).toBe("ij");
  });

  test("a missing blob is null", async () => {
    const blobs = setup();
    const id = "a".repeat(64);
    expect(await blobs.head(id)).toBeNull();
    expect(await blobs.get(id)).toBeNull();
    expect(await blobs.get(id, { offset: 0, length: 1 })).toBeNull();
  });

  test("a stream that fails leaves nothing behind", async () => {
    const blobs = setup();
    const id = sha(bytes);
    let sent = false;
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return controller.error(new Error("connection dropped"));
        sent = true;
        controller.enqueue(bytes);
      },
    });
    await expect(blobs.put(id, failing)).rejects.toThrow("connection dropped");
    expect(allFiles()).toEqual([]);
    expect(await blobs.head(id)).toBeNull();
  });

  test("a stream that fails at its end (a hash mismatch) leaves nothing behind", async () => {
    const blobs = setup();
    const id = sha(bytes);
    const check = new TransformStream<Uint8Array, Uint8Array>({
      flush(controller) {
        controller.error(new Error("hash mismatch"));
      },
    });
    await expect(blobs.put(id, streamOf(bytes).pipeThrough(check))).rejects.toThrow();
    expect(allFiles()).toEqual([]);
  });

  test("refuses a name that is not a SHA-256", async () => {
    const blobs = setup();
    expect(() => blobs.head("../../etc/passwd")).toThrow();
  });
});
