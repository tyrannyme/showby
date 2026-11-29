// Admin commands: tokens, plugins, themes.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { PluginManifest, Scope, Theme } from "@showby/protocol";
import { id, parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect } from "../session.ts";
import { count } from "../print.ts";
import { uploadFiles } from "./ask.ts";
import { madeByWords, others, pluginsOffLine } from "./devices.ts";

function sub(command: string, argv: string[], verbs: string[]): [string, string[]] {
  const [verb, ...rest] = argv;
  if (!verb || !verbs.includes(verb)) {
    throw new Exit(
      EXIT.error,
      `showby ${command} needs one of: ${verbs.join(", ")}. Run "showby ${command} --help" for more.`,
    );
  }
  return [verb, rest];
}

function zodMessage(error: unknown): string {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  if (!issues) return error instanceof Error ? error.message : String(error);
  return issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ");
}

export async function token(argv: string[], ctx: Context): Promise<number> {
  const [verb, rest] = sub("token", argv, ["new", "list", "revoke"]);
  if (verb === "new") {
    const { values, positionals } = parse("token", rest, {
      scope: { type: "string", multiple: true },
      project: { type: "string" },
      lane: { type: "string" },
      json: { type: "boolean" },
    });
    const name = positionals[0];
    const scopes = values.scope ?? [];
    if (!name || scopes.length === 0) {
      throw new Exit(
        EXIT.error,
        "showby token new needs a name and at least one --scope, such as: showby token new agent --scope ask --project game",
      );
    }
    for (const scope of scopes) {
      if (!Scope.safeParse(scope).success) {
        throw new Exit(EXIT.error, `"${scope}" is not a scope. Use ${Scope.options.join(", ")}.`);
      }
    }
    const { client } = await connect(ctx);
    const made = await client.createToken({
      name,
      scopes: scopes as Scope[],
      project: values.project,
      lane: values.lane,
    });
    if (values.json) json(ctx.stdout, made);
    else {
      line(ctx.stdout, made.secret);
      line(
        ctx.stderr,
        `Token ${made.token.id} "${made.token.name}" made. The secret above is shown once; store it now.`,
      );
    }
    return EXIT.done;
  }
  if (verb === "list") {
    const { values } = parse("token", rest, { json: { type: "boolean" } });
    const { client } = await connect(ctx);
    const { tokens } = await client.listTokens();
    if (values.json) json(ctx.stdout, { tokens });
    else if (tokens.length === 0) {
      line(
        ctx.stdout,
        "no tokens yet; make one with: showby token new NAME --scope ask --scope watch",
      );
    } else {
      for (const t of tokens) {
        const project = t.project ? `  project ${t.project}` : "";
        const lane = t.lane ? `  lane ${t.lane}` : "";
        const below = t.descendants ? `  (${t.descendants} more end with it)` : "";
        line(
          ctx.stdout,
          `${String(t.id).padStart(4)}  ${t.name}  ${t.scopes.join(",")}${project}${lane}  ${madeByWords(t.madeBy)}${below}`,
        );
      }
    }
    return EXIT.done;
  }
  const { positionals } = parse("token", rest, {});
  const tokenId = id("token revoke", positionals[0], "a token id");
  const { client } = await connect(ctx);
  const { revoked, ended, pluginsOff } = await client.revokeToken({ id: tokenId });
  line(
    ctx.stdout,
    revoked
      ? `revoked token ${tokenId}${others(ended, "came from it")}`
      : `token ${tokenId} was already revoked`,
  );
  const off = pluginsOffLine(pluginsOff);
  if (off) line(ctx.stdout, off);
  return EXIT.done;
}

/** Every file under a folder, as forward-slash paths, skipping hidden ones. */
function walk(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).toSorted()) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(root, path));
    else out.push(relative(root, path).split(sep).join("/"));
  }
  return out;
}

