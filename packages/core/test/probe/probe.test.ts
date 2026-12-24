import { describe, expect, test } from "bun:test";
import { videoCodec } from "../../src/probe/codecs.ts";
import { mimeFromName, probe } from "../../src/probe/index.ts";
import {
  box,
  bytes,
  el,
  f32,
  f64,
  ftyp,
  mvhd,
  oggPage,
  source,
  sparse,
  streamInfo,
  u16be,
  u16le,
  u32be,
  u32le,
  u64be,
  zeros,
} from "./fixtures.ts";

const near = (actual: number | undefined, expected: number) => {
  expect(actual).toBeDefined();
  expect(Math.abs((actual ?? NaN) - expected)).toBeLessThan(1e-6);
};

describe("mimeFromName", () => {
  test("maps known extensions in any case, and nothing else", () => {
    expect(mimeFromName("clip.MP4")).toBe("video/mp4");
    expect(mimeFromName("a/b/song.mp3")).toBe("audio/mpeg");
    expect(mimeFromName("scene.glb")).toBe("model/gltf-binary");
    expect(mimeFromName("scene.gltf")).toBe("model/gltf+json");
    expect(mimeFromName("notes.md")).toBe("text/markdown");
    expect(mimeFromName("app.wasm")).toBe("application/wasm");
    expect(mimeFromName("bundle.zip")).toBe("application/zip");
    expect(mimeFromName("README")).toBeUndefined();
    expect(mimeFromName("dir.d/file")).toBeUndefined();
    expect(mimeFromName("x.unknownext")).toBeUndefined();
  });
});

describe("empty and broken sources", () => {
  test("an empty, unreadable or unknown file gives the type from its name and never throws", async () => {
    expect(await probe(source(new Uint8Array(0)))).toEqual({});
    expect(await probe(source(new Uint8Array(0), "a.mp4"))).toEqual({ mime: "video/mp4" });
    {
      const result = await probe({
        name: "clip.webm",
        size: 1000,
        read: () => Promise.reject(new Error("network")),
      });
      expect(result).toEqual({ mime: "video/webm" });
    }
    {
      const data = bytes("PK\x03\x04", zeros(100));
      expect(await probe(source(data, "x.zip"))).toEqual({ mime: "application/zip" });
      expect(await probe(source(zeros(100)))).toEqual({});
    }
  });
});

