// The core's Blobs on disk: <root>/<first two hex>/<sha256>.
import { chmod, mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Blobs } from "@showby/core";

const SHA256 = /^[0-9a-f]{64}$/;

async function sizeOf(path: string) {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

export function diskBlobs(root: string): Blobs {
  const pathOf = (sha256: string) => {
    // The name becomes a path, so only a real SHA-256 is allowed.
    if (!SHA256.test(sha256)) throw new Error(`Not a SHA-256: ${sha256}`);
    return join(root, sha256.slice(0, 2), sha256);
  };

  return {
    async head(sha256) {
      const size = await sizeOf(pathOf(sha256));
      return size === null ? null : { size };
    },

    async put(sha256, body) {
      const path = pathOf(sha256);
      const dir = join(root, sha256.slice(0, 2));
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // The temp file sits beside the final one, so the rename stays on one
      // disk and is atomic.
      const temp = join(dir, `.${sha256}.${crypto.randomUUID()}.part`);
      const sink = Bun.file(temp).writer();
      let size = 0;
      let open = true;
      try {
        for await (const chunk of body) {
          size += chunk.byteLength;
          sink.write(chunk);
          await sink.flush();
        }
        open = false;
        await sink.end();
        // A take is the person's own; nobody else on the machine reads it.
        if (process.platform !== "win32") await chmod(temp, 0o600);
        try {
          await rename(temp, path);
        } catch (error) {
          // Windows will not replace a file that is open for reading. The
          // bytes are named by their hash, so an existing copy is the same.
          if ((await sizeOf(path)) !== size) throw error;
          await rm(temp, { force: true });
        }
        return { size };
      } catch (error) {
        if (open) {
          try {
            await sink.end();
          } catch {
            // Already broken; the file is removed below.
          }
        }
        await rm(temp, { force: true });
        throw error;
      }
    },

    async delete(sha256) {
      await rm(pathOf(sha256), { force: true });
    },

    async get(sha256, range) {
      const path = pathOf(sha256);
      const size = await sizeOf(path);
      if (size === null) return null;
      let file: Blob = Bun.file(path);
      if (range) {
        const start = Math.min(Math.max(0, range.offset), size);
        const end = range.length === undefined ? size : Math.min(size, start + range.length);
        file = file.slice(start, end);
      }
      // `size` is the whole blob's size, so a caller can write Content-Range.
      return { body: file.stream(), size };
    },
  };
}
