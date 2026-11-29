import { expect, test } from "bun:test";
import { peaks } from "./waveform.ts";

test("R1: a waveform holds each slice's loudest and quietest sample", () => {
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