export async function plugin(argv: string[], ctx: Context): Promise<number> {
  const [verb, rest] = sub("plugin", argv, ["add", "list", "enable", "disable", "remove"]);
  const { values, positionals } = parse("plugin", rest, {
    enable: { type: "boolean" },
    json: { type: "boolean" },
  });
  if (verb === "add") {
    if (!positionals[0])
      throw new Exit(EXIT.error, "showby plugin add needs a folder holding showby.json.");
    const dir = resolve(ctx.cwd, positionals[0]);
    let manifest: PluginManifest;
    try {
      manifest = PluginManifest.parse(JSON.parse(readFileSync(join(dir, "showby.json"), "utf8")));
    } catch (error) {
      throw new Exit(
        EXIT.error,
        `${join(dir, "showby.json")} is not a usable plugin manifest: ${zodMessage(error)}`,
      );
    }
    const paths = walk(dir).filter((path) => path !== "showby.json");
    const { client } = await connect(ctx);
    const uploaded = await uploadFiles(
      client,
      paths.map((path) => join(dir, ...path.split("/"))),
    );
    const files = uploaded.map((file, i) => ({
      path: paths[i] as string,
      blob: file.input.blob,
      mime: file.input.mime,
    }));
    let installed = await client.putPlugin({ manifest, files });
    if (values.enable && !installed.enabled) {
      installed = await client.setPluginEnabled({ id: manifest.id, enabled: true });
    }
    if (values.json) json(ctx.stdout, installed);
    else {
      const what = `plugin ${manifest.id} ${manifest.version} (${count(files.length, "file")})`;
      line(
        ctx.stdout,
        installed.enabled
          ? `installed ${what}; it is on`
          : `installed ${what}; it is off until you turn it on, once you have read it: showby plugin enable ${manifest.id}`,
      );
    }
    return EXIT.done;
  }
  const { client } = await connect(ctx);
  if (verb === "list") {
    const { plugins } = await client.listPlugins();
    if (values.json) json(ctx.stdout, { plugins });
    else if (plugins.length === 0) line(ctx.stdout, "no plugins installed");
    else {
      for (const p of plugins) {
        const state = p.enabled ? "on" : "off";
        const by = p.madeBy ? `  ${madeByWords(p.madeBy).replace("made by", "by")}` : "";
        line(
          ctx.stdout,
          `${p.manifest.id}  ${p.manifest.version}  ${state}  ${p.manifest.name}${by}`,
        );
      }
    }
    return EXIT.done;
  }
  const pluginId = positionals[0];
  if (!pluginId)
    throw new Exit(
      EXIT.error,
      `showby plugin ${verb} needs a plugin id; see "showby plugin list".`,
    );
  if (verb === "remove") {
    const { deleted } = await client.deletePlugin({ id: pluginId });
    line(ctx.stdout, deleted ? `removed plugin ${pluginId}` : `there is no plugin ${pluginId}`);
    return EXIT.done;
  }
  const done = await client.setPluginEnabled({ id: pluginId, enabled: verb === "enable" });
  line(ctx.stdout, `plugin ${done.manifest.id} is ${done.enabled ? "on" : "off"}`);
  return EXIT.done;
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

export function themeFromFile(path: string, scheme?: string): Theme {
  const text = readFileSync(path, "utf8");
  if (extname(path).toLowerCase() === ".json") {
    const parsed = Theme.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new Exit(EXIT.error, `${path} is not a usable theme: ${zodMessage(parsed.error)}`);
    return parsed.data;
  }
  if (scheme !== "light" && scheme !== "dark") {
    throw new Exit(EXIT.error, "A CSS theme needs --scheme light or --scheme dark.");
  }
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
  const parsed = Theme.safeParse({ id: themeId, name, scheme, tokens });
  if (!parsed.success)
    throw new Exit(EXIT.error, `${path} does not make a usable theme: ${zodMessage(parsed.error)}`);
  return parsed.data;
}

export async function theme(argv: string[], ctx: Context): Promise<number> {
  const [verb, rest] = sub("theme", argv, ["add", "list", "use"]);
  const { values, positionals } = parse("theme", rest, {
    scheme: { type: "string" },
    json: { type: "boolean" },
  });
  if (verb === "add") {
    if (!positionals[0]) throw new Exit(EXIT.error, "showby theme add needs a .json or .css file.");
    const made = themeFromFile(resolve(ctx.cwd, positionals[0]), values.scheme);
    const { client } = await connect(ctx);
    const saved = await client.putTheme(made);
    if (values.json) json(ctx.stdout, saved);
    else
      line(
        ctx.stdout,
        `added theme ${saved.id} (${saved.scheme}); use it with: showby theme use ${saved.id}`,
      );
    return EXIT.done;
  }
  const { client } = await connect(ctx);
  const { themes } = await client.listThemes();
  if (verb === "list") {
    const settings = await client.getSettings();
    if (values.json) json(ctx.stdout, { themes, using: settings.theme });
    else if (themes.length === 0) line(ctx.stdout, "no themes");
    else {
      for (const t of themes) {
        const using = settings.theme[t.scheme] === t.id ? "  (in use)" : "";
        line(ctx.stdout, `${t.id}  ${t.scheme}  ${t.name}${using}`);
      }
    }
    return EXIT.done;
  }
  const chosen = themes.find((t) => t.id === positionals[0]);
  if (!chosen) {
    throw new Exit(
      EXIT.error,
      `There is no theme "${positionals[0] ?? ""}". See "showby theme list".`,
    );
  }
  const settings = await client.getSettings();
  await client.putSettings({ theme: { ...settings.theme, [chosen.scheme]: chosen.id } });
  line(ctx.stdout, `using ${chosen.id} for the ${chosen.scheme} scheme`);
  return EXIT.done;
}