describe("mp4, mov, m4a", () => {
  test("reads the length from mvhd version 0 or 1 or from mehd, and tells brands apart", async () => {
    {
      const file = bytes(ftyp("isom", "isom", "mp41"), box("moov", mvhd(1000, 5200)));
      const r = await probe(source(file));
      expect(r.mime).toBe("video/mp4");
      near(r.duration, 5.2);
    }
    {
      const file = bytes(ftyp("isom"), box("moov", mvhd(90000, 90000 * 12.5, 1)));
      near((await probe(source(file))).duration, 12.5);
    }
    {
      const mehd = box("mehd", [0, 0, 0, 0], u32be(9000));
      const file = bytes(ftyp("iso6"), box("moov", mvhd(1000, 0), box("mvex", mehd)));
      near((await probe(source(file))).duration, 9);
    }
    {
      const moov = box("moov", mvhd(44100, 44100 * 3));
      expect((await probe(source(bytes(ftyp("M4A "), moov)))).mime).toBe("audio/mp4");
      expect((await probe(source(bytes(ftyp("qt  "), moov)))).mime).toBe("video/quicktime");
      expect(await probe(source(bytes(ftyp("avif", "mif1"), box("meta"))))).toEqual({
        mime: "image/avif",
      });
      expect((await probe(source(bytes(ftyp("isom"), moov), "song.m4a"))).mime).toBe("audio/mp4");
    }
  });

  test("seeks past mdat to moov, even over 4 GiB, reading only a little", async () => {
    {
      const mdat = bytes(u32be(8 + 100_000), "mdat", zeros(100_000));
      const file = bytes(ftyp("mp42"), mdat, box("moov", box("udta"), mvhd(600, 600 * 42)));
      const s = source(file);
      near((await probe(s)).duration, 42);
      expect(s.bytesRead).toBeLessThan(file.length);
    }
    {
      const head = ftyp("isom");
      const mdatSize = 5 * 2 ** 30;
      const mdat = bytes(u32be(1), "mdat", u64be(mdatSize));
      const moov = box("moov", mvhd(1000, 3_600_000));
      const moovAt = head.length + mdatSize;
      const s = sparse(moovAt + moov.length, [
        { at: 0, data: bytes(head, mdat) },
        { at: moovAt, data: moov },
      ]);
      const r = await probe(s);
      expect(r.mime).toBe("video/mp4");
      near(r.duration, 3600);
      expect(s.bytesRead).toBeLessThan(200_000);
    }
  });

  test("a truncated moov or an mdat past the end gives the type only", async () => {
    {
      const file = bytes(ftyp("isom"), box("moov", mvhd(1000, 5200))).subarray(0, 40);
      expect(await probe(source(file))).toEqual({ mime: "video/mp4" });
    }
    {
      const file = bytes(ftyp("isom"), u32be(1_000_000), "mdat", zeros(50));
      expect(await probe(source(file))).toEqual({ mime: "video/mp4" });
    }
  });

  test("many small top-level boxes and no moov cost a few dozen reads, and give the type only", async () => {
    const step = 8192; // each header in a fresh read, past what the last one fetched
    const count = 5000;
    const head = ftyp("isom");
    const pieces = [{ at: 0, data: bytes(head, u32be(step - head.length), "free") }];
    for (let i = 1; i < count; i++) pieces.push({ at: i * step, data: bytes(u32be(step), "free") });
    const s = sparse(count * step, pieces);
    expect(await probe(s)).toEqual({ mime: "video/mp4" });
    expect(s.reads).toBeLessThan(80);
  });

  test("a length over a week is a corrupt header, so the length is unknown", async () => {
    const file = bytes(ftyp("isom"), box("moov", mvhd(1, 0xfffffffe)));
    expect(await probe(source(file))).toEqual({ mime: "video/mp4" });
    const week = bytes(ftyp("isom"), box("moov", mvhd(1, 7 * 24 * 3600)));
    expect((await probe(source(week))).duration).toBe(7 * 24 * 3600);
  });
});

describe("webm and mkv", () => {
  const header = (docType: string) => el(0x1a45dfa3, el(0x4282, docType));
  const info = (ms: number, float = f64) =>
    el(0x1549a966, el(0x2ad7b1, [0x0f, 0x42, 0x40]), el(0x4489, float(ms)));
  const tracks = (...types: number[]) =>
    el(0x1654ae6b, ...types.map((t) => el(0xae, el(0xd7, [1]), el(0x83, [t]))));

  test("reads Duration and TimecodeScale, tells audio from video, and follows the SeekHead", async () => {
    {
      const file = bytes(header("webm"), el(0x18538067, info(5208), tracks(2)));
      const r = await probe(source(file));
      expect(r.mime).toBe("audio/webm");
      near(r.duration, 5.208);
    }
    {
      const file = bytes(header("webm"), el(0x18538067, info(1500, f32), tracks(2, 1)));
      const r = await probe(source(file));
      expect(r.mime).toBe("video/webm");
      near(r.duration, 1.5);
    }
    {
      const cluster = el(0x1f43b675, zeros(200_000));
      const seekHead = (at: number) =>
        el(0x114d9b74, el(0x4dbb, el(0x53ab, [0x15, 0x49, 0xa9, 0x66]), el(0x53ac, u32be(at))));
      const at = seekHead(0).length + cluster.length;
      const segment = el(0x18538067, seekHead(at), cluster, info(60_000));
      const s = source(bytes(header("matroska"), segment));
      const r = await probe(s);
      expect(r.mime).toBe("video/x-matroska");
      near(r.duration, 60);
      expect(s.bytesRead).toBeLessThan(100_000);
    }
  });

  test("a Duration over a week is a corrupt header, so the length is unknown", async () => {
    const file = bytes(header("webm"), el(0x18538067, info(2.4e143), tracks(2)));
    expect(await probe(source(file))).toEqual({ mime: "audio/webm" });
  });

  test("without Duration, or truncated, it gives the type only", async () => {
    {
      const file = bytes(header("webm"), el(0x18538067, el(0x1549a966, el(0x2ad7b1, [1]))));
      expect(await probe(source(file))).toEqual({ mime: "video/webm" });
    }
    {
      const file = bytes(header("webm"), el(0x18538067, info(5208))).subarray(0, 30);
      expect(await probe(source(file))).toEqual({ mime: "video/webm" });
    }
  });
});

