// Settings: hold and unhold lanes for a second look, print the settings, set the pace numbers.
import { Settings } from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect, isShowbyError } from "../session.ts";

/** Changing settings needs the admin scope; say so plainly instead of naming an operation. */
async function asAdmin<T>(command: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isShowbyError(error) || error.code !== "forbidden") throw error;
    throw new Exit(
      EXIT.refused,
      `showby ${command} changes the settings, so it needs a token with the "admin" scope, such as the person's token.`,
    );
  }
}

function pattern(command: string, positionals: string[]): string {
  const value = positionals[0]?.trim();
  if (!value) {
    throw new Exit(
      EXIT.error,
      `showby ${command} needs a lane pattern, such as: showby ${command} "intern/*"`,
    );
  }
  return value;
}

export async function hold(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("hold", argv, {});
  const lanes = pattern("hold", positionals);
  const { client } = await connect(ctx);
  const current = await asAdmin("hold", () => client.getSettings());
  if (current.heldLanes.includes(lanes)) {
    line(ctx.stdout, `lanes matching "${lanes}" are already held for a second look`);
    return EXIT.done;
  }
  await asAdmin("hold", () => client.putSettings({ heldLanes: [...current.heldLanes, lanes] }));
  line(
    ctx.stdout,
    `holding lanes matching "${lanes}": their new asks wait for a second look in "showby held"`,
  );
  return EXIT.done;
}

export async function unhold(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("unhold", argv, {});
  const lanes = pattern("unhold", positionals);
  const { client } = await connect(ctx);
  const current = await asAdmin("unhold", () => client.getSettings());
  if (!current.heldLanes.includes(lanes)) {
    const held = current.heldLanes.map((each) => `"${each}"`).join(", ") || "none";
    throw new Exit(EXIT.error, `"${lanes}" is not a held lane pattern. Held now: ${held}.`);
  }
  const heldLanes = current.heldLanes.filter((each) => each !== lanes);
  await asAdmin("unhold", () => client.putSettings({ heldLanes }));
  line(
    ctx.stdout,
    `no longer holding lanes matching "${lanes}"; asks already held stay held until released or returned`,
  );
  return EXIT.done;
}

/** The numbers `showby settings set` may change, as key → current value. */
function numbers(current: Settings): Record<string, number> {
  const out: Record<string, number> = {
    windowSeconds: current.windowSeconds,
    laneFront: current.laneFront,
    laneWaiting: current.laneWaiting,
    notNowMinutes: current.notNowMinutes,
  };
  for (const [key, value] of Object.entries(current.price)) out[`price.${key}`] = value;
  return out;
}

const NUMBER_KEYS = [
  "windowSeconds",
  "laneFront",
  "laneWaiting",
  "notNowMinutes",
  ...Object.keys(Settings.shape.price.shape).map((key) => `price.${key}`),
];

function rows(current: Settings): [string, string][] {
  return [
    ...Object.entries(numbers(current)).map(([key, value]): [string, string] => [
      key,
      String(value),
    ]),
    ["heldLanes", current.heldLanes.join(", ") || "(none)"],
    ["theme.follow", current.theme.follow],
    ["theme.light", current.theme.light],
    ["theme.dark", current.theme.dark],
  ];
}

export async function settings(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("settings", argv, { json: { type: "boolean" } });
  if (positionals.length === 0) {
    const { client } = await connect(ctx);
    const current = await client.getSettings();
    if (values.json) json(ctx.stdout, current);
    else {
      const all = rows(current);
      const width = Math.max(...all.map(([key]) => key.length));
      for (const [key, value] of all) line(ctx.stdout, `${key.padEnd(width)}  ${value}`);
    }
    return EXIT.done;
  }
  const [verb, key, raw] = positionals;
  if (verb !== "set" || !key || raw === undefined || positionals.length > 3) {
    throw new Exit(
      EXIT.error,
      'showby settings takes nothing, or "set <key> <value>", such as: showby settings set windowSeconds 900',
    );
  }
  if (!NUMBER_KEYS.includes(key)) {
    throw new Exit(
      EXIT.error,
      `"${key}" is not a setting this command changes. Use one of: ${NUMBER_KEYS.join(", ")}. Hold lanes with showby hold, and choose a theme with showby theme use.`,
    );
  }
  const value = Number(raw);
  const [top, sub] = key.split(".") as [keyof Settings, string | undefined];
  const schema = sub
    ? Settings.shape.price.shape[sub as keyof Settings["price"]]
    : Settings.shape[top];
  if (raw.trim() === "" || !schema.safeParse(value).success) {
    const whole = ["laneFront", "laneWaiting"].includes(key) ? "a whole number" : "a number";
    const least = key === "laneFront" || key === "windowSeconds" || key === "notNowMinutes";
    throw new Exit(
      EXIT.error,
      `${key} takes ${whole} ${least ? "above 0" : "of 0 or more"}; got "${raw}".`,
    );
  }
  const { client } = await connect(ctx);
  const current = await asAdmin("settings set", () => client.getSettings());
  const before = numbers(current)[key];
  const change: Partial<Settings> = sub
    ? { price: { ...current.price, [sub]: value } }
    : { [top]: value };
  const saved = await asAdmin("settings set", () => client.putSettings(change));
  line(ctx.stdout, `${key} is now ${numbers(saved)[key]} (it was ${before})`);
  return EXIT.done;
}
