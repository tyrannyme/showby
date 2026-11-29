// The theme token list is the one source; these hold it to the page's CSS and
// check the refusals and the colour maths built on it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  THEME_TOKENS,
  builtinTokens,
  contrastRatio,
  contrastWarnings,
  nearestToken,
  parseColour,
  themeContrast,
  themeProblems,
  themeTokenTable,
} from "../src/index.ts";

const web = join(import.meta.dir, "..", "..", "web");

/** The custom properties of every rule in `css` whose selector matches. */
function declared(css: string, selector: (text: string) => boolean): Record<string, string> {
  const found: Record<string, string> = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const rule of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selector(rule[1]!.split(";").pop()!.trim())) continue;
    for (const decl of rule[2]!.split(";")) {
      const match = /^\s*--([a-z0-9-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
      if (match) found[match[1]!] = match[2]!.replace(/\s+/g, " ");
    }
  }
  return found;
}

describe("the token list", () => {
  const css = readFileSync(join(web, "src", "styles.css"), "utf8");
  // The built-in themes: the shared :root rule that sets the type, and the two schemes.
  const plainRoot = declared(css, (s) => s === ":root");
  const shared = Object.fromEntries(
    Object.entries(plainRoot).filter(([, value]) => !value.startsWith("var(")),
  );
  delete shared["deck-bottom"];
  const room = { ...shared, ...declared(css, (s) => s.includes('[data-scheme="dark"]')) };
  const paper = { ...shared, ...declared(css, (s) => s.includes('[data-scheme="light"]')) };

  test("T1: names exactly the tokens the built-in themes in styles.css define", () => {
    const names = THEME_TOKENS.map((t) => t.name).toSorted();
    expect(Object.keys(room).toSorted()).toEqual(names);
    expect(Object.keys(paper).toSorted()).toEqual(names);
  });

  test("T1: gives each token its value in room and in paper", () => {
    expect(builtinTokens("dark")).toEqual(room);
    expect(builtinTokens("light")).toEqual(paper);
  });

  test("T1: is the list the page applies", () => {
    const page = readFileSync(join(web, "src", "lib", "themes.ts"), "utf8");
    const list = /THEME_TOKENS = \[([\s\S]*?)\]/.exec(page)?.[1] ?? "";
    const names = [...list.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(THEME_TOKENS.map((t) => t.name));
  });

  test("T1: every token says what it does and is of a known kind", () => {
    for (const token of THEME_TOKENS) {
      expect(token.about.length).toBeGreaterThan(5);
      expect(["colour", "font family", "length"]).toContain(token.kind);
    }
  });
});

describe("refusals", () => {
  test("T2: an unknown token is named, with the nearest real one", () => {
    expect(themeProblems({ border: "#ccc" })).toEqual([
      '"border" is not a theme token. Did you mean "line"?',
    ]);
    expect(nearestToken("muted-foreground")).toBe("dim");
    expect(nearestToken("font-sans")).toBe("type-ui");
    expect(nearestToken("font-mono")).toBe("type-mono");
    expect(nearestToken("backgrond")).toBe("background");
    expect(nearestToken("--accent")).toBe("accent");
    expect(nearestToken("zzzzzzzz")).toBeUndefined();
    expect(themeProblems({ zzzzzzzz: "1" })[0]).toContain("A theme sets only these: background");
  });

  test("T2: a value of the wrong kind is refused", () => {
    expect(themeProblems({ accent: "Inter" })[0]).toStartWith('"accent" is a colour, but "Inter"');
    expect(themeProblems({ radius: "large" })[0]).toStartWith('"radius" is a length');
    expect(themeProblems({ radius: "12" })).toHaveLength(1);
    expect(themeProblems({ background: "" })).toHaveLength(1);
  });

  test("T2: real values pass, and a theme may set only some tokens", () => {
    expect(
      themeProblems({
        background: "#fff",
        foreground: "rgb(29 29 31)",
        surface: "rgba(0, 0, 0, 0.5)",
        raised: "hsl(0 0% 98%)",
        line: "oklch(0.9 0 0)",
        stage: "oklab(0.5 0 0)",
        dim: "grey",
        accent: "color-mix(in srgb, blue 80%, white)",
        "type-ui": '-apple-system, BlinkMacSystemFont, "Inter Variable", sans-serif',
        radius: "0.75rem",
        space: "4px",
      }),
    ).toEqual([]);
    expect(themeProblems({ radius: "0" })).toEqual([]);
    expect(themeProblems({})).toEqual([]);
  });

  test("T2: the old character rules still hold", () => {
    expect(themeProblems({ "Bad Name": "red" })).toHaveLength(1);
    expect(themeProblems({ background: "red; display: none" })[0]).toContain('";"');
  });
});

describe("colour maths", () => {
  test("hex, rgb, hsl, oklch and names compute to sRGB", () => {
    expect(parseColour("#fff").rgba).toEqual([255, 255, 255, 1]);
    expect(parseColour("#00000080").rgba?.[3]).toBeCloseTo(0.5, 2);
    expect(parseColour("rgb(10, 20, 30)").rgba).toEqual([10, 20, 30, 1]);
    expect(parseColour("rgb(100% 0% 0% / 50%)").rgba).toEqual([255, 0, 0, 0.5]);
    const blue = parseColour("hsl(240 100% 50%)").rgba!;
    expect(blue.map(Math.round)).toEqual([0, 0, 255, 1]);
    expect(parseColour("hsla(120, 100%, 25%, 1)").rgba!.map(Math.round)).toEqual([0, 128, 0, 1]);
    const white = parseColour("oklch(1 0 0)").rgba!;
    expect(white.map(Math.round)).toEqual([255, 255, 255, 1]);
    expect(parseColour("navy").rgba).toEqual([0, 0, 128, 1]);
    expect(parseColour("lab(50% 0 0)")).toEqual({ recognised: true });
    expect(parseColour("16px").recognised).toBe(false);
  });

  test("contrast is WCAG's", () => {
    expect(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5);
    expect(contrastRatio([119, 119, 119, 1], [255, 255, 255, 1])).toBeCloseTo(4.48, 2);
  });

  test("the built-in themes pass their own check", () => {
    expect(contrastWarnings("dark", {})).toEqual([]);
    expect(contrastWarnings("light", {})).toEqual([]);
  });

  test("a low pair is named with its ratio, and an uncomputable one is said so", () => {
    const warnings = contrastWarnings("light", { dim: "#bbbbbb", accent: "lab(50% 0 0)" });
    expect(warnings.some((w) => w.startsWith("dim on background") && w.includes(":1"))).toBe(true);
    expect(warnings.some((w) => w.startsWith("Could not check accent-foreground on accent"))).toBe(
      true,
    );
    expect(themeContrast("dark", {}).every((r) => r.ratio !== undefined)).toBe(true);
  });
});

describe("the docs", () => {
  /** Table rows with the padding a formatter adds taken out. */
  const rows = (markdown: string) =>
    markdown
      .split("\n")
      .filter((each) => each.startsWith("|"))
      .map((each) =>
        each
          .split("|")
          .map((cell) => cell.trim().replace(/^-+$/, "-"))
          .join("|"),
      );
  const table = rows(themeTokenTable());

  for (const file of ["docs/themes.md", "packages/web/THEMES.md"]) {
    test(`T1: ${file} prints the token table from the list`, () => {
      const text = readFileSync(join(import.meta.dir, "..", "..", "..", file), "utf8");
      const found = rows(text);
      const at = found.indexOf(table[0]!);
      expect(at).toBeGreaterThan(-1);
      expect(found.slice(at, at + table.length)).toEqual(table);
    });
  }

  test("T1: the worked examples in docs/themes.md are themes that add cleanly", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "themes.md"), "utf8");
    const examples = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
    expect(examples.map((each) => each.scheme).toSorted()).toEqual(["dark", "light"]);
    for (const example of examples) {
      expect(themeProblems(example.tokens)).toEqual([]);
      expect(contrastWarnings(example.scheme, example.tokens)).toEqual([]);
    }
  });
});
