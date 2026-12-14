import { expect, test } from "bun:test";
import { fetchesWhole, WHOLE_CLIP_BYTES } from "./whole-clip.ts";

test("a clip up to 40 MB is fetched whole; a bigger one, or anything else, streams", () => {
  expect(fetchesWhole({ kind: "clip", size: 11.6e6 })).toBe(true);
  expect(fetchesWhole({ kind: "clip", size: WHOLE_CLIP_BYTES })).toBe(true);
  expect(fetchesWhole({ kind: "clip", size: WHOLE_CLIP_BYTES + 1 })).toBe(false);
  expect(fetchesWhole({ kind: "clip", size: 0 })).toBe(false);
  expect(fetchesWhole({ kind: "sound", size: 1e6 })).toBe(false);
});
