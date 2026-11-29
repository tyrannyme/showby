// Signing in another device from the terminal, and the list of signed-in devices.
import { type MadeBy, qr, Scope } from "@showby/protocol";
import { id, parse } from "../args.ts";
import { EXIT, Exit, json, line, type Context } from "../context.ts";
import { connect } from "../session.ts";

/** Modules of light around the code, as the standard asks. */
const QUIET_ZONE = 4;

/**
 * A QR code drawn with half blocks, two rows of modules per line. The colours
 * are set (black on white) so it reads the same on dark and light terminals.
 */
export function drawQr(text: string): string {
  const modules = qr(text);
  const size = modules.length + QUIET_ZONE * 2;
  const dark = (y: number, x: number) => modules[y - QUIET_ZONE]?.[x - QUIET_ZONE] === true;
  const lines: string[] = [];
  for (let y = 0; y < size; y += 2) {
    let row = "";
    for (let x = 0; x < size; x++) {
      const top = dark(y, x);
      const bottom = y + 1 < size && dark(y + 1, x);
      row += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(`\x1b[30;107m${row}\x1b[0m`);
  }
  return lines.join("\n");
}

/** "  project game  lane main/*", or nothing when the device may go anywhere. */
function limits(device: { project?: string; lane?: string }): string {
  const project = device.project ? `  project ${device.project}` : "";
  const lane = device.lane ? `  lane ${device.lane}` : "";
  return project + lane;
}

/** "  (3 more end with it)", or nothing when nothing hangs from it. */
function below(descendants: number): string {
  return descendants > 0 ? `  (${descendants} more end with it)` : "";
}

/** ", and 2 other devices and passkeys it signed in", or nothing for none. */
export function others(ended: number, how: string): string {
  if (ended === 0) return "";
  return `, and ${ended} other ${ended === 1 ? "device, passkey or token" : "devices, passkeys and tokens"} that ${how}`;
}

/** A line saying how many plugins a throw-out switched off, or nothing. */
export function pluginsOffLine(count: number): string | null {
  if (!count) return null;
  return `switched off ${count} plugin${count === 1 ? "" : "s"} it had installed or changed; check them with showby plugin list`;
}

/** "made by device 3 \"Laptop\" (signed out)", for listings. */
export function madeByWords(by: MadeBy | undefined): string {
  if (!by || by.kind === "person") return "made by the person token";
  const name = by.label ? ` "${by.label}"` : "";
  const kind = by.kind === "session" ? "device" : by.kind;
  const state = by.state === "left" ? " (signed out)" : by.state === "lapsed" ? " (unused)" : "";
  return `made by ${kind} ${by.id}${name}${state}`;
}

export async function signin(argv: string[], ctx: Context): Promise<number> {
  const { values } = parse("signin", argv, {
    label: { type: "string" },
    scope: { type: "string", multiple: true },
    admin: { type: "boolean" },
    "no-qr": { type: "boolean" },
    json: { type: "boolean" },
  });
  for (const scope of values.scope ?? []) {
    if (!Scope.safeParse(scope).success) {
      throw new Exit(EXIT.error, `"${scope}" is not a scope. Use ${Scope.options.join(", ")}.`);
    }
  }
  const { client } = await connect(ctx);
  const me = await client.me();
  if (me.open) {
    throw new Exit(
      EXIT.error,
      "This Showby is in open mode, so nothing needs signing in. Run it with --remote and SHOWBY_PERSON_TOKEN set, then log in to it with showby login.",
    );
  }
  // Without --scope the device gets this login's scopes without ask and admin;
  // --admin adds admin to whichever set is asked for.
  const base =
    (values.scope as Scope[] | undefined) ??
    (values.admin ? me.scopes.filter((scope) => scope !== "ask" && scope !== "admin") : undefined);
  const scopes =
    values.admin && base && !base.includes("admin") ? [...base, "admin" as Scope] : base;
  const pairing = await client.startPairing({ scopes, label: values.label });
  if (values.json) {
    json(ctx.stdout, pairing);
    return EXIT.done;
  }
  const minutes = Math.max(1, Math.round((Date.parse(pairing.expiresAt) - Date.now()) / 60_000));
  const granted = scopes ?? me.scopes.filter((scope) => scope !== "ask" && scope !== "admin");
  line(ctx.stdout, "On the new device, open this link or scan the picture:");
  line(ctx.stdout, `  ${pairing.url}`);
  line(ctx.stdout, `Or type this code on its sign-in page:  ${pairing.code}`);
  if (!values["no-qr"]) {
    line(ctx.stdout);
    line(ctx.stdout, drawQr(pairing.url));
    line(ctx.stdout);
  }
  line(
    ctx.stdout,
    `They work once, for the next ${minutes} minutes. The device will be able to: ${granted.join(", ")}.`,
  );
  const limit = limits(me).trim();
  if (limit) line(ctx.stdout, `Like this login, it is limited to ${limit.replace(/  /g, ", ")}.`);
  line(ctx.stderr, "Making a new link or code replaces this one.");
  return EXIT.done;
}

export async function devices(argv: string[], ctx: Context): Promise<number> {
  const [verb, ...rest] = argv;
  if (verb === "revoke" || verb === "remove-passkey") {
    const { positionals } = parse("devices", rest, {});
    const what = verb === "revoke" ? "a device id" : "a passkey id";
    const target = id(`devices ${verb}`, positionals[0], what);
    const { client } = await connect(ctx);
    if (verb === "revoke") {
      const { revoked, ended, pluginsOff } = await client.revokeSession({ id: target });
      line(
        ctx.stdout,
        revoked
          ? `signed out device ${target}${others(ended, "it signed in or made")}`
          : `device ${target} was not signed in`,
      );
      const off = pluginsOffLine(pluginsOff);
      if (off) line(ctx.stdout, off);
    } else {
      const { removed, ended, pluginsOff } = await client.removePasskey({ id: target });
      line(
        ctx.stdout,
        removed
          ? `removed passkey ${target}${others(ended, "came from it")}`
          : `there is no passkey ${target}`,
      );
      const off = pluginsOffLine(pluginsOff);
      if (off) line(ctx.stdout, off);
    }
    return EXIT.done;
  }
  if (verb !== undefined && !verb.startsWith("-")) {
    throw new Exit(
      EXIT.error,
      `showby devices takes revoke <id> or remove-passkey <id>, or nothing to list them. Run "showby devices --help" for more.`,
    );
  }
  const { values } = parse("devices", argv, { json: { type: "boolean" } });
  const { client } = await connect(ctx);
  const [{ sessions }, { passkeys }] = await Promise.all([
    client.listSessions(),
    client.listPasskeys(),
  ]);
  if (values.json) {
    json(ctx.stdout, { sessions, passkeys });
    return EXIT.done;
  }
  if (sessions.length === 0) {
    line(ctx.stdout, "no devices are signed in; sign one in with: showby signin");
  } else {
    line(ctx.stdout, "Signed-in devices:");
    for (const s of sessions) {
      const lane = limits(s);
      // A device that left or lapsed is listed only for what still hangs from it.
      const gone =
        s.state === "left" ? "  (signed out)" : s.state === "lapsed" ? "  (unused 90 days)" : "";
      line(
        ctx.stdout,
        `${String(s.id).padStart(4)}  ${s.label}${gone}  ${s.scopes.join(",")}${lane}  by ${s.via}, last used ${s.lastUsedAt}${below(s.descendants)}`,
      );
    }
  }
  if (passkeys.length > 0) {
    line(ctx.stdout, "Passkeys:");
    for (const p of passkeys) {
      const used = p.lastUsedAt ? `last used ${p.lastUsedAt}` : "never used";
      line(
        ctx.stdout,
        `${String(p.id).padStart(4)}  ${p.label}  ${p.scopes.join(",")}${limits(p)}  added ${p.createdAt}, ${used}${below(p.descendants)}`,
      );
    }
  }
  return EXIT.done;
}
