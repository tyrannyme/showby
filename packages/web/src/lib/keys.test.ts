import { describe, expect, test } from "bun:test";
import { actionFor, choiceKey, choiceName, type KeyContext } from "./keys.ts";

const queue: KeyContext = { choices: 3, files: 2, inText: false, mode: "queue" };
const typing: KeyContext = { ...queue, inText: true };
const review: KeyContext = { choices: 3, files: 2, inText: false, mode: "review" };

describe("the keyboard map", () => {
  test("R4: letters pick the choices the ask has, and no others", () => {
    expect(actionFor({ key: "a" }, queue)).toEqual({ type: "choice", index: 0 });
    expect(actionFor({ key: "C" }, queue)).toEqual({ type: "choice", index: 2 });
    expect(actionFor({ key: "d" }, queue)).toBeNull();
    expect(choiceKey(1)).toBe("B");
  });

  test("R4: none, not now and the text line each have a key", () => {
    expect(actionFor({ key: "0" }, queue)).toEqual({ type: "none" });
    expect(actionFor({ key: "Backspace" }, queue)).toEqual({ type: "notNow" });
    expect(actionFor({ key: "/" }, queue)).toEqual({ type: "text" });
  });

  test("J4: the projects list has a key on every page, but not while typing", () => {
    expect(actionFor({ key: "-" }, queue)).toEqual({ type: "projects" });
    expect(actionFor({ key: "-" }, review)).toEqual({ type: "projects" });
    expect(actionFor({ key: "-" }, typing)).toBeNull();
  });

  test("R4: transport, file and layout keys", () => {
    expect(actionFor({ key: " " }, queue)).toEqual({ type: "playPause" });
    expect(actionFor({ key: "ArrowLeft" }, queue)).toEqual({ type: "seek", by: -1 });
    expect(actionFor({ key: "ArrowRight", shiftKey: true }, queue)).toEqual({
      type: "seek",
      by: 5,
    });
    expect(actionFor({ key: "." }, queue)).toEqual({ type: "step", frames: 1 });
    expect(actionFor({ key: "2" }, queue)).toEqual({ type: "file", index: 1 });
    expect(actionFor({ key: "3" }, queue)).toBeNull();
    expect(actionFor({ key: "\\" }, queue)).toEqual({ type: "layout" });
    expect(actionFor({ key: "\\" }, { ...queue, files: 1 })).toBeNull();
    expect(actionFor({ key: "]" }, queue)).toEqual({ type: "move", by: 1 });
    expect(actionFor({ key: "=" }, queue)).toEqual({ type: "zoom" });
    expect(actionFor({ key: ";" }, queue)).toEqual({ type: "loop" });
    expect(actionFor({ key: ">", shiftKey: true }, queue)).toEqual({ type: "rate", by: 1 });
  });

  test("R4: while typing, keys type, except Enter, Escape and Alt with a letter", () => {
    expect(actionFor({ key: "a" }, typing)).toBeNull();
    expect(actionFor({ key: " " }, typing)).toBeNull();
    expect(actionFor({ key: "0" }, typing)).toBeNull();
    expect(actionFor({ key: "Enter" }, typing)).toEqual({ type: "submitText" });
    expect(actionFor({ key: "Escape" }, typing)).toEqual({ type: "blur" });
    expect(actionFor({ key: "å", code: "KeyA", altKey: true }, typing)).toEqual({
      type: "choice",
      index: 0,
    });
    expect(actionFor({ key: "º", code: "Digit0", altKey: true }, typing)).toEqual({
      type: "none",
    });
  });

  test("browser shortcuts are left alone", () => {
    expect(actionFor({ key: "a", ctrlKey: true }, queue)).toBeNull();
    expect(actionFor({ key: "r", metaKey: true }, review)).toBeNull();
  });

  test("S4: the second look releases, rewords and returns by key", () => {
    expect(actionFor({ key: "r" }, review)).toEqual({ type: "release" });
    expect(actionFor({ key: "e" }, review)).toEqual({ type: "reword" });
    expect(actionFor({ key: "x" }, review)).toEqual({ type: "return" });
    expect(actionFor({ key: "a" }, review)).toBeNull();
    expect(actionFor({ key: "0" }, review)).toBeNull();
  });
});

describe("choice names", () => {
  test("R1: a label that only repeats its letter gives way to the file's name", () => {
    const ask = {
      choices: [{ label: "A", file: 0 }, { label: "Soft", file: 1 }, { label: "C" }],
      files: [{ name: "a.webm" }, { name: "b.webm" }],
    };
    expect(choiceName(ask, 0)).toBe("a.webm");
    expect(choiceName(ask, 1)).toBe("Soft");
    expect(choiceName(ask, 2)).toBe("C");
  });
});
