// The theme command: list the tokens, start a theme from the built-in values,
// check it, add it, switch to it, preview it, show it and remove it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import {
  BUILTIN_THEMES,
  BUILTIN_THEME_IDS,
  THEME_TOKENS,
  Theme,
  builtinTokens,
  contrastWarnings,
  themeProblems,
  type Scheme,
  type Settings,
  type ShowbyClient,
} from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context, type Out } from "../context.ts";
import { connect, isShowbyError } from "../session.ts";

/** What `showby theme --help` says first: the recipe and the rules that make a theme work. */
export const THEME_HELP = [
  "A theme sets the page's colours, its two font families, the corner radius and the spacing unit.",
  "It never changes the layout. To make one:",
  "",
  "  1. showby theme new calm-light --scheme light     writes calm-light.json at the built-in values",
  "  2. edit the values in calm-light.json             showby theme tokens says what each one colours",
  "  3. showby theme add calm-light.json && showby theme use calm-light",
  "",
  "A theme is for one scheme. For a light and a dark look, make two themes with two ids and use both.",
  "Keep one accent: the accent token is the only place for a brand colour, and accent-foreground is",
  "the text on it. Keep the greys close to neutral, and leave space as it is unless asked.",
  'End a font list with the fonts the page ships, so it looks right on every device: "Inter Variable",',
  'sans-serif for type-ui and "JetBrains Mono Variable", monospace for type-mono. A platform font',
  "such as -apple-system shows only on that platform.",
  "add refuses names that are not tokens, and warns when text would be hard to read: fix the warnings.",
  "",
  "Then show the person, since neither of you may be looking at the page:",
  "  showby theme preview calm-light      writes calm-light-preview.html",
  '  showby ask "Keep the Calm light theme?" calm-light-preview.html --thing theme \\',
  '    --choice Keep --choice Adjust --choice "Go back"',
  "Go back with: showby theme use room (dark) or showby theme use paper (light).",
  "",
  "A backdrop for the empty queue is a separate thing from a theme: showby backdrop set <file>,",
  'run by the person or with the person\'s token. Asked for "a nice background", ask the person',
  "which picture to use rather than choosing art for them, unless they named or gave the file.",
  "The full guide: https://showby.tyranny.me/themes.md",
].join("\n");

const VERBS = ["tokens", "new", "check", "add", "use", "list", "show", "preview", "remove"];

function zodMessage(error: unknown): string {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  if (!issues) return error instanceof Error ? error.message : String(error);
  return issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ");
}

function scheme(value: string | undefined, why: string): Scheme {
  if (value === "light" || value === "dark") return value;
  throw new Exit(EXIT.error, `${why} needs --scheme light or --scheme dark.`);
}

/** Custom properties declared under :root, without the leading "--". */
export function cssTokens(css: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const block of clean.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const decl of (block[1] ?? "").split(";")) {
      const match = /^\s*--([A-Za-z0-9_-]+)\s*:\s*([\s\S]+?)\s*$/.exec(decl);
      if (match?.[1] && match[2]) tokens[match[1]] = match[2];
    }
  }
  return tokens;
}

