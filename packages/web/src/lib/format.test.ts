import { expect, test } from "bun:test";
import { relative } from "./format.ts";

test("history labels UTC when a timestamp becomes an absolute date", () => {
  const now = Date.parse("2026-12-11T02:10:00Z");
  expect(relative("2026-12-11T01:10:00Z", now)).toBe("1 h ago");
  expect(relative("2026-12-10T02:10:00Z", now)).toBe("2026-12-10 02:10 UTC");
  expect(relative("2026-12-09T00:10:00-03:00", now)).toBe("2026-12-09 03:10 UTC");
});
