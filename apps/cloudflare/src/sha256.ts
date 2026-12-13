import type { UploadHasher } from "@showby/server";

/** Workers' native SHA-256, many times faster than the core's plain TypeScript one. */
export function digestSha256(): UploadHasher {
  const stream = new crypto.DigestStream("SHA-256");
  const writer = stream.getWriter();
  return {
    update: (chunk) => writer.write(chunk),
    async digest() {
      await writer.close();
      let hex = "";
      for (const byte of new Uint8Array(await stream.digest))
        hex += byte.toString(16).padStart(2, "0");
      return hex;
    },
  };
}
