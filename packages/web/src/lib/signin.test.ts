import { describe, expect, test } from "bun:test";
import { CODE_ALPHABET } from "@showby/protocol";
import { codeHint, CODE_LENGTH, formatCode, isWholeCode, readCode } from "./signin.ts";

describe("the short code a person types", () => {
  test("D1: a code is read with or without its dash, spaces and in any case", () => {
    for (const typed of [
      "K7MW-3QXP",
      "k7mw-3qxp",
      "K7MW3QXP",
      " k7mw 3qxp ",
      "K7MW–3QXP",
      "k7mw.3qxp",
    ]) {
      const read = readCode(typed);
      expect(read.code).toBe("K7MW3QXP");
      expect(isWholeCode(read)).toBe(true);
    }
  });

  test("D1: every character of the server's alphabet is taken as it is", () => {
    const all = readCode(CODE_ALPHABET.toLowerCase());
    expect(all.code).toBe(CODE_ALPHABET.slice(0, CODE_LENGTH));
    expect(all.refused).toBe("");
    expect(all.tooLong).toBe(true);
  });

  test("D1: the look-alikes the alphabet leaves out are refused with a line, never guessed", () => {
    for (const lookAlike of ["0", "O", "o", "1", "I", "i", "L", "l"]) {
      expect(CODE_ALPHABET.includes(lookAlike.toUpperCase())).toBe(false);
      const read = readCode(`K7MW-3QX${lookAlike}`);
      expect(read.code).toBe("K7MW3QX");
      expect(read.refused).toBe(lookAlike.toUpperCase());
      expect(isWholeCode(read)).toBe(false);
      expect(codeHint(read)).toBe(
        "Codes never use 0, O, 1, I or L. Check the code on the other device.",
      );
    }
  });

  test("D1: a code is sent only when whole: eight characters and nothing else", () => {
    expect(isWholeCode(readCode("K7MW-3QX"))).toBe(false);
    expect(isWholeCode(readCode("K7MW-3QXP-A"))).toBe(false);
    expect(codeHint(readCode("K7MW-3QXP-A"))).toBe("A code is 8 characters, such as K7MW-3QXP.");
    expect(codeHint(readCode("K7MW-3"))).toBeNull();
  });

  test("D1: a code is shown as two groups of four as it is typed", () => {
    expect(formatCode("K7M")).toBe("K7M");
    expect(formatCode("K7MW")).toBe("K7MW");
    expect(formatCode("K7MW3")).toBe("K7MW-3");
    expect(formatCode("K7MW3QXP")).toBe("K7MW-3QXP");
  });
});