describe("the video codec", () => {
  // moov/trak/mdia/{hdlr, minf/stbl/stsd}, with one sample entry.
  const trak = (handler: string, entry: string) =>
    box(
      "trak",
      box(
        "mdia",
        box("hdlr", zeros(8), handler, zeros(12)),
        box("minf", box("stbl", box("stsd", zeros(4), u32be(1), box(entry, zeros(16))))),
      ),
    );

  test("an MP4's is its video track's sample entry, past a sound track; none without one", async () => {
    const file = bytes(
      ftyp("isom"),
      box("moov", mvhd(1000, 5500), trak("soun", "mp4a"), trak("vide", "mp4v")),
    );
    expect(await probe(source(file))).toEqual({ mime: "video/mp4", duration: 5.5, video: "mp4v" });
    const sound = bytes(ftyp("M4A "), box("moov", mvhd(1000, 5500), trak("soun", "mp4a")));
    expect((await probe(source(sound))).video).toBeUndefined();
  });

  test("a WebM's is its video track's CodecID", async () => {
    const entry = (type: number, codec: string) =>
      el(0xae, el(0xd7, [1]), el(0x83, [type]), el(0x86, codec));
    const tracks = el(0x1654ae6b, entry(2, "A_OPUS"), entry(1, "V_VP9"));
    const file = bytes(el(0x1a45dfa3, el(0x4282, "webm")), el(0x18538067, tracks));
    expect(await probe(source(file))).toEqual({ mime: "video/webm", video: "V_VP9" });
  });

  test("every browser plays H.264, VP8 and VP9, not MPEG-4 Part 2, HEVC, AV1 or 10-bit H.264; an unknown one is not judged", () => {
    for (const plays of ["avc1", "avc3", "vp09", "V_MPEG4/ISO/AVC", "V_VP8", "V_VP9"])
      expect(videoCodec(plays)?.plays, plays).toBe(true);
    for (const not of [
      "mp4v",
      "hvc1",
      "hev1",
      "av01",
      "V_AV1",
      "apcn",
      "V_MPEG4/ISO/ASP",
      "V_MPEGH/ISO/HEVC",
    ])
      expect(videoCodec(not)?.plays, not).toBe(false);
    expect(videoCodec("avc1", 100)?.plays).toBe(true);
    expect(videoCodec("avc1", 110)?.plays).toBe(false);
    expect(videoCodec("mp4v")?.name).toBe("MPEG-4 Part 2");
    expect(videoCodec("xyz1")).toBeUndefined();
  });
});

describe("wav", () => {
  const fmt = bytes("fmt ", u32le(16), u16le(1), u16le(2), u32le(44100), u32le(176400));
  const fmtChunk = bytes(fmt, u16le(4), u16le(16));
  const list = bytes("LIST", u32le(3), "abc", [0]);

  test("reads fmt and data across a padded chunk, counting only the data present", async () => {
    {
      const head = bytes("RIFF", u32le(0), "WAVE", fmtChunk, list, "data", u32le(352800));
      const s = sparse(head.length + 352800, [{ at: 0, data: head }]);
      const r = await probe(s);
      expect(r.mime).toBe("audio/wav");
      near(r.duration, 2);
      expect(s.bytesRead).toBeLessThan(100_000);
    }
    {
      const file = bytes("RIFF", u32le(0), "WAVE", fmtChunk, "data", u32le(352800), zeros(17640));
      near((await probe(source(file))).duration, 0.1);
    }
  });
});

