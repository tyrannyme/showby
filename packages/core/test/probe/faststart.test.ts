import { describe, expect, test } from "bun:test";
import { faststart, type FaststartPlan } from "../../src/probe/faststart.ts";
import { probe } from "../../src/probe/index.ts";
import { box, bytes, ftyp, mvhd, source, sparse, u32be, u64be, zeros } from "./fixtures.ts";

const stco = (...offsets: number[]) =>
  box("stco", zeros(4), u32be(offsets.length), ...offsets.map(u32be));
const co64 = (...offsets: number[]) =>
  box("co64", zeros(4), u32be(offsets.length), ...offsets.map(u64be));
const moovWith = (table: Uint8Array) =>
  box("moov", mvhd(1000, 4000), box("trak", box("mdia", box("minf", box("stbl", table)))));

/** The file as the plan writes it. */
function apply(file: Uint8Array, plan: FaststartPlan): Uint8Array {
  return bytes(
    file.subarray(0, plan.at),
    plan.moov,
    file.subarray(plan.at, plan.moovStart),
    file.subarray(plan.moovEnd),
  );
}

/** The chunk offsets in a file's moov, read back. */
function offsets(file: Uint8Array, table: "stco" | "co64"): number[] {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const at = Buffer.from(file).indexOf(table) - 4;
  const count = dv.getUint32(at + 12);
  const wide = table === "co64";
  return Array.from({ length: count }, (_, i) =>
    wide
      ? dv.getUint32(at + 16 + i * 8) * 2 ** 32 + dv.getUint32(at + 20 + i * 8)
      : dv.getUint32(at + 16 + i * 4),
  );
}

describe("faststart", () => {
  const head = ftyp("isom");
  const media = box("mdat", "AAAABBBBCCCC");
  // The chunks start 8 bytes into mdat, at A, B and C.
  const chunks = (start: number) => [start + 8, start + 12, start + 16];

  test("moves moov before mdat and shifts each chunk offset by its size; the chunks stay the same bytes", async () => {
    for (const [table, kind] of [
      [stco, "stco"],
      [co64, "co64"],
    ] as const) {
      const moov = moovWith(table(...chunks(head.length)));
      const file = bytes(head, media, moov);
      const found = await faststart(source(file));
      expect(found.kind).toBe("plan");
      if (found.kind !== "plan") return;
      const fast = apply(file, found.plan);
      expect(fast.length).toBe(file.length);
      expect(Buffer.from(fast.subarray(head.length + 4, head.length + 8)).toString()).toBe("moov");
      const moved = offsets(fast, kind);
      expect(moved).toEqual(chunks(head.length + moov.length));
      expect(moved.map((o) => String.fromCharCode(fast[o]!))).toEqual(["A", "B", "C"]);
      expect(await faststart(source(fast))).toEqual({ kind: "fast" });
      expect((await probe(source(fast))).duration).toBe(4);
    }
  });

  test("a file with moov first, no moov, or not an MP4 at all is left alone", async () => {
    const moov = moovWith(stco(1));
    expect(await faststart(source(bytes(head, moov, media)))).toEqual({ kind: "fast" });
    expect(await faststart(source(bytes(head, media)))).toEqual({ kind: "fast" });
    expect(await faststart(source(bytes("\x89PNG\r\n\x1a\n", zeros(64))))).toEqual({
      kind: "fast",
    });
  });

  test("a fragmented file, a compressed moov or an offset past 4 GB in stco is stuck, with why", async () => {
    const moov = moovWith(stco(head.length + 8));
    expect(await faststart(source(bytes(head, media, moov, box("moof"))))).toEqual({
      kind: "stuck",
      reason: "it is fragmented (moof boxes)",
    });
    const compressed = box("moov", box("cmov", zeros(16)));
    expect(await faststart(source(bytes(head, media, compressed)))).toEqual({
      kind: "stuck",
      reason: "its moov is compressed",
    });
    // A chunk near 4 GB, in a sparse file: only box headers and moov are ever read.
    const mdatSize = 2 ** 32;
    const big = moovWith(stco(0xfffffff0));
    const file = sparse(head.length + mdatSize + big.length, [
      { at: 0, data: bytes(head, u32be(1), "mdat", u64be(mdatSize)) },
      { at: head.length + mdatSize, data: big },
    ]);
    expect(await faststart(file)).toEqual({
      kind: "stuck",
      reason: "its offsets would pass 4 GB in a 32-bit table",
    });
  });
});

test("the probe reads a video track's display size from its track header", async () => {
  const tkhd = box("tkhd", zeros(4), zeros(72), u32be(1280 * 65536), u32be(720 * 65536));
  const trak = box(
    "trak",
    tkhd,
    box(
      "mdia",
      box("hdlr", zeros(8), "vide", zeros(12)),
      box("minf", box("stbl", box("stsd", zeros(4), u32be(1), box("avc1", zeros(16))))),
    ),
  );
  const file = bytes(ftyp("isom"), box("moov", mvhd(1000, 16000), trak));
  expect(await probe(source(file))).toEqual({
    mime: "video/mp4",
    duration: 16,
    video: "avc1",
    width: 1280,
    height: 720,
  });
});
