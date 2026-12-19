import { resolve } from "node:path";
import {
  DEFAULT_SETTINGS,
  Settings,
  type SettingsChange,
  type ShowbyClient,
} from "@showby/protocol";
import { parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect, ifForbidden } from "../session.ts";
import { askingSession, threadOf } from "../waker/asker.ts";
import { removeHoldWake, setHoldWake } from "../waker/store.ts";
import { ensureWaker } from "./ask.ts";
import { logLine } from "./notify-log.ts";

const asAdmin = (command: string, does = "changes the settings") =>
  ifForbidden(
    `showby ${command} ${does}, so it needs a token with the "admin" scope, such as the person's token.`,
  );

async function change(
  client: ShowbyClient,
  command: string,
  next: (current: Settings) => SettingsChange,
): Promise<{ current: Settings; saved: Settings }> {
  const current = await client.getSettings().catch(asAdmin(command));
  const saved = await client.putSettings(next(current)).catch(asAdmin(command));
  return { current, saved };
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
  const { values, positionals } = parse("hold", argv, {
    wake: { type: "string" },
    "no-wake": { type: "boolean" },
  });
  const lanes = pattern("hold", positionals);
  if (values.wake !== undefined && values["no-wake"]) {
    throw new Exit(EXIT.error, "Give --wake COMMAND or --no-wake, not both.");
  }
  if (values.wake !== undefined && !values.wake.trim()) {
    throw new Exit(EXIT.error, "--wake needs the command to run when one of these asks is held.");
  }
  // Held in a T3 Code thread, the thread is rung, as for its own asks.
  const session = askingSession(ctx.env, ctx.platform);
  const command =
    values.wake ?? (values.wake === undefined && !values["no-wake"] ? session?.wake : undefined);
  // A wake that sends to a T3 Code thread rings it once while it has anything unread.
  const thread = command ? threadOf(command) : undefined;
  const holder = thread ? `t3:${thread}` : session?.id;
  if (!lanes.includes("/") && !/^\*+$/.test(lanes)) {
    throw new Exit(
      EXIT.error,
      `"${lanes}" has no "/", so it would match no lane: patterns are matched against <project>/<lane>. To hold every lane of a project, run: showby hold "${lanes}/*"`,
    );
  }
  const { client, server, stateDir } = await connect(ctx);
  const current = await client.getSettings().catch(asAdmin("hold"));
  if (current.heldLanes.includes(lanes)) {
    line(ctx.stdout, `lanes matching "${lanes}" are already held for a second look`);
  } else {
    await client.putSettings({ heldLanes: [...current.heldLanes, lanes] }).catch(asAdmin("hold"));
    line(
      ctx.stdout,
      `holding lanes matching "${lanes}": their new asks wait for a second look in "showby held"`,
    );
  }
  if (command) {
    // Like an ask's wake, it stays on this machine, and keeps the token of the agent that set it.
    const path = setHoldWake(stateDir, {
      server: server.url,
      pattern: lanes,
      command,
      cwd: resolve(ctx.cwd),
      createdAt: new Date().toISOString(),
      ...(server.token && server.token === ctx.env.SHOWBY_TOKEN ? { token: server.token } : {}),
      ...(holder ? { session: holder } : {}),
      ...(thread ? { doorbell: true } : {}),
    });
    line(
      ctx.stdout,
      thread
        ? `  wake: T3 Code thread (${thread}), rung for each ask held here, unless it was rung for something it has not read (${path})`
        : `  wake: runs for each ask held here, including any held now (${path})`,
    );
    ensureWaker(ctx, stateDir);
  }
  return EXIT.done;
}

