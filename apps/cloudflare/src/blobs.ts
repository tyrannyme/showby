// The core's `Blobs` over an R2 bucket.
//
// R2 needs to know the length of a plain stream before it stores it, and the
// server hands over a stream of unknown length. So a blob is read in parts:
// one that fits in a single part is stored with one `put`; a larger one goes
// up as a multipart upload, which is completed only when the whole stream has
// been read without error and aborted otherwise. Either way a failed upload
// leaves nothing behind.
import type { Blobs } from "@showby/core";

/** R2 wants every part but the last to be the same size, and at least 5 MiB. */
export const PART_SIZE = 8 * 1024 * 1024;

/** The parts of an R2 bucket this adapter uses. A real R2Bucket fits. */
export interface R2BucketLike {
  head(key: string): Promise<{ size: number } | null>;
  get(
    key: string,
    options?: { range?: { offset: number; length?: number } },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  put(key: string, value: Uint8Array): Promise<unknown>;
  createMultipartUpload(key: string): Promise<R2MultipartUploadLike>;
  delete(key: string): Promise<void>;
}

export interface R2MultipartUploadLike {
  uploadPart(partNumber: number, value: Uint8Array): Promise<R2UploadedPartLike>;
  complete(parts: R2UploadedPartLike[]): Promise<unknown>;
  abort(): Promise<void>;
}

export interface R2UploadedPartLike {
  partNumber: number;
  etag: string;
}

const key = (sha256: string) => `blobs/${sha256}`;

export function createBlobs(bucket: R2BucketLike, partSize = PART_SIZE): Blobs {
  return {
    async head(sha256) {
      const object = await bucket.head(key(sha256));
      return object ? { size: object.size } : null;
    },

    async get(sha256, range) {
      const object = await bucket.get(
        key(sha256),
        range ? { range: { offset: range.offset, length: range.length } } : undefined,
      );
      // `size` is the whole blob's size, so a ranged reply can state the total.
      return object ? { body: object.body, size: object.size } : null;
    },

    async delete(sha256) {
      // R2 does not mind deleting a key that is not there.
      await bucket.delete(key(sha256));
    },

    async put(sha256, body) {
      const reader = body.getReader();
      const buffer = new PartBuffer();
      const parts: R2UploadedPartLike[] = [];
      let upload: R2MultipartUploadLike | null = null;
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          buffer.push(value);
          while (buffer.length >= partSize) {
            upload ??= await bucket.createMultipartUpload(key(sha256));
            parts.push(await upload.uploadPart(parts.length + 1, buffer.take(partSize)));
          }
        }
        const rest = buffer.take(buffer.length);
        if (!upload) {
          await bucket.put(key(sha256), rest);
          return { size };
        }
        if (rest.byteLength > 0) parts.push(await upload.uploadPart(parts.length + 1, rest));
        await upload.complete(parts);
        return { size };
      } catch (error) {
        await reader.cancel(error).catch(() => {});
        if (upload) await upload.abort().catch(() => {});
        throw error;
      }
    },
  };
}

/** Collects chunks and hands them out again in pieces of a chosen size. */
class PartBuffer {
  private chunks: Uint8Array[] = [];
  length = 0;

  push(chunk: Uint8Array) {
    if (chunk.byteLength === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.byteLength;
  }

  take(bytes: number): Uint8Array {
    const out = new Uint8Array(bytes);
    let filled = 0;
    while (filled < bytes) {
      const chunk = this.chunks[0]!;
      const need = bytes - filled;
      if (chunk.byteLength <= need) {
        out.set(chunk, filled);
        filled += chunk.byteLength;
        this.chunks.shift();
      } else {
        out.set(chunk.subarray(0, need), filled);
        filled += need;
        this.chunks[0] = chunk.subarray(need);
      }
    }
    this.length -= bytes;
    return out;
  }
}
