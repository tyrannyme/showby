import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS, type Theme } from "@showby/protocol";
import {
  activeTheme,
  applyTheme,
  guessScheme,
  parseThemeText,
  themeId,
  themeProperties,
  type ThemeRoot,
} from "./themes.ts";

function fakeRoot() {
  const values = new Map<string, string>();
  const root: ThemeRoot & { values: Map<string, string> } = {
    values,
    dataset: {},
    style: {
      setProperty: (name, value) => void values.set(name, value),
      removeProperty: (name) => {
        values.delete(name);
        return "";
      },
    },
  };
  return root;
}

const dusk: Theme = {
  id: "dusk",
  name: "Dusk",
  scheme: "dark",
  tokens: { background: "#101014", accent: "#5fb3ff", glow: "pink", "--radius": "0" },
};

describe("themes", () => {
  test("T2: unknown tokens are ignored and unsafe values dropped", () => {
    expect(
      themeProperties({ background: "#000", glow: "1", foreground: "red; color: blue" }),
    ).toEqual({ "--background": "#000" });
  });

  test("T1: a custom theme sets its tokens; missing ones fall back to its scheme", () => {
    const root = fakeRoot();
    applyTheme(root, dusk);
    expect(root.dataset.scheme).toBe("dark");
    expect(root.values.get("--background")).toBe("#101014");
    expect(root.values.get("--radius")).toBe("0");
    expect(root.values.has("--glow")).toBe(false);
    // Left unset, so the built-in dark theme's value in the stylesheet applies.
    expect(root.values.has("--foreground")).toBe(false);
  });

  test("T1: switching to a built-in theme clears the custom tokens", () => {
    const root = fakeRoot();
    applyTheme(root, dusk);
    applyTheme(root, { id: "paper", name: "Paper", scheme: "light", tokens: {}, builtin: true });
    expect(root.dataset.scheme).toBe("light");
    expect(root.values.size).toBe(0);
  });

  test("T1: the active theme follows the setting and the system", () => {
    const settings = { ...DEFAULT_SETTINGS.theme, dark: "dusk" };
    expect(activeTheme(settings, [dusk], true).id).toBe("dusk");
    expect(activeTheme(settings, [dusk], false).id).toBe("paper");
    expect(activeTheme({ ...settings, follow: "light" }, [dusk], true).id).toBe("paper");
    // A theme that no longer exists falls back to the built-in one.
    expect(activeTheme({ ...settings, dark: "gone" }, [dusk], true).id).toBe("room");
  });

  test("T1: a pasted theme can be JSON or CSS custom properties", () => {
    expect(parseThemeText(JSON.stringify(dusk)).tokens.accent).toBe("#5fb3ff");
    expect(parseThemeText(JSON.stringify(dusk)).scheme).toBe("dark");
    expect(parseThemeText('{"background":"#fff"}').tokens).toEqual({ background: "#fff" });
    expect(
      parseThemeText(":root {\n  --background: #fafafa; /* paper */\n  --accent: #c00;\n}").tokens,
    ).toEqual({ background: "#fafafa", accent: "#c00" });
  });

  test("a scheme and an id can be guessed", () => {
    expect(guessScheme({ background: "#fafafa" })).toBe("light");
    expect(guessScheme({ background: "#111" })).toBe("dark");
    expect(themeId("My Night Theme!")).toBe("my-night-theme");
  });
});
