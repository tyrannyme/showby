import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AskInput } from "@showby/protocol";
import { checkTakes } from "../src/commands/ask.ts";
import { Exit } from "../src/context.ts";
import { decodedPeak, refuseSilence, SILENT_DB, wavPeak } from "../src/silence.ts";
import { fakeClient, harness, makeAsk, tempDir } from "./helpers.ts";

/** A mono WAV of `samples`, each from -1 to 1, as 8, 16 or 24-bit integers or 32-bit floats. */
function wav(samples: number[], bits: 8 | 16 | 24 | 32 = 16, float = false): Uint8Array {
  const width = bits / 8;
  const data = new DataView(new ArrayBuffer(samples.length * width));
  for (const [i, s] of samples.entries()) {
    const at = i * width;
    if (float) data.setFloat32(at, s, true);
    else if (bits === 8) data.setUint8(at, Math.round(s * 127) + 128);
    else if (bits === 16) data.setInt16(at, Math.round(s * 32767), true);
    else if (bits === 24) {
      const v = Math.round(s * 8388607);
      data.setUint16(at, v & 0xffff, true);
      data.setInt8(at + 2, v >> 16);
    } else data.setInt32(at, Math.round(s * 2147483647), true);
  }
  const head = new DataView(new ArrayBuffer(44));
  const tag = (at: number, text: string) =>
    [...text].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  head.setUint32(4, 36 + data.byteLength, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, float ? 3 : 1, true);
  head.setUint16(22, 1, true);
  head.setUint32(24, 8000, true);
  head.setUint32(28, 8000 * width, true);
  head.setUint16(32, width, true);
  head.setUint16(34, bits, true);
  tag(36, "data");
  head.setUint32(40, data.byteLength, true);
  return new Uint8Array(Buffer.concat([new Uint8Array(head.buffer), new Uint8Array(data.buffer)]));
}

const hush = Array.from({ length: 800 }, () => 0);

/** A tone peaking at `db` below full scale. */
const tone = (db: number, n = 800) =>
  Array.from({ length: n }, (_, i) => 10 ** (db / 20) * Math.sin((i / 8) * Math.PI));

/** A decoder that says what ffmpeg's volumedetect says, and keeps nothing; run by Bun, so it
 * works wherever the tests do. */
function decoder(dir: string, said: string, code = 0): string[] {
  const script = join(dir, `decoder-${code}-${said.length}.ts`);
  writeFileSync(script, `console.error(${JSON.stringify(said)});\nprocess.exit(${code});\n`);
  return [process.execPath, script];
}

function askClient() {
  return fakeClient({
    hasBlob: () => false,
    putBlob: (sha: string) => ({ sha256: sha, size: 1 }),
    ask: (input: AskInput) => ({
      ask: makeAsk({ project: input.project, lane: input.lane, question: input.question }),
      replaced: [],
      warnings: [],
    }),
  });
}

const sent = (client: ReturnType<typeof askClient>) =>
  client.calls.filter((c) => ["putBlob", "ask"].includes(c.method));

describe("a silent sound", () => {
  test("a WAV's peak is read from its samples, whatever its sample format", async () => {
    const dir = tempDir();
    const cases: [string, Uint8Array, number][] = [
      ["zero.wav", wav(hush), -Infinity],
      ["quiet16.wav", wav(tone(-40)), -40],
      ["quiet24.wav", wav(tone(-70), 24), -70],
      ["quiet32.wav", wav(tone(-50), 32), -50],
      ["float.wav", wav(tone(-80), 32, true), -80],
      ["eight.wav", wav(tone(-6), 8), -6],
    ];
    for (const [name, bytes, db] of cases) {
      writeFileSync(join(dir, name), bytes);
      const peak = (await wavPeak(join(dir, name)))!;
      if (db === -Infinity) expect(peak).toBe(-Infinity);
      else expect(Math.abs(peak - db)).toBeLessThan(0.2);
    }
    writeFileSync(join(dir, "not.wav"), "RIFF");
    expect(await wavPeak(join(dir, "not.wav"))).toBeUndefined();
  });

  test("another sound's peak comes from the decoder; without one, or when it fails, there is none", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "map.mp3"), "bytes");
    const path = join(dir, "map.mp3");
    const said = "[Parsed_volumedetect_0 @ 0x1] max_volume: -91.0 dB";
    expect(await decodedPeak(path, decoder(dir, said))).toBe(-91);
    expect(await decodedPeak(path, decoder(dir, said, 1))).toBeUndefined();
    expect(await decodedPeak(path, decoder(dir, "no stream"))).toBeUndefined();
    expect(await decodedPeak(path, null)).toBeUndefined();
  });

  test("refuses every silent sound by name, and never a clip's sound track", async () => {
    const dir = tempDir();
    for (const name of ["map.mp3", "endless.mp3", "good.mp3", "take.mp4"])
      writeFileSync(join(dir, name), "bytes");
    const paths = ["map.mp3", "good.mp3", "endless.mp3", "take.mp4"].map((n) => join(dir, n));
    const probes = await checkTakes(paths);
    const quiet = decoder(dir, "max_volume: -91.0 dB");
    const error = await refuseSilence(paths, probes, quiet).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Exit);
    expect((error as Exit).code).toBe(2);
    expect((error as Exit).message).toBe(
      [
        "map.mp3 is silent: nothing in it is louder than -91.0 dB.",
        "good.mp3 is silent: nothing in it is louder than -91.0 dB.",
        "endless.mp3 is silent: nothing in it is louder than -91.0 dB.",
        "Render them again and play them before you send them.",
      ].join("\n"),
    );
    // A clip goes through though its decoder reads silence, and a sound at the line is heard.
    await refuseSilence(paths.slice(3), probes.slice(3), quiet);
    await refuseSilence(paths, probes, decoder(dir, `max_volume: ${SILENT_DB}.0 dB`));
  });

  test("an ask, a quick ask and an fyi with a silent WAV are refused before anything goes up", async () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "hush.wav"), wav(hush));
    writeFileSync(join(cwd, "faint.wav"), wav(tone(-75)));
    writeFileSync(join(cwd, "soft.wav"), wav(tone(-40)));
    for (const [args, said] of [
      [
        ["ask", "Which?", "soft.wav", "hush.wav", "--options", "--thing", "t"],
        "hush.wav is silent: every sample in it is zero.\nRender it again and play it before you send it.",
      ],
      [
        ["ask", "Ok?", "faint.wav", "--quick"],
        "faint.wav is silent: nothing in it is louder than -74.7 dB.\nRender it again and play it before you send it.",
      ],
      [["fyi", "Done", "hush.wav"], "hush.wav is silent: every sample in it is zero."],
    ] as const) {
      const client = askClient();
      const h = harness(client, { cwd });
      expect(await h.run([...args])).toBe(2);
      expect(sent(client)).toEqual([]);
      expect(h.err()).toContain(said);
      expect(h.err()).not.toContain("soft.wav");
    }
    const client = askClient();
    const h = harness(client, { cwd });
    expect(await h.run(["ask", "Soft?", "soft.wav", "--choice", "Y", "--thing", "s"])).toBe(0);
    expect(sent(client).map((c) => c.method)).toEqual(["putBlob", "ask"]);
  });
});
