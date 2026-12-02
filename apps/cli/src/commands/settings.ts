// Settings: hold and unhold lanes for a second look, print the settings, set the pace numbers.
import { Settings } from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect, isShowbyError } from "../session.ts";
import { logLine } from "./notify-log.ts";

/** Changing settings needs the admin scope; say so plainly instead of naming an operation. */
async function asAdmin<T>(
  command: string,
  work: () => Promise<T>,
  does = "changes the settings",
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isShowbyError(error) || error.code !== "forbidden") throw error;
    throw new Exit(
      EXIT.refused,
      `showby ${command} ${does}, so it needs a token with the "admin" scope, such as the person's token.`,
    );
  }
}

function pattern(command: string, positionals: string[]): string {
  const value = positionals[0]?.trim();
  if (!value) {
    throw new Exit(
      EXIT.error,
      `showby ${command} needs a pattern of <project>/<lane>, such as: showby ${command} "intern/*" for every lane of the project intern`,
    );
  }
  return value;
}

export async function hold(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("hold", argv, {});
  const lanes = pattern("hold", positionals);
  if (!lanes.includes("/") && !/^\*+$/.test(lanes)) {
    throw new Exit(
      EXIT.error,
      `"${lanes}" has no "/", so it would match no lane: patterns are matched against <project>/<lane>. To hold every lane of a project, run: showby hold "${lanes}/*"`,
    );
  }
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
    ["notify.enabled", String(current.notify.enabled)],
    ["notify.minGapMinutes", String(current.notify.minGapMinutes)],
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

/** Notifications: print them and the devices, turn them on or off, set the gap, send a test. */
export async function notify(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("notify", argv, { json: { type: "boolean" } });
  const [verb, value] = positionals;
  const { client } = await connect(ctx);

  if (verb === undefined) {
    const [current, { devices, looking = [] }] = await Promise.all([
      client.getSettings(),
      client.listPushDevices(),
    ]);
    if (values.json) {
      json(ctx.stdout, { ...current.notify, devices, looking });
      return EXIT.done;
    }
    line(
      ctx.stdout,
      `notifications are ${current.notify.enabled ? "on" : "off"}, at most one of each kind every ${current.notify.minGapMinutes} min`,
    );
    if (!current.notify.held) {
      line(ctx.stdout, "held asks do not notify; turn them on with: showby notify held on");
    }
    if (devices.length === 0) {
      line(ctx.stdout, "no devices; turn notifications on from the page on each device");
    }
    for (const device of devices) {
      const told = device.scopes.length > 0 ? device.scopes.join(", ") : "nothing";
      const state = device.failed ? "gone: subscribe again from that device" : `told about ${told}`;
      line(ctx.stdout, `${String(device.id).padStart(4)}  ${device.label}  (${state})`);
    }
    // Who holds notifications back right now (N2).
    if (looking.length === 0) {
      line(ctx.stdout, "nobody is using Showby right now, so arrivals notify");
    }
    for (const looker of looking) {
      line(
        ctx.stdout,
        `in use now on ${looker.label}, looking at ${looker.scopes.join(", ")}: nothing of that kind is sent`,
      );
    }
    return EXIT.done;
  }

  if ((verb === "on" || verb === "off") && value === undefined) {
    const current = await asAdmin(`notify ${verb}`, () => client.getSettings());
    await asAdmin(`notify ${verb}`, () =>
      client.putSettings({ notify: { ...current.notify, enabled: verb === "on" } }),
    );
    line(ctx.stdout, `notifications are now ${verb}`);
    return EXIT.done;
  }

  if (verb === "held" && (value === "on" || value === "off") && positionals.length === 2) {
    const current = await asAdmin("notify held", () => client.getSettings());
    await asAdmin("notify held", () =>
      client.putSettings({ notify: { ...current.notify, held: value === "on" } }),
    );
    line(
      ctx.stdout,
      value === "on"
        ? "asks held for a second look notify again"
        : "asks held for a second look no longer notify; asks that reach the queue still do",
    );
    return EXIT.done;
  }

  if (verb === "gap" && value !== undefined && positionals.length === 2) {
    const minutes = Number(value);
    if (value.trim() === "" || !Number.isFinite(minutes) || minutes < 0 || minutes > 1440) {
      throw new Exit(EXIT.error, `The gap takes minutes from 0 to 1440; got "${value}".`);
    }
    const current = await asAdmin("notify gap", () => client.getSettings());
    await asAdmin("notify gap", () =>
      client.putSettings({ notify: { ...current.notify, minGapMinutes: minutes } }),
    );
    line(ctx.stdout, `at most one notification of each kind every ${minutes} min`);
    return EXIT.done;
  }

  if (verb === "log" && value === undefined) {
    const { entries } = await asAdmin(
      "notify log",
      () => client.pushLog({}),
      "reads the notification log",
    );
    if (values.json) {
      json(ctx.stdout, { entries });
      return EXIT.done;
    }
    if (entries.length === 0) line(ctx.stdout, "nothing has been sent or held back yet");
    for (const entry of entries) line(ctx.stdout, logLine(entry));
    return EXIT.done;
  }

  if (verb === "test" && value === undefined) {
    const result = await client.testPush({});
    line(
      ctx.stdout,
      result.sent
        ? `a test went to ${result.devices ?? 1} device${result.devices === 1 ? "" : "s"}`
        : "no device took the test; turn notifications on from the page on a device, then try again",
    );
    return result.sent ? EXIT.done : EXIT.error;
  }

  throw new Exit(
    EXIT.error,
    'showby notify takes nothing, "on", "off", "held on", "held off", "gap <minutes>", "test" or "log", such as: showby notify held off',
  );
}
