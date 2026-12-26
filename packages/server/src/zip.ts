// A zip of stored files, streamed. Nothing is compressed: what a page brings mostly is already. Each
// file is read twice, first for its checksum, since a zip gives that before the bytes.

export interface ZipFile {
  path: string;
  size: number;
  open: () => Promise<ReadableStream<Uint8Array>>;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(bytes: Uint8Array, crc = 0): number {
  crc = ~crc;
  for (const byte of bytes) crc = CRC[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Numbers in little-endian order: [bytes, value] each. */
function fields(...values: [size: 2 | 4, value: number][]): Uint8Array {
  const out = new Uint8Array(values.reduce((n, [size]) => n + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of values) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return out;
}

async function* chunks(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function zipOf(files: ZipFile[]): ReadableStream<Uint8Array> {
  const made = (async function* () {
    const directory: Uint8Array[] = [];
    let at = 0;
    let size = 0;
    for (const file of files) {
      const name = new TextEncoder().encode(file.path);
      let crc = 0;
      for await (const chunk of chunks(await file.open())) crc = crc32(chunk, crc);
      // Version 2.0, UTF-8 names, stored, dated the first day a zip can say.
      const facts = fields(
        [2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc], [4, file.size], [4, file.size],
        [2, name.length], [2, 0],
      ); // prettier-ignore
      directory.push(
        fields([4, 0x02014b50], [2, 20]),
        facts,
        fields([2, 0], [2, 0], [2, 0], [4, 0], [4, at]),
        name,
      );
      size += 46 + name.length;
      yield fields([4, 0x04034b50]);
      yield facts;
      yield name;
      yield* chunks(await file.open());
      at += 30 + name.length + file.size;
    }
    yield* directory;
    yield fields(
      [4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0],
    ); // prettier-ignore
  })();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await made.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await made.return();
    },
  });
}