describe("mp3", () => {
  // MPEG-1 Layer III, 128 kbps, 44100 Hz, stereo: 417-byte frames of 1152 samples.
  const frame = (fill?: (f: Uint8Array) => void) => {
    const f = bytes([0xff, 0xfb, 0x90, 0x00], zeros(413));
    fill?.(f);
    return f;
  };
  const frames = (n: number) => bytes(...Array.from({ length: n }, () => frame()));

  test("reads the length from the bitrate, Xing, Info with a LAME tag, or VBRI; a cut ID3 tag gives the type", async () => {
    {
      const r = await probe(source(frames(200)));
      expect(r.mime).toBe("audio/mpeg");
      near(r.duration, (200 * 417 * 8) / 128000);
    }
    {
      const id3 = bytes("ID3", [4, 0, 0], [0, 0, 0, 100], zeros(100));
      const xing = frame((f) => f.set(bytes("Xing", u32be(1), u32be(1000)), 36));
      const r = await probe(source(bytes(id3, xing, frames(20))));
      expect(r.mime).toBe("audio/mpeg");
      near(r.duration, (1000 * 1152) / 44100);
    }
    {
      const lame = bytes("LAME3.100", zeros(12), [
        576 >> 4,
        ((576 & 15) << 4) | (1206 >> 8),
        1206 & 255,
      ]);
      const info = frame((f) =>
        f.set(bytes("Info", u32be(15), u32be(281), u32be(0), zeros(104), lame), 36),
      );
      near((await probe(source(bytes(info, frames(5))))).duration, 7.3);
    }
    {
      const vbri = frame((f) =>
        f.set(bytes("VBRI", u16be(1), u16be(0), u16be(0), u32be(0), u32be(500)), 36),
      );
      near((await probe(source(bytes(vbri, frames(5))))).duration, (500 * 1152) / 44100);
    }
    {
      const id3 = bytes("ID3", [4, 0, 0], [0, 0, 1, 0], zeros(20));
      expect(await probe(source(id3))).toEqual({ mime: "audio/mpeg" });
    }
  });
});

describe("aac (ADTS)", () => {
  const adts = (length: number) =>
    bytes(
      [
        0xff,
        0xf1,
        0x50,
        0x80 | ((length >> 11) & 3),
        (length >> 3) & 255,
        ((length & 7) << 5) | 0x1f,
        0xfc,
      ],
      zeros(length - 7),
    );

  test("counts frames in the head, and estimates from them for a longer file", async () => {
    {
      const r = await probe(source(bytes(...Array.from({ length: 100 }, () => adts(200)))));
      expect(r.mime).toBe("audio/aac");
      near(r.duration, (100 * 1024) / 44100);
    }
    {
      const head = bytes(...Array.from({ length: 400 }, () => adts(200)));
      const s = sparse(200 * 4000, [{ at: 0, data: head }]);
      near((await probe(s)).duration, (4000 * 1024) / 44100);
    }
  });
});

describe("flac", () => {
  const flac = bytes("fLaC", [0x80, 0, 0, 34], streamInfo(44100, 441000));

  test("reads STREAMINFO, after an ID3 tag too; unknown total samples gives no length", async () => {
    {
      const r = await probe(source(flac));
      expect(r.mime).toBe("audio/flac");
      near(r.duration, 10);
    }
    {
      const id3 = bytes("ID3", [3, 0, 0], [0, 0, 0, 20], zeros(20));
      near((await probe(source(bytes(id3, flac)))).duration, 10);
    }
    {
      const file = bytes("fLaC", [0x80, 0, 0, 34], streamInfo(44100, 0));
      expect(await probe(source(file))).toEqual({ mime: "audio/flac" });
    }
  });
});

