// showby theme: the recipe an agent follows to give the page a new look.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, THEME_TOKENS, type Settings, type Theme } from "@showby/protocol";
import { fakeClient, harness, tempDir } from "./helpers.ts";

function server() {
  let settings: Settings = structuredClone(DEFAULT_SETTINGS);
  const themes = new Map<string, Theme>();
  const client = fakeClient({
    listThemes: () => ({ themes: [...themes.values()] }),
    putTheme: (theme: Theme) => (themes.set(theme.id, theme), theme),
    deleteTheme: ({ id }: { id: string }) => ({ deleted: themes.delete(id) }),
    getSettings: () => settings,
    putSettings: (change: Partial<Settings>) => (settings = { ...settings, ...change }),
  });
  return { client, themes, settings: () => settings };
}

function themeFile(dir: string, tokens: Record<string, string>, id = "calm"): string {
  const path = join(dir, `${id}.json`);
  writeFileSync(path, JSON.stringify({ id, name: "Calm", scheme: "light", tokens }));
  return path;
}

describe("showby theme", () => {
  test("T1: --help leads with the recipe: new, edit, add then use", async () => {
    const h = harness(server().client);
    expect(await h.run(["theme", "--help"])).toBe(0);
    const help = h.out();
    const newAt = help.indexOf("showby theme new");
    expect(newAt).toBeGreaterThan(-1);
    expect(newAt).toBeLessThan(help.indexOf("showby theme add"));
    expect(help.indexOf("showby theme add")).toBeLessThan(help.indexOf("Usage:"));
    expect(help).toContain("showby theme use room");
  });

  test("T1: tokens lists every token with its kind and both built-in values", async () => {
    const h = harness(server().client);
    expect(await h.run(["theme", "tokens"])).toBe(0);
    for (const token of THEME_TOKENS) expect(h.out()).toContain(`${token.name}  (${token.kind})`);
    expect(h.out()).toContain("room: #181818   paper: #ededed");
    const j = harness(server().client);
    await j.run(["theme", "tokens", "--json"]);
    expect(JSON.parse(j.out()).tokens).toEqual(THEME_TOKENS);
  });

  test("T1: new writes a complete theme at the scheme's built-in values", async () => {
    const dir = tempDir();
    const h = harness(server().client, { cwd: dir });
    expect(await h.run(["theme", "new", "calm-dark", "--scheme", "dark"])).toBe(0);
    const made = JSON.parse(readFileSync(join(dir, "calm-dark.json"), "utf8"));
    expect(made).toMatchObject({ id: "calm-dark", name: "Calm dark", scheme: "dark" });
    expect(Object.keys(made.tokens)).toEqual(THEME_TOKENS.map((t) => t.name));
    expect(made.tokens.background).toBe("#181818");
    expect(await h.run(["theme", "new", "calm-dark", "--scheme", "dark"])).toBe(1);
    const out = harness(server().client);
    expect(await out.run(["theme", "new", "x", "--scheme", "light", "-"])).toBe(0);
    expect(JSON.parse(out.out()).tokens.background).toBe("#ededed");
    expect(await out.run(["theme", "new", "room", "--scheme", "dark", "-"])).toBe(1);
  });

  test("T2: add refuses unknown tokens and wrong values, one line each, with exit 2", async () => {
    const s = server();
    const dir = tempDir();
    const h = harness(s.client, { cwd: dir });
    const file = themeFile(dir, { border: "#ccc", accent: "Inter", background: "#fff" });
    expect(await h.run(["theme", "add", file])).toBe(2);
    expect(h.err()).toContain('"border" is not a theme token. Did you mean "line"?');
    expect(h.err()).toContain('"accent" is a colour, but "Inter" will not work');
    expect(h.err()).not.toContain('"background"');
    expect(s.themes.size).toBe(0);
  });

  test("T2: check validates without adding and warns about hard-to-read pairs", async () => {
    const s = server();
    const dir = tempDir();
    const h = harness(s.client, { cwd: dir });
    expect(await h.run(["theme", "check", themeFile(dir, { dim: "#dddddd" })])).toBe(0);
    expect(h.out()).toContain("1 of 15 tokens set, the rest from paper");
    expect(h.out()).toMatch(
      /dim on background \(secondary text on the page\) has a contrast of [\d.]+:1/,
    );
    expect(s.client.calls).toEqual([]);
  });

  test("T1: add then use switches the theme's scheme and says what comes next", async () => {
    const s = server();
    const dir = tempDir();
    const h = harness(s.client, { cwd: dir });
    expect(await h.run(["theme", "add", themeFile(dir, { "--accent": "#0071e3" })])).toBe(0);
    expect(s.themes.get("calm")?.tokens).toEqual({ accent: "#0071e3" });
    expect(h.out()).toContain("Switch the page to it with: showby theme use calm");
    expect(await h.run(["theme", "use", "calm"])).toBe(0);
    expect(s.settings().theme).toEqual({ follow: "system", light: "calm", dark: "room" });
    expect(h.out()).toContain("Using calm for the light scheme. The page changes at once");
    expect(h.out()).toContain("Go back with: showby theme use paper");
  });

  test("T1: the built-in themes can be used, shown and listed, but not removed", async () => {
    const s = server();
    const h = harness(s.client);
    await h.run(["theme", "list"]);
    expect(h.out()).toContain("room  dark  Room  built-in  (in use for dark)");
    expect(await h.run(["theme", "show", "paper"])).toBe(0);
    expect(h.out()).toContain("  background: #ededed");
    expect(await h.run(["theme", "remove", "room"])).toBe(1);
  });

  test("T1: removing the theme in use puts its scheme back to the built-in one", async () => {
    const s = server();
    const dir = tempDir();
    const h = harness(s.client, { cwd: dir });
    await h.run(["theme", "add", themeFile(dir, { accent: "#0071e3" })]);
    await h.run(["theme", "use", "calm"]);
    expect(await h.run(["theme", "remove", "calm"])).toBe(0);
    expect(s.settings().theme.light).toBe("paper");
    expect(s.themes.size).toBe(0);
  });

  test("T1: preview writes a page with the theme's tokens and the ask to make", async () => {
    const s = server();
    const dir = tempDir();
    const h = harness(s.client, { cwd: dir });
    expect(await h.run(["theme", "preview", themeFile(dir, { accent: "#0071e3" })])).toBe(0);
    const page = readFileSync(join(dir, "calm-preview.html"), "utf8");
    expect(page).toContain("--accent: #0071e3;");
    expect(page).toContain("--background: #ededed;");
    expect(h.out()).toContain('showby ask "Keep the Calm theme?" calm-preview.html');
  });
});