/** A theme read from a JSON file as `theme new` writes it, or from a CSS file. */
export function themeFromFile(path: string, schemeFlag?: string): Theme {
  if (!existsSync(path)) {
    throw new Exit(
      EXIT.error,
      `There is no file ${path}. Start one with: showby theme new <id> --scheme light|dark`,
    );
  }
  const text = readFileSync(path, "utf8");
  if (extname(path).toLowerCase() === ".json") {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Exit(EXIT.error, `${path} is not valid JSON: ${(error as Error).message}`);
    }
    if (
      raw &&
      typeof raw === "object" &&
      "tokens" in raw &&
      raw.tokens &&
      typeof raw.tokens === "object"
    ) {
      // "--background" and "background" mean the same token.
      raw = {
        ...raw,
        tokens: Object.fromEntries(
          Object.entries(raw.tokens).map(([name, value]) => [name.replace(/^--/, ""), value]),
        ),
      };
    }
    const parsed = Theme.safeParse(raw);
    if (!parsed.success) {
      throw new Exit(
        EXIT.error,
        `${path} is not a usable theme: ${zodMessage(parsed.error)}\nA theme file is JSON with "id", "name", "scheme" ("light" or "dark") and "tokens"; showby theme new writes one.`,
      );
    }
    return parsed.data;
  }
  const chosen = scheme(schemeFlag, "A CSS theme");
  const name = basename(path, extname(path));
  const themeId = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const tokens = cssTokens(text);
  if (Object.keys(tokens).length === 0) {
    throw new Exit(
      EXIT.error,
      `${path} declares no custom properties under :root, such as :root { --background: #111; }.`,
    );
  }
  const parsed = Theme.safeParse({ id: themeId, name, scheme: chosen, tokens });
  if (!parsed.success)
    throw new Exit(EXIT.error, `${path} does not make a usable theme: ${zodMessage(parsed.error)}`);
  return parsed.data;
}

/** Refuses a theme that cannot work, one line per problem, with exit code 2. */
function refuseProblems(made: Theme): void {
  const reserved = BUILTIN_THEMES.some((each) => each.id === made.id);
  const problems = themeProblems(made.tokens);
  if (reserved) {
    problems.unshift(`"${made.id}" is a built-in theme's id. Give your theme another id.`);
  }
  if (problems.length === 0) return;
  throw new Exit(
    EXIT.refused,
    [
      `Theme ${made.id} cannot be added:`,
      ...problems.map((problem) => `  ${problem}`),
      "See every token, what it colours and its built-in values with: showby theme tokens",
    ].join("\n"),
  );
}

function printWarnings(out: Out, made: Theme): number {
  const warnings = contrastWarnings(made.scheme, made.tokens);
  if (warnings.length === 0) return 0;
  line(
    out,
    `Warning: ${warnings.length === 1 ? "one pair" : `${warnings.length} pairs`} may be hard to read:`,
  );
  for (const warning of warnings) line(out, `  ${warning}`);
  return warnings.length;
}

/** Adding, choosing and removing themes needs the admin scope; say so plainly. */
async function asAdmin<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isShowbyError(error) || error.code !== "forbidden") throw error;
    throw new Exit(
      EXIT.refused,
      `showby theme ${what} changes the person's page, so it needs a token with the "admin" scope, such as the person's own. Ask the person to run it, or to give you such a token.`,
    );
  }
}

/** Every theme the page can use: the built-ins first, then the person's. */
async function allThemes(client: ShowbyClient): Promise<Theme[]> {
  const { themes } = await client.listThemes();
  const builtins: Theme[] = BUILTIN_THEMES.map((each) => ({
    id: each.id,
    name: each.name,
    scheme: each.scheme,
    tokens: builtinTokens(each.scheme),
    builtin: true,
  }));
  return [...builtins, ...themes];
}

function findTheme(themes: Theme[], themeId: string | undefined, verb: string): Theme {
  if (!themeId)
    throw new Exit(
      EXIT.error,
      `showby theme ${verb} needs a theme id, such as: showby theme ${verb} room`,
    );
  const found = themes.find((each) => each.id === themeId);
  if (!found) {
    throw new Exit(
      EXIT.error,
      `There is no theme "${themeId}". The themes are: ${themes.map((each) => each.id).join(", ")}.`,
    );
  }
  return found;
}

function whenShown(settings: Settings["theme"], chosen: Scheme): string {
  if (settings.follow === "system") {
    return `The page changes at once wherever it is open, and shows it whenever the system is in ${chosen} mode.`;
  }
  if (settings.follow === chosen) return "The page changes at once wherever it is open.";
  return `The page is set to stay ${settings.follow}, so this shows only after the person sets it to follow the system or ${chosen} in Settings.`;
}