describe("ogg", () => {
  const opusHead = bytes("OpusHead", [1, 2], u16le(312), u32le(48000), [0, 0, 0]);
  const vorbisHead = bytes("\x01vorbis", u32le(0), [2], u32le(44100), zeros(13));

  test("opus, vorbis, theora and flac are timed by the first stream's last granule", async () => {
    {
      const file = bytes(
        oggPage(7, 0, opusHead, true),
        oggPage(7, 0, bytes("OpusTags", zeros(20))),
        oggPage(7, 48000 * 3 + 312, zeros(300)),
      );
      const r = await probe(source(file));
      expect(r.mime).toBe("audio/ogg");
      near(r.duration, 3);
    }
    {
      const file = bytes(
        oggPage(1, 0, vorbisHead, true),
        oggPage(1, 44100 * 4, zeros(100)),
        oggPage(1, -1, zeros(100)),
      );
      near((await probe(source(file))).duration, 4);
    }
    {
      const theora = bytes(
        "\x80theora",
        [3, 2, 1],
        zeros(12),
        u32be(25),
        u32be(1),
        zeros(10),
        [0, 0xc0],
      );
      const file = bytes(
        oggPage(5, 0, theora, true),
        oggPage(9, 0, vorbisHead, true),
        oggPage(5, 128 * 64 + 2, zeros(100)),
        oggPage(9, 44100 * 9, zeros(100)),
      );
      const r = await probe(source(file));
      expect(r.mime).toBe("video/ogg");
      near(r.duration, 130 / 25);
    }
    {
      const head = bytes(
        "\x7fFLAC",
        [1, 0],
        u16be(1),
        "fLaC",
        [0x80, 0, 0, 34],
        streamInfo(48000, 0),
      );
      const file = bytes(oggPage(3, 0, head, true), oggPage(3, 48000 * 2, zeros(10)));
      near((await probe(source(file))).duration, 2);
    }
  });

  test("reads only the head and a bounded tail; one page gives a type but no length", async () => {
    {
      const head = oggPage(7, 0, opusHead, true);
      const last = oggPage(7, 48000 * 600 + 312, zeros(1000));
      const size = 50_000_000;
      const s = sparse(size, [
        { at: 0, data: head },
        { at: size - last.length, data: last },
      ]);
      near((await probe(s)).duration, 600);
      expect(s.bytesRead).toBeLessThan(200_000);
    }
    expect(await probe(source(oggPage(7, 0, opusHead, true)))).toEqual({ mime: "audio/ogg" });
  });
});

test("a picture's pixels come from its header", async () => {
  const png = bytes("\x89PNG\r\n\x1a\n", [0, 0, 0, 13], "IHDR", [0, 0, 5, 0, 0, 0, 2, 208]);
  expect(await probe(source(png))).toEqual({ mime: "image/png", width: 1280, height: 720 });
  // A JPEG's frame comes after its other segments.
  const jpeg = bytes(
    [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0],
    [0xff, 0xc0, 0, 11, 8, 1, 0x2c, 2, 0x58, 3, 0],
  );
  expect(await probe(source(jpeg))).toEqual({ mime: "image/jpeg", width: 600, height: 300 });
});

describe("gif", () => {
  const frame = (delay: number) =>
    bytes(
      [0x21, 0xf9, 4, 0],
      u16le(delay),
      [0, 0],
      [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
      [2, 2, 0x44, 0x01, 0],
    );
  const gif = (...delays: number[]) =>
    bytes("GIF89a", u16le(1), u16le(1), [0x80, 0, 0], zeros(6), ...delays.map(frame), [0x3b]);

  test("an animated gif sums its frame delays, a truncated one those it has, a still one none", async () => {
    {
      const r = await probe(source(gif(10, 20, 0)));
      expect(r.mime).toBe("image/gif");
      near(r.duration, 0.4);
    }
    expect(await probe(source(gif(0)))).toEqual({ mime: "image/gif", width: 1, height: 1 });
    {
      const data = gif(50, 50, 50);
      near((await probe(source(data.subarray(0, data.length - 20)))).duration, 1);
    }
  });
});

describe("pictures, pages and documents", () => {
  const cases: [string, Uint8Array, string][] = [
    ["png", bytes("\x89PNG\r\n\x1a\n", zeros(20)), "image/png"],
    ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0], zeros(20)), "image/jpeg"],
    ["webp", bytes("RIFF", u32le(20), "WEBPVP8 ", zeros(12)), "image/webp"],
    ["pdf", bytes("%PDF-1.7\n", zeros(20)), "application/pdf"],
    ["svg", bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), "image/svg+xml"],
    [
      "svg with a prolog and comment",
      bytes('\xef\xbb\xbf  <?xml version="1.0"?>\n<!-- hi -->\n<svg viewBox="0 0 1 1"/>'),
      "image/svg+xml",
    ],
    ["html doctype", bytes("\n<!DOCTYPE html><html><body></body></html>"), "text/html"],
    ["html fragment", bytes("<!-- x --><head><title>t</title></head>"), "text/html"],
    ["html with inline svg", bytes("<html><body><svg></svg></body></html>"), "text/html"],
  ];
  for (const [label, data, mime] of cases) {
    test(`sniffs ${label}`, async () => {
      expect(await probe(source(data, "wrong.txt"))).toEqual({ mime });
    });
  }
});
