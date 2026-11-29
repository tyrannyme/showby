// The empty queue's backdrop (T3): the person's picture, shown only when
// nothing waits. Set it from a file, show what is set, or remove it.
import { statSync } from "node:fs";
import {
  BACKDROP_ANCHORS,
  BACKDROP_LIMITS,
  BACKDROP_MAX_BYTES,
  type Backdrop,
  builtinTokens,
  EMPTY_HEADLINE,
  EMPTY_LINE,
  type EmptyPage,
  parseColour,
  type Rgba,
  safeScrim,
  type ShowbyClient,
} from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect, isShowbyError } from "../session.ts";
import { checkFiles, uploadFiles } from "./ask.ts";

export const BACKDROP_HELP = [
  "A backdrop is a picture for the empty queue: it fills the page only when nothing waits for the",
  'person, behind the words "Nothing waits for you." and their last answers. The moment an ask',
  "arrives it is gone, so a take is always judged against the neutral room. It is the person's",
  'choice, so it needs a token with the "answer" scope, such as the person\'s own.',
  "Choosing a file is enough: it covers the area from the centre, small pixel art is drawn with",
  "crisp pixels, and the page darkens (or, in a light theme, lightens) the picture under the words",
  "just enough for them to read at 4.5:1.",
].join("\n");

const SCHEMES = ["dark", "light", "both"] as const;

function oneOf<T extends string>(what: string, value: string | undefined, options: readonly T[]) {
  if (value === undefined) return undefined;
  const found = options.find((each) => each === value);
  if (!found) {
    throw new Exit(EXIT.error, `--${what} is one of ${options.join(", ")}; "${value}" is not.`);
  }
  return found;
}

/** The scrim that keeps the words readable over any picture in both built-in rooms. */
const rgba = (value: string) => parseColour(value).rgba as Rgba;

export function anyPictureScrim(): number {
  return Math.max(
    ...(["dark", "light"] as const).map((scheme) => {
      const tokens = builtinTokens(scheme);
      return safeScrim(rgba(tokens.foreground!), rgba(tokens.stage!));
    }),
  );
}

/** Refuse before uploading anything when this token is not the person's. */
async function requireAnswer(client: ShowbyClient) {
  const me = await client.me();
  if (me.scopes.includes("answer")) return;
  throw new Exit(EXIT.refused, refusedWords());
}

function refusedWords(): string {
  return [
    "The backdrop is the person's choice, and this token may only ask.",
    "Ask the person which picture they would like, then they can run: showby backdrop set <file>",
    "or choose one on the page, in Settings, under Empty queue.",
  ].join("\n");
}

function forbidden(error: unknown): never {
  if (isShowbyError(error) && error.code === "forbidden")
    throw new Exit(EXIT.refused, refusedWords());
  throw error;
}

function describeBackdrop(picture: Backdrop): string {
  const scrim = picture.scrim === null ? "auto" : picture.scrim.toFixed(2);
  const kb = Math.ceil(picture.size / 1024);
  return `${picture.mime}, ${kb} KB · fit ${picture.fit} · anchor ${picture.anchor} · pixels ${picture.pixels} · scrim ${scrim}`;
}

function printPage(ctx: Context, page: EmptyPage) {
  line(ctx.stdout, `dark   ${page.dark ? describeBackdrop(page.dark) : "none"}`);
  line(
    ctx.stdout,
    `light  ${page.light ? describeBackdrop(page.light) : page.dark ? "uses the dark picture" : "none"}`,
  );
  line(ctx.stdout, `words  ${page.headline ?? EMPTY_HEADLINE} / ${page.line ?? EMPTY_LINE}`);
  line(ctx.stdout, "It shows only when nothing waits.");
}

