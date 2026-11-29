// try: a first ask with nothing to hand. Draws three small pictures, asks about them
// through the normal ask path, and says where to answer and how the answer comes back.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "../args.ts";
import { resolveWhere, stateDir } from "../config.ts";
import { EXIT, json, line, type Context } from "../context.ts";
import { finishWait } from "./letters.ts";
import { optionLabels, submitAsk } from "./ask.ts";
import { maybeHintIcon } from "./icon.ts";

export const TRY_THING = "showby-try";
export const TRY_QUESTION = "Which kind of work should your agents show you here first?";
const TRY_NOTE =
  "A sample ask made by showby try. Pick one, and the answer goes back to the agent that asked.";

const W = 800;
const H = 500;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** A card in the page's neutral greys, with a caption under the drawing. */
function card(title: string, caption: string, accent: string, drawing: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#18181b"/>`,
    `<rect x="40" y="40" width="${W - 80}" height="320" rx="14" fill="#232326"/>`,
    drawing,
    `<rect x="40" y="398" width="10" height="56" rx="3" fill="${accent}"/>`,
    `<text x="68" y="424" font-family="${FONT}" font-size="30" font-weight="600" fill="#f4f4f5">${title}</text>`,
    `<text x="68" y="452" font-family="${FONT}" font-size="19" fill="#a1a1aa">${caption}</text>`,
    "</svg>",
    "",
  ].join("\n");
}

/** A: a still, a sun over two hills. */
function picture(): string {
  const accent = "#f59e0b";
  return card(
    "A picture",
    "a cover, a sprite, a chart: judged at a glance",
    accent,
    [
      `<circle cx="560" cy="140" r="46" fill="${accent}"/>`,
      `<path d="M40 330 L250 150 L400 280 L500 200 L760 330 L760 346 Q760 360 746 360 L54 360 Q40 360 40 346 Z" fill="#3f3f46"/>`,
      `<path d="M40 360 L40 300 Q220 250 400 300 T760 290 L760 346 Q760 360 746 360 L54 360 Q40 360 40 346 Z" fill="#52525b"/>`,
    ].join("\n"),
  );
}

/** B: a clip, a ball's arc drawn as frames over a timeline. */
function clip(): string {
  const accent = "#38bdf8";
  const frames = Array.from({ length: 7 }, (_, i) => {
    const t = i / 6;
    const x = 130 + t * 540;
    const y = 290 - 4 * 170 * t * (1 - t);
    const opacity = (0.25 + 0.75 * t).toFixed(2);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="22" fill="${accent}" opacity="${opacity}"/>`;
  });
  return card(
    "A clip",
    "an animation, a cut, a jump arc: judged in motion",
    accent,
    [
      `<line x1="80" y1="314" x2="720" y2="314" stroke="#52525b" stroke-width="4" stroke-linecap="round"/>`,
      ...frames,
      `<rect x="80" y="336" width="640" height="6" rx="3" fill="#3f3f46"/>`,
      `<rect x="80" y="336" width="250" height="6" rx="3" fill="${accent}"/>`,
    ].join("\n"),
  );
}

/** C: a sound, a waveform. */
function sound(): string {
  const accent = "#a78bfa";
  const bars = Array.from({ length: 48 }, (_, i) => {
    const t = i / 47;
    const envelope = Math.sin(Math.PI * t) ** 0.6;
    const wobble = 0.55 + 0.45 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.45));
    const h = Math.max(6, 220 * envelope * wobble);
    const x = 92 + i * 13;
    return `<rect x="${x}" y="${(200 - h / 2).toFixed(1)}" width="7" height="${h.toFixed(1)}" rx="3.5" fill="${accent}"/>`;
  });
  return card("A sound", "a voice line, a mix, a jingle: judged by ear", accent, bars.join("\n"));
}

/** The three sample pictures, as SVG text by file name. */
export function sampleTake(): { name: string; svg: string }[] {
  return [
    { name: "picture.svg", svg: picture() },
    { name: "clip.svg", svg: clip() },
    { name: "sound.svg", svg: sound() },
  ];
}

export async function tryCommand(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("try", argv, {
    project: { type: "string" },
    lane: { type: "string" },
    wait: { type: "boolean" },
    json: { type: "boolean" },
  });
  const dir = join(stateDir(ctx), "try");
  mkdirSync(dir, { recursive: true });
  const paths = sampleTake().map(({ name, svg }) => {
    const path = join(dir, name);
    writeFileSync(path, svg);
    return path;
  });
  const fileLabels = optionLabels(paths.length);
  const asJson = values.json ?? false;
  const { created, client, server, summary } = await submitAsk(ctx, {
    where: resolveWhere(ctx, values),
    question: TRY_QUESTION,
    paths,
    fileLabels,
    choices: fileLabels.map((label, file) => ({ label, file })),
    note: TRY_NOTE,
    thing: TRY_THING,
    json: asJson,
  });
  const page = server.url;
  if (!asJson) {
    line(ctx.stdout);
    line(ctx.stdout, `This is a sample ask. Answer it at ${page}: press A, B or C, or click one.`);
    line(
      ctx.stdout,
      values.wait
        ? "Waiting for the answer here."
        : `The answer comes back here. Wait for it with: showby wait --ask ${created.id}`,
    );
    if (!values.wait) line(ctx.stdout, "or read it later with: showby answers");
  }
  maybeHintIcon(ctx, page, summary);
  if (values.wait) {
    return finishWait(ctx, client, {
      project: created.project,
      lane: created.lane,
      ask: created.id,
      json: asJson,
      extra: { ...summary, page },
    });
  }
  if (asJson) json(ctx.stdout, { ...summary, page });
  return EXIT.done;
}
