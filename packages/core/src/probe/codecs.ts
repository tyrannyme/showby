// Which video codecs every browser the person may hold plays, an iPhone's Safari among them, by the
// name their container gives them: an MP4 sample entry or a Matroska CodecID. A codec not listed is
// not known here, and is let through.
const H264 = { name: "H.264", plays: true };
const PART2 = { name: "MPEG-4 Part 2", plays: false };
// Chrome plays HEVC only where the device decodes it in hardware, and Firefox mostly not.
const HEVC = { name: "HEVC (H.265)", plays: false };
// An iPhone plays it only where the chip decodes it: a 15 Pro or later.
const AV1 = { name: "AV1", plays: false };
const PRORES = { name: "ProRes", plays: false };
const MJPEG = { name: "Motion JPEG", plays: false };

const CODECS: Record<string, { name: string; plays: boolean }> = {
  avc1: H264,
  avc3: H264,
  vp09: { name: "VP9", plays: true },
  vp08: { name: "VP8", plays: true },
  av01: AV1,
  mp4v: PART2,
  hvc1: HEVC,
  hev1: HEVC,
  apch: PRORES,
  apcn: PRORES,
  apcs: PRORES,
  apco: PRORES,
  ap4h: PRORES,
  ap4x: PRORES,
  mjpa: MJPEG,
  mjpb: MJPEG,
  jpeg: MJPEG,
  "V_MPEG4/ISO/AVC": H264,
  V_VP8: { name: "VP8", plays: true },
  V_VP9: { name: "VP9", plays: true },
  V_AV1: AV1,
  "V_MPEG4/ISO/ASP": PART2,
  "V_MPEG4/ISO/SP": PART2,
  "V_MPEG4/ISO/AP": PART2,
  "V_MPEGH/ISO/HEVC": HEVC,
  V_MPEG2: { name: "MPEG-2", plays: false },
  V_THEORA: { name: "Theora", plays: false },
  V_MJPEG: MJPEG,
  V_PRORES: PRORES,
};

/** H.264's profiles past High are 10-bit, 4:2:2 or 4:4:4, which no phone decodes. */
const H264_HIGH = 100;

/** The codec's common name and whether every browser plays it, or undefined for one not known here. */
export function videoCodec(
  video: string,
  profile?: number,
): { name: string; plays: boolean } | undefined {
  const codec = CODECS[video];
  return codec === H264 && profile !== undefined && profile > H264_HIGH
    ? { name: "10-bit or 4:4:4 H.264", plays: false }
    : codec;
}
