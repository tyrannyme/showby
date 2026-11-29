// The short code a person types to sign in (D1), and the name a new device
// gives itself. Pure, so it is tested without a browser.
import { CODE_ALPHABET, normalizeCode } from "@showby/protocol";

/** A code is eight characters, shown as two groups of four. */
export const CODE_LENGTH = 8;

export interface TypedCode {
  /** The characters of the alphabet, upper case, at most CODE_LENGTH. */
  code: string;
  /** Characters a code never holds (0, O, 1, I, L), each once, in the order typed. */
  refused: string;
  /** More than a code's worth of characters was given, as when something else was pasted. */
  tooLong: boolean;
}

/**
 * What a person typed or pasted, read as a code: any case, with or without
 * the dash or spaces. Look-alikes the alphabet leaves out are not guessed at,
 * since both of each pair (0 and O, 1, I and L) are left out; they are
 * reported so the page can say so.
 */
export function readCode(text: string): TypedCode {
  let code = "";
  let refused = "";
  let count = 0;
  for (const char of normalizeCode(text)) {
    if (CODE_ALPHABET.includes(char)) {
      count++;
      if (code.length < CODE_LENGTH) code += char;
    } else if (!refused.includes(char)) {
      refused += char;
    }
  }
  return { code, refused, tooLong: count > CODE_LENGTH };
}

/** "ABCDEFGH" as "ABCD-EFGH"; a part as typed so far. */
export function formatCode(code: string): string {
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** True when the code is whole and nothing else came with it: send it. */
export function isWholeCode(typed: TypedCode): boolean {
  return typed.code.length === CODE_LENGTH && !typed.tooLong && typed.refused === "";
}

/** What to say about what was typed, before it is sent; null when nothing needs saying. */
export function codeHint(typed: TypedCode): string | null {
  if (typed.refused) {
    return "Codes never use 0, O, 1, I or L. Check the code on the other device.";
  }
  if (typed.tooLong) return "A code is 8 characters, such as K7MW-3QXP.";
  return null;
}