export async function unhold(argv: string[], ctx: Context): Promise<number> {
  const { positionals } = parse("unhold", argv, {});
  const lanes = pattern("unhold", positionals);
  const { client, server, stateDir } = await connect(ctx);
  await change(client, "unhold", (current) => {
    if (!current.heldLanes.includes(lanes)) {
      const held = current.heldLanes.map((each) => `"${each}"`).join(", ") || "none";
      throw new Exit(EXIT.error, `"${lanes}" is not a held lane pattern. Held now: ${held}.`);
    }
    return { heldLanes: current.heldLanes.filter((each) => each !== lanes) };
  });
  line(
    ctx.stdout,
    `no longer holding lanes matching "${lanes}"; asks already held stay held until released or returned`,
  );
  if (removeHoldWake(stateDir, server.url, lanes)) line(ctx.stdout, "  its wake is removed");
  return EXIT.done;
}

/** The numbers `showby settings set` may change, as key → current value. */
function numbers(current: Settings): Record<string, number> {
  const out: Record<string, number> = {
    windowSeconds: current.windowSeconds,
    laneLimit: current.laneLimit,
    quickLimit: current.quickLimit,
    notNowMinutes: current.notNowMinutes,
  };
  for (const [key, value] of Object.entries(current.price)) out[`price.${key}`] = value;
  return out;
}

const NUMBER_KEYS = Object.keys(numbers(DEFAULT_SETTINGS));

export async function settings(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("settings", argv, { json: { type: "boolean" } });
  if (positionals.length === 0) {
    const { client } = await connect(ctx);
    const current = await client.getSettings();
    if (values.json) json(ctx.stdout, current);
    else {
      const rows = [
        ...Object.entries(numbers(current)),
        ["heldLanes", current.heldLanes.join(", ") || "(none)"],
        ["theme.follow", current.theme.follow],
        ["theme.light", current.theme.light],
        ["theme.dark", current.theme.dark],
        ["notify.enabled", current.notify.enabled],
        ["notify.minGapMinutes", current.notify.minGapMinutes],
      ] as const;
      const width = Math.max(...rows.map(([key]) => key.length));
      for (const [key, value] of rows) line(ctx.stdout, `${key.padEnd(width)}  ${value}`);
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
    const whole = key.endsWith("Limit") ? "a whole number" : "a number";
    const least = key.endsWith("Limit") || key === "windowSeconds" || key === "notNowMinutes";
    throw new Exit(
      EXIT.error,
      `${key} takes ${whole} ${least ? "above 0" : "of 0 or more"}; got "${raw}".`,
    );
  }
  const { client } = await connect(ctx);
  // Only the one key, so a change made meanwhile elsewhere is kept.
  const { current, saved } = await change(client, "settings set", () =>
    sub ? { price: { [sub]: value } } : { [top]: value },
  );
  line(ctx.stdout, `${key} is now ${numbers(saved)[key]} (it was ${numbers(current)[key]})`);
  return EXIT.done;
}

export async function notify(argv: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse("notify", argv, { json: { type: "boolean" } });
  const [verb, value] = positionals;
  const { client } = await connect(ctx);
  const setNotify = (command: string, to: Partial<Settings["notify"]>) =>
    change(client, `notify ${command}`, () => ({ notify: to }));

  if (verb === undefined) {
    const [current, { devices, looking = [] }] = await Promise.all([
      client.getSettings(),
      client.listPushDevices(),
    ]);
    if (values.json) return json(ctx.stdout, { ...current.notify, devices, looking });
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
    // Who holds notifications back right now.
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
    await setNotify(verb, { enabled: verb === "on" });
    line(ctx.stdout, `notifications are now ${verb}`);
    return EXIT.done;
  }

  if (verb === "held" && (value === "on" || value === "off") && positionals.length === 2) {
    await setNotify("held", { held: value === "on" });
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
    await setNotify("gap", { minGapMinutes: minutes });
    line(ctx.stdout, `at most one notification of each kind every ${minutes} min`);
    return EXIT.done;
  }

  if (verb === "log" && value === undefined) {
    const { entries } = await client
      .pushLog({})
      .catch(asAdmin("notify log", "reads the notification log"));
    if (values.json) return json(ctx.stdout, { entries });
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