/** showby backdrop set <file> | show | clear */
export async function backdrop(argv: string[], ctx: Context): Promise<number> {
  const [verb, ...rest] = argv;
  const { values, positionals } = parse("backdrop", rest, {
    scheme: { type: "string" },
    fit: { type: "string" },
    anchor: { type: "string" },
    pixels: { type: "string" },
    scrim: { type: "string" },
    json: { type: "boolean" },
  });
  const scheme = oneOf("scheme", values.scheme, SCHEMES) ?? "both";

  if (verb === "show") {
    const { client } = await connect(ctx);
    const page = await client.emptyPage();
    if (values.json) json(ctx.stdout, page);
    else printPage(ctx, page);
    return EXIT.done;
  }

  if (verb === "clear") {
    const { client } = await connect(ctx);
    const page = await client.clearBackdrop({ scheme }).catch(forbidden);
    if (values.json) json(ctx.stdout, page);
    else {
      const which = scheme === "both" ? "the backdrop" : `the ${scheme} backdrop`;
      line(ctx.stdout, `removed ${which}; the empty queue shows the plain room`);
    }
    return EXIT.done;
  }

  if (verb !== "set") {
    throw new Exit(
      EXIT.error,
      'showby backdrop is one of set, show or clear, such as: showby backdrop set dusk.png. Run "showby backdrop --help".',
    );
  }

  let scrim: number | undefined;
  if (values.scrim !== undefined) {
    scrim = Number(values.scrim);
    if (values.scrim.trim() === "" || !(scrim >= 0 && scrim <= 1)) {
      throw new Exit(
        EXIT.error,
        `--scrim is a number from 0 to 1, such as 0.5; "${values.scrim}" is not.`,
      );
    }
  }
  const options = {
    scheme,
    fit: oneOf("fit", values.fit, ["cover", "contain"] as const),
    anchor: oneOf("anchor", values.anchor, BACKDROP_ANCHORS),
    pixels: oneOf("pixels", values.pixels, ["crisp", "smooth", "auto"] as const),
    scrim,
  };
  const [name, ...extra] = positionals;
  if (extra.length > 0) {
    throw new Exit(EXIT.error, "showby backdrop set takes one picture file.");
  }
  const { client } = await connect(ctx);
  await requireAnswer(client);
  let blob: string | undefined;
  if (name) {
    const [path] = checkFiles(ctx.cwd, [name]);
    const size = statSync(path!).size;
    if (size > BACKDROP_MAX_BYTES) {
      throw new Exit(
        EXIT.refused,
        `${name} is ${(size / 1024 / 1024).toFixed(1)} MB. ${BACKDROP_LIMITS}`,
      );
    }
    const [uploaded] = await uploadFiles(client, [path!]);
    blob = uploaded!.input.blob;
  } else if (
    Object.values({ ...options, scheme: undefined }).every((value) => value === undefined)
  ) {
    throw new Exit(
      EXIT.error,
      "showby backdrop set needs a picture file, such as: showby backdrop set dusk.png\nWithout a file it changes the options of the current one, such as: showby backdrop set --scrim 0.6",
    );
  }
  const page = await client.setBackdrop({ ...options, blob }).catch(forbidden);
  if (values.json) {
    json(ctx.stdout, page);
    return EXIT.done;
  }
  const target = scheme === "light" ? page.light : page.dark;
  const where =
    scheme === "both" ? "for the empty queue" : `for the empty queue in the ${scheme} scheme`;
  line(ctx.stdout, `${name ? `set ${name} as the backdrop` : "changed the backdrop"} ${where}`);
  if (target) line(ctx.stdout, describeBackdrop(target));
  line(
    ctx.stdout,
    "It shows only when nothing waits; an ask in front always gets the neutral room.",
  );
  const safe = anyPictureScrim();
  if (scrim !== undefined && scrim < safe) {
    line(
      ctx.stderr,
      `Below ${safe.toFixed(2)}, the words can be hard to read over light parts of a picture (under 4.5:1). Settings on the page shows how they read over this one; leave out --scrim to let the page choose.`,
    );
  }
  return EXIT.done;
}
