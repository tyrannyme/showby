import { expect, test } from "bun:test";
import { heard, recognitionClass, withSpoken } from "./dictation.ts";

const results = (...parts: string[]) =>
  parts.map((transcript, i) => ({ isFinal: i < parts.length - 1, 0: { transcript } }));

test("heard words join across results, and Android's repeated words replace rather than add", () => {
  expect(heard(results("ship the", " blue one", " today"))).toBe("ship the blue one today");
  expect(heard(results("ship the", "ship the blue one", "ship the blue one today"))).toBe(
    "ship the blue one today",
  );
  expect(heard(results())).toBe("");
});

test("speech goes after what was already in the field, within its length", () => {
  expect(withSpoken("Yes, ", "and the logo")).toBe("Yes, and the logo");
  expect(withSpoken("", "the logo")).toBe("the logo");
  expect(withSpoken("Kept", "")).toBe("Kept");
  expect(withSpoken("ab", "cd", 4)).toBe("ab c");
});

test("the mic is offered only where the browser can recognise speech", () => {
  expect(recognitionClass({})).toBeUndefined();
  expect(recognitionClass({ webkitSpeechRecognition: Object })).toBe(Object as never);
});
