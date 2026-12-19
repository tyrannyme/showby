// The theme token list is the one source; these hold it to the page's CSS and
// check the refusals and the colour maths built on it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONTRAST_PAIRS,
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
  const room = { ...shared, ...declared(css, (s) => s.endsWith(':root[data-scheme="dark"]')) };
  const paper = { ...shared, ...declared(css, (s) => s.endsWith(':root[data-scheme="light"]')) };

  test("the token list is the one styles.css and the page use, each with its values, kind and purpose", () => {
    {
      const names = THEME_TOKENS.map((t) => t.name).toSorted();
      expect(Object.keys(room).toSorted()).toEqual(names);
      expect(Object.keys(paper).toSorted()).toEqual(names);
    }
    expect(builtinTokens("dark")).toEqual(room);
    expect(builtinTokens("light")).toEqual(paper);
    {
      const page = readFileSync(join(web, "src", "lib", "themes.ts"), "utf8");
      const list = /THEME_TOKENS = \[([\s\S]*?)\]/.exec(page)?.[1] ?? "";
      const names = [...list.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
      expect(names).toEqual(THEME_TOKENS.map((t) => t.name));
    }
    for (const token of THEME_TOKENS) {
      expect(token.about.length).toBeGreaterThan(5);
      expect(["colour", "font family", "length"]).toContain(token.kind);
    }
  });
});

describe("refusals", () => {
  test("unknown tokens, wrong values and old character rules are refused; real and partial themes pass", () => {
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
    expect(themeProblems({ accent: "Inter" })[0]).toStartWith('"accent" is a colour, but "Inter"');
    expect(themeProblems({ radius: "large" })[0]).toStartWith('"radius" is a length');
    expect(themeProblems({ radius: "12" })).toHaveLength(1);
    expect(themeProblems({ background: "" })).toHaveLength(1);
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
    expect(themeProblems({ "Bad Name": "red" })).toHaveLength(1);
    expect(themeProblems({ background: "red; display: none" })[0]).toContain('";"');
  });
});

describe("colour maths", () => {
  test("colours compute to sRGB and contrast is WCAG's", () => {
    {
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
    }
    expect(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5);
    expect(contrastRatio([119, 119, 119, 1], [255, 255, 255, 1])).toBeCloseTo(4.48, 2);
  });

  test("a negative or large hue wraps, and a malformed function is not a colour", () => {
    for (const [value, expected] of [
      ["hsl(-120 100% 50%)", [0, 0, 255, 1]],
      ["hsl(600 100% 50%)", [0, 0, 255, 1]],
      ["hsl(-0.5turn 100% 50%)", [0, 255, 255, 1]],
    ] as const) {
      expect(parseColour(value).rgba?.map(Math.round)).toEqual([...expected]);
    }
    for (const bad of [
      "rgb(1 2 3 4 5 6)",
      "rgb(1, 2, 3, 0.5, 9)",
      "rgb(1 2 3 / 0.5 9)",
      "rgb(1 2 3 /)",
      "hsl(10 50% 50% 1 1)",
      "oklch(0.5 0.1 30 / 1 / 1)",
      "color(nonsense)",
      "color(srgb 1 0)",
      "color(rainbow 1 0 0)",
      "hwb(junk)",
      "hwb(10 20% 30% 40%)",
      "lab(50% 0)",
      "lab(50%, 0, 0)",
      "lch(50% 30 blue)",
      "light-dark(red)",
      "light-dark(red, nonsense)",
      "color-mix(red, blue)",
      "color-mix(in srgb, red, nonsense)",
    ]) {
      expect([bad, parseColour(bad).recognised]).toEqual([bad, false]);
    }
    for (const good of [
      "rgba(1, 2, 3, 0.5)",
      "color(display-p3 1 0.5 0 / 50%)",
      "hwb(120deg 10% 20%)",
      "lch(50% 30 120 / 0.5)",
      "lab(50% none 20)",
      "light-dark(#fff, rgb(0, 0, 0))",
      "color-mix(in oklch longer hue, red 30%, 70% blue)",
    ]) {
      expect([good, parseColour(good).recognised]).toEqual([good, true]);
    }
  });

  test("the built-in themes pass their own check, and a low or uncomputable pair is named", () => {
    expect(contrastWarnings("dark", {})).toEqual([]);
    expect(contrastWarnings("light", {})).toEqual([]);
    {
      const warnings = contrastWarnings("light", { dim: "#bbbbbb", accent: "lab(50% 0 0)" });
      expect(warnings.some((w) => w.startsWith("dim on background") && w.includes(":1"))).toBe(
        true,
      );
      expect(
        warnings.some((w) => w.startsWith("Could not check accent-foreground on accent")),
      ).toBe(true);
      expect(themeContrast("dark", {}).every((r) => r.ratio !== undefined)).toBe(true);
    }
  });

  test("both built-in themes clear every pair the page draws, with a margin", () => {
    for (const scheme of ["dark", "light"] as const) {
      const results = themeContrast(scheme, {});
      expect(results).toHaveLength(CONTRAST_PAIRS.length);
      for (const result of results) {
        expect({
          pair: `${scheme}: ${result.text} on ${result.on}`,
          ok: result.ratio! >= result.least + 0.1,
        }).toEqual({
          pair: `${scheme}: ${result.text} on ${result.on}`,
          ok: true,
        });
      }
    }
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
    test(`${file} prints the token table from the list`, () => {
      const text = readFileSync(join(import.meta.dir, "..", "..", "..", file), "utf8");
      const found = rows(text);
      const at = found.indexOf(table[0]!);
      expect(at).toBeGreaterThan(-1);
      expect(found.slice(at, at + table.length)).toEqual(table);
    });
  }

  test("the worked examples in docs/themes.md are themes that add cleanly", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "themes.md"), "utf8");
    const examples = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!));
    expect(examples.map((each) => each.scheme).toSorted()).toEqual(["dark", "light"]);
    for (const example of examples) {
      expect(themeProblems(example.tokens)).toEqual([]);
      expect(contrastWarnings(example.scheme, example.tokens)).toEqual([]);
    }
  });
});