/** A small HTML page that shows a theme's tokens as the page would use them. */
export function previewPage(made: Theme): string {
  const tokens = { ...builtinTokens(made.scheme), ...made.tokens };
  const vars = Object.entries(tokens)
    .map(([name, value]) => `--${name}: ${value};`)
    .join(" ");
  const swatches = THEME_TOKENS.filter((token) => token.kind === "colour")
    .map(
      (token) =>
        `<div class="sw"><span style="background: var(--${token.name})"></span><code>${token.name}</code><small>${tokens[token.name]}</small></div>`,
    )
    .join("");
  const name = made.name.replace(/[<>&"]/g, "");
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title>
<style>
:root { ${vars} color-scheme: ${made.scheme}; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--background); color: var(--foreground); font: 15px/1.45 var(--type-ui); }
header { background: var(--surface); border-bottom: 1px solid var(--line); padding: calc(var(--space) * 3) calc(var(--space) * 5); display: flex; justify-content: space-between; }
main { padding: calc(var(--space) * 6) calc(var(--space) * 5); max-width: 760px; margin: 0 auto; }
.mono { font-family: var(--type-mono); color: var(--dim); font-size: 12px; }
.card { border: 1px solid var(--line); border-radius: calc(var(--radius) * 1.4); overflow: hidden; }
.stage { background: var(--stage); height: 160px; display: grid; place-items: center; color: var(--dim); }
.body { padding: calc(var(--space) * 4); display: grid; gap: calc(var(--space) * 3); }
.choices { display: flex; gap: calc(var(--space) * 2); flex-wrap: wrap; }
button { font: inherit; color: var(--foreground); background: var(--raised); border: 1px solid var(--line); border-radius: var(--radius); padding: calc(var(--space) * 2) calc(var(--space) * 3); display: inline-flex; gap: calc(var(--space) * 2); align-items: center; }
kbd { font-family: var(--type-mono); font-size: 12px; background: var(--accent); color: var(--accent-foreground); border-radius: calc(var(--radius) * 0.6); padding: 0 calc(var(--space) * 1.5); }
.danger { color: var(--danger); } .ok { color: var(--ok); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: calc(var(--space) * 3); margin-top: calc(var(--space) * 8); }
.sw { display: grid; gap: 2px; } .sw span { height: 40px; border-radius: var(--radius); border: 1px solid var(--line); }
.sw small { color: var(--dim); font-family: var(--type-mono); font-size: 11px; }
</style></head>
<body>
<header><strong>${name}</strong><span class="mono">${made.id} · ${made.scheme}</span></header>
<main>
<div class="card">
<div class="stage">the take</div>
<div class="body">
<div><strong>Which cover reads best at thumbnail size?</strong><div class="mono">project · lane · 2 min ago · 60 s</div></div>
<div class="choices"><button><kbd>1</kbd>Option A</button><button><kbd>2</kbd>Option B</button><button><kbd>3</kbd>Neither</button></div>
<div><span class="ok">answered</span> · <span class="danger">returned</span> · <span style="color: var(--dim)">secondary text</span></div>
</div>
</div>
<div class="grid">${swatches}</div>
</main>
</body></html>
`;
}

const SCHEME_FLAGS = {
  scheme: { type: "string" },
  name: { type: "string" },
  out: { type: "string" },
  json: { type: "boolean" },
} as const;

export async function theme(argv: string[], ctx: Context): Promise<number> {
  const [verb, ...rest] = argv;
  if (!verb || !VERBS.includes(verb)) {
    throw new Exit(
      EXIT.error,
      `showby theme needs one of: ${VERBS.join(", ")}. Run "showby theme --help" for the recipe.`,
    );
  }
  const { values, positionals } = parse("theme", rest, SCHEME_FLAGS);

  if (verb === "tokens") {
    if (values.json) {
      json(ctx.stdout, { tokens: THEME_TOKENS });
      return EXIT.done;
    }
    line(
      ctx.stdout,
      "Every token a theme may set (without the leading --). A theme may set only some;",
    );
    line(
      ctx.stdout,
      "the rest come from the built-in theme of its scheme: room (dark) or paper (light).",
    );
    for (const token of THEME_TOKENS) {
      line(ctx.stdout);
      line(ctx.stdout, `${token.name}  (${token.kind})  ${token.about}`);
      if (token.room === token.paper) line(ctx.stdout, `  room and paper: ${token.room}`);
      else line(ctx.stdout, `  room: ${token.room}   paper: ${token.paper}`);
    }
    line(ctx.stdout);
    line(
      ctx.stdout,
      "Colours: hex, rgb(), hsl(), oklch(), oklab() or a common name. Lengths: a number and a unit, such as 0.5rem.",
    );
    line(
      ctx.stdout,
      'Font families: a CSS font list. End it with the shipped font and a generic family, such as "Inter Variable", sans-serif.',
    );
    return EXIT.done;
  }

  if (verb === "new") {
    const themeId = positionals[0];
    if (!themeId) {
      throw new Exit(
        EXIT.error,
        "showby theme new needs an id, such as: showby theme new calm --scheme light",
      );
    }
    const chosen = scheme(values.scheme, "showby theme new");
    const parsed = Theme.safeParse({
      id: themeId,
      name: values.name ?? themeId.charAt(0).toUpperCase() + themeId.slice(1).replace(/-/g, " "),
      scheme: chosen,
      tokens: builtinTokens(chosen),
    });
    if (!parsed.success) {
      throw new Exit(
        EXIT.error,
        `"${themeId}" cannot be a theme id: use lower-case letters, digits and "-", such as calm-light.`,
      );
    }
    if (BUILTIN_THEMES.some((each) => each.id === themeId)) {
      throw new Exit(EXIT.error, `"${themeId}" is a built-in theme's id. Choose another id.`);
    }
    const text = `${JSON.stringify(parsed.data, null, 2)}\n`;
    const target = positionals[1] ?? values.out ?? `${themeId}.json`;
    if (target === "-") {
      ctx.stdout.write(text);
      return EXIT.done;
    }
    const path = resolve(ctx.cwd, target);
    if (existsSync(path))
      throw new Exit(EXIT.error, `${target} already exists. Edit it, or name another file.`);
    writeFileSync(path, text);
    line(
      ctx.stdout,
      `Wrote ${target}: theme ${themeId} for the ${chosen} scheme, every token at ${BUILTIN_THEME_IDS[chosen]}'s value.`,
    );
    line(ctx.stdout, "Next: change the values you want (see showby theme tokens), then:");
    line(ctx.stdout, `  showby theme add ${target} && showby theme use ${themeId}`);
    return EXIT.done;
  }

  if (verb === "check" || verb === "add" || (verb === "preview" && positionals[0]?.includes("."))) {
    const file = positionals[0];
    if (!file) throw new Exit(EXIT.error, `showby theme ${verb} needs a .json or .css file.`);
    const made = themeFromFile(resolve(ctx.cwd, file), values.scheme);
    refuseProblems(made);
    if (verb === "preview") return writePreview(made, values.out, ctx);
    const set = Object.keys(made.tokens).length;
    const fallback = THEME_TOKENS.length - set;
    if (verb === "check") {
      line(
        ctx.stdout,
        `${file} is a usable ${made.scheme} theme, ${made.id}: ${set} of ${THEME_TOKENS.length} tokens set${fallback ? `, the rest from ${BUILTIN_THEME_IDS[made.scheme]}` : ""}.`,
      );
      printWarnings(ctx.stdout, made);
      return EXIT.done;
    }
    const { client } = await connect(ctx);
    const existed = (await client.listThemes()).themes.some((each) => each.id === made.id);
    let saved: Theme;
    try {
      saved = await asAdmin("add", () => client.putTheme(made));
    } catch (error) {
      if (isShowbyError(error) && error.code === "invalid")
        throw new Exit(EXIT.refused, error.message);
      throw error;
    }
    if (values.json) {
      json(ctx.stdout, saved);
      return EXIT.done;
    }
    line(ctx.stdout, `${existed ? "Replaced" : "Added"} theme ${saved.id} (${saved.scheme}).`);
    printWarnings(ctx.stdout, saved);
    const settings = await client.getSettings();
    if (settings.theme[saved.scheme] === saved.id) {
      line(ctx.stdout, "It is already in use, so the page has changed.");
    } else {
      line(ctx.stdout, `Switch the page to it with: showby theme use ${saved.id}`);
    }
    return EXIT.done;
  }

  const { client } = await connect(ctx);
  const themes = await allThemes(client);

  if (verb === "list") {
    const settings = await client.getSettings();
    if (values.json) {
      json(ctx.stdout, { themes, using: settings.theme });
      return EXIT.done;
    }
    for (const each of themes) {
      const using = settings.theme[each.scheme] === each.id ? `  (in use for ${each.scheme})` : "";
      const builtin = each.builtin ? "  built-in" : "";
      line(ctx.stdout, `${each.id}  ${each.scheme}  ${each.name}${builtin}${using}`);
    }
    return EXIT.done;
  }

  const chosen = findTheme(themes, positionals[0], verb);

  if (verb === "show") {
    if (values.json) {
      json(ctx.stdout, chosen);
      return EXIT.done;
    }
    const base = builtinTokens(chosen.scheme);
    line(
      ctx.stdout,
      `${chosen.id}  ${chosen.scheme}  ${chosen.name}${chosen.builtin ? "  built-in" : ""}`,
    );
    for (const token of THEME_TOKENS) {
      const own = chosen.tokens[token.name];
      const from = own === undefined ? `  (from ${BUILTIN_THEME_IDS[chosen.scheme]})` : "";
      line(ctx.stdout, `  ${token.name}: ${own ?? base[token.name]}${from}`);
    }
    const unknown = Object.keys(chosen.tokens).filter(
      (name) => !THEME_TOKENS.some((t) => t.name === name),
    );
    if (unknown.length) line(ctx.stdout, `  ignored, not theme tokens: ${unknown.join(", ")}`);
    return EXIT.done;
  }

  if (verb === "preview") return writePreview(chosen, values.out, ctx);

  const settings = await client.getSettings();

  if (verb === "use") {
    await asAdmin("use", () =>
      client.putSettings({ theme: { ...settings.theme, [chosen.scheme]: chosen.id } }),
    );
    line(
      ctx.stdout,
      `Using ${chosen.id} for the ${chosen.scheme} scheme. ${whenShown(settings.theme, chosen.scheme)}`,
    );
    if (!chosen.builtin) {
      line(ctx.stdout, `Go back with: showby theme use ${BUILTIN_THEME_IDS[chosen.scheme]}`);
      line(
        ctx.stdout,
        `To show the person: showby theme preview ${chosen.id}, then ask about the page it writes.`,
      );
    }
    return EXIT.done;
  }

  // remove
  if (chosen.builtin) throw new Exit(EXIT.error, `${chosen.id} is built in and cannot be removed.`);
  if (settings.theme[chosen.scheme] === chosen.id) {
    const back = BUILTIN_THEME_IDS[chosen.scheme];
    await asAdmin("remove", () =>
      client.putSettings({ theme: { ...settings.theme, [chosen.scheme]: back } }),
    );
    line(ctx.stdout, `${chosen.id} was in use, so the ${chosen.scheme} scheme is back to ${back}.`);
  }
  await asAdmin("remove", () => client.deleteTheme({ id: chosen.id }));
  line(ctx.stdout, `Removed theme ${chosen.id}.`);
  return EXIT.done;
}

function writePreview(made: Theme, out: string | undefined, ctx: Context): number {
  const target = out ?? `${made.id}-preview.html`;
  if (target === "-") {
    ctx.stdout.write(previewPage(made));
    return EXIT.done;
  }
  writeFileSync(resolve(ctx.cwd, target), previewPage(made));
  line(ctx.stdout, `Wrote ${target}, a page that shows ${made.id} as the queue would use it.`);
  line(
    ctx.stdout,
    `Ask the person about it: showby ask "Keep the ${made.name} theme?" ${target} --thing theme --choice Keep --choice Adjust --choice "Go back"`,
  );
  return EXIT.done;
}
