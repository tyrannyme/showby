import { describe, expect, test } from "bun:test";
import {
  createBlobs,
  type R2BucketLike,
  type R2MultipartUploadLike,
  type R2UploadedPartLike,
} from "../src/blobs.ts";

/** An in-memory R2 bucket that checks the part rules R2 enforces. */
function fakeBucket(minPart: number) {
  const objects = new Map<string, Uint8Array>();
  const open = new Set<string>();
  const bucket: R2BucketLike & { objects: typeof objects; open: typeof open } = {
    objects,
    open,
    async head(key) {
      const value = objects.get(key);
      return value ? { size: value.byteLength } : null;
    },
    async get(key, options) {
      const value = objects.get(key);
      if (!value) return null;
      const offset = options?.range?.offset ?? 0;
      const end = options?.range?.length === undefined ? undefined : offset + options.range.length;
      return { body: new Blob([value.slice(offset, end)]).stream(), size: value.byteLength };
    },
    async put(key, value) {
      objects.set(key, value.slice());
    },
    async delete(key) {
      objects.delete(key);
    },
    async createMultipartUpload(key): Promise<R2MultipartUploadLike> {
      const id = crypto.randomUUID();
      open.add(id);
      const parts = new Map<number, Uint8Array>();
      return {
        async uploadPart(partNumber, value) {
          parts.set(partNumber, value.slice());
          return { partNumber, etag: `${id}-${partNumber}` };
        },
        async complete(done: R2UploadedPartLike[]) {
          const sizes = done.map((p) => parts.get(p.partNumber)!.byteLength);
          const first = sizes[0]!;
          sizes.slice(0, -1).forEach((size) => {
            if (size !== first || size < minPart) throw new Error("bad part size");
          });
          objects.set(
            key,
            new Uint8Array(await new Blob(done.map((p) => parts.get(p.partNumber)!)).arrayBuffer()),
          );
          open.delete(id);
        },
        async abort() {
          open.delete(id);
        },
      };
    },
  };
  return bucket;
}

function streamOf(chunks: Uint8Array[], failAfter?: number) {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (failAfter !== undefined && i === failAfter) return controller.error(new Error("cut off"));
      if (i === chunks.length) return controller.close();
      controller.enqueue(chunks[i++]!);
    },
  });
}

const bytes = (length: number, seed = 1) => Uint8Array.from({ length }, (_, i) => (i * seed) % 251);
const SHA = "a".repeat(64);

describe("the R2 Blobs adapter", () => {
  test("a small blob goes up with one put and a large one in equal parts, with no empty last part, and reads back whole and in ranges", async () => {
    {
      // a small blob is stored with one put
      const bucket = fakeBucket(16);
      const blobs = createBlobs(bucket, 16);
      expect(await blobs.put(SHA, streamOf([bytes(5), bytes(4)]))).toEqual({ size: 9 });
      expect(await blobs.head(SHA)).toEqual({ size: 9 });
      expect(bucket.open.size).toBe(0);
    }
    {
      // a large blob goes up in equal parts and reads back whole and in ranges
      const bucket = fakeBucket(16);
      const blobs = createBlobs(bucket, 16);
      const data = bytes(70, 7);
      const chunks = [data.slice(0, 3), data.slice(3, 40), data.slice(40, 41), data.slice(41)];
      expect(await blobs.put(SHA, streamOf(chunks))).toEqual({ size: 70 });
      const whole = await blobs.get(SHA);
      expect(new Uint8Array(await new Response(whole!.body).arrayBuffer())).toEqual(data);
      const part = await blobs.get(SHA, { offset: 10, length: 5 });
      expect(part!.size).toBe(70);
      expect(new Uint8Array(await new Response(part!.body).arrayBuffer())).toEqual(
        data.slice(10, 15),
      );
      expect(bucket.open.size).toBe(0);
    }
    {
      // a blob of exactly whole parts completes without an empty last part
      const bucket = fakeBucket(16);
      const blobs = createBlobs(bucket, 16);
      expect(await blobs.put(SHA, streamOf([bytes(32)]))).toEqual({ size: 32 });
      expect(bucket.objects.get(`blobs/${SHA}`)!.byteLength).toBe(32);
    }
  });

  test("a stream that fails leaves nothing behind, deleting is fine whether or not the blob is there, and a missing one reads as null", async () => {
    {
      // a stream that fails leaves nothing behind
      for (const failAfter of [1, 3]) {
        const bucket = fakeBucket(16);
        const blobs = createBlobs(bucket, 16);
        const chunks = [bytes(10), bytes(10), bytes(10), bytes(10)];
        await expect(blobs.put(SHA, streamOf(chunks, failAfter))).rejects.toThrow("cut off");
        expect(await blobs.head(SHA)).toBeNull();
        expect(bucket.open.size).toBe(0);
      }
    }
    {
      // a blob can be deleted, and deleting a missing one is fine
      const bucket = fakeBucket(16);
      const blobs = createBlobs(bucket, 16);
      await blobs.put(SHA, streamOf([bytes(5)]));
      await blobs.delete!(SHA);
      expect(await blobs.head(SHA)).toBeNull();
      await blobs.delete!(SHA);
    }
    {
      // a missing blob reads as null
      const blobs = createBlobs(fakeBucket(16), 16);
      expect(await blobs.get(SHA)).toBeNull();
      expect(await blobs.head(SHA)).toBeNull();
    }
  });
});
