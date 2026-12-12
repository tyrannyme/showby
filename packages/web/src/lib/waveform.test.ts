import { expect, test } from "bun:test";
import {
  drawsWaveform,
  loadWaveform,
  peaks,
  WAVEFORM_MAX_BYTES,
  WAVEFORM_MAX_SECONDS,
} from "./waveform.ts";

test("a waveform holds each slice's loudest and quietest sample", () => {
  const left = new Float32Array([0, 0.5, -0.25, 0, 1, -1, 0.125, 0]);
  const right = new Float32Array([0, -0.75, 0, 0, 0, 0, 0, 0.25]);
  expect(peaks([left, right], 4)).toEqual([
    { min: -0.75, max: 0.5 },
    { min: -0.25, max: 0 },
    { min: -1, max: 1 },
    { min: 0, max: 0.25 },
  ]);
  expect(peaks([], 10)).toEqual([]);
});

test("a waveform is drawn for a sound up to ten minutes long, or 16 MB when its length is not known", () => {
  expect(drawsWaveform({ size: 5_000_000, duration: 180 })).toBe(true);
  // A long WAV is large but short: its length decides.
  expect(drawsWaveform({ size: 60_000_000, duration: 300 })).toBe(true);
  expect(drawsWaveform({ size: 2_000_000, duration: WAVEFORM_MAX_SECONDS + 1 })).toBe(false);
  expect(drawsWaveform({ size: WAVEFORM_MAX_BYTES })).toBe(true);
  expect(drawsWaveform({ size: WAVEFORM_MAX_BYTES + 1 })).toBe(false);
});

for (const when of ["loadedmetadata", "durationchange", "before decoding"]) {
  test(`a long duration learned ${when} prevents waveform decoding without a server response`, async () => {
    const audio = Object.assign(new EventTarget(), { duration: Number.NaN });
    const response = Promise.withResolvers<Response>();
    let fetching: AbortSignal | null | undefined;
    let decoded = false;
    const pending = loadWaveform(
      "/sound",
      audio,
      new AbortController().signal,
      async () => {
        decoded = true;
        throw new Error("Unexpected decode");
      },
      (_url, init) => {
        fetching = init?.signal;
        return response.promise;
      },
    );
    expect(fetching?.aborted).toBe(false);
    audio.duration = WAVEFORM_MAX_SECONDS + 1;
    if (when !== "before decoding") audio.dispatchEvent(new Event(when));
    const cancelledImmediately = fetching?.aborted;
    response.resolve(new Response("late bytes"));
    await expect(pending).resolves.toBeNull();
    if (when !== "before decoding") expect(cancelledImmediately).toBe(true);
    expect(decoded).toBe(false);
  });
}
