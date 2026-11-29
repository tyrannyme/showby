// Admin commands: tokens and plugins. Themes are in theme.ts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { PluginManifest, Scope } from "@showby/protocol";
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
