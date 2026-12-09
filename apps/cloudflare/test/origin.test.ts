import { describe, expect, test } from "bun:test";
import { sameOrigin } from "../src/origin.ts";

const live = (headers: Record<string, string>) =>
  new Request("https://showby.example/api/live", { headers });

describe("the live socket's origin check", () => {
  test("only the page's own origin, or no browser at all, may open it", () => {
    {
      // the page's own origin, or no browser at all, may open it
      expect(sameOrigin(live({ Origin: "https://showby.example" }))).toBe(true);
      expect(sameOrigin(live({}))).toBe(true);
    }
    {
      // another site may not, nor a page with an opaque origin
      expect(sameOrigin(live({ Origin: "https://evil.example" }))).toBe(false);
      expect(sameOrigin(live({ Origin: "https://showby.example.evil.example" }))).toBe(false);
      expect(sameOrigin(live({ Origin: "null" }))).toBe(false);
    }
  });
});
