import { describe, expect, test } from "bun:test";
import { qr, ShowbyError } from "@showby/protocol";
import { drawQr } from "../src/commands/devices.ts";
import { fakeClient, harness } from "./helpers.ts";

const PERSON_ME = {
  scopes: ["ask", "review", "answer", "watch", "admin"],
  host: "cloudflare",
  open: false,
  version: "test",
};

const forbidden = () => {
  throw new ShowbyError(
    "forbidden",
    'This token may not call listSessions: that needs the "admin" scope.',
  );
};

function pairing() {
  return {
    code: "ABCD-EFGH",
    url: "https://showby.example/pair#secret-part",
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  };
}

describe("showby signin", () => {
  test("prints the link, the short code, how long they last and the picture, with the scopes it grants", async () => {
    const client = fakeClient({ me: () => PERSON_ME, startPairing: pairing });
    const h = harness(client);
    expect(await h.run(["signin", "--label", "Phone"])).toBe(0);
    expect(client.calls.at(-1)).toEqual({
      method: "startPairing",
      args: [{ scopes: undefined, label: "Phone" }],
    });
    const out = h.out();
    expect(out).toContain("https://showby.example/pair#secret-part");
    expect(out).toContain("ABCD-EFGH");
    expect(out).toContain("for the next 10 minutes");
    // Admin is left out unless asked for.
    expect(out).toContain("able to: review, answer, watch.");
    expect(out).toContain("▀");

    const admin = harness(client);
    expect(await admin.run(["signin", "--admin", "--no-qr"])).toBe(0);
    expect(client.calls.at(-1)?.args).toEqual([
      { scopes: ["review", "answer", "watch", "admin"], label: undefined },
    ]);
    expect(admin.out()).toContain("able to: review, answer, watch, admin.");
    expect(admin.out()).not.toContain("▀");
    const scoped = harness(client);
    expect(await scoped.run(["signin", "--no-qr", "--scope", "answer"])).toBe(0);
    expect(client.calls.at(-1)?.args).toEqual([{ scopes: ["answer"], label: undefined }]);
    expect(scoped.out()).toContain("able to: answer.");

    // A scope that does not exist is refused before asking; open mode has nothing to sign in to.
    const none = fakeClient({});
    const bad = harness(none);
    expect(await bad.run(["signin", "--scope", "everything"])).toBe(1);
    expect(bad.err()).toContain('"everything" is not a scope');
    expect(none.calls).toEqual([]);
    const open = harness(fakeClient({ me: () => ({ ...PERSON_ME, open: true }) }));
    expect(await open.run(["signin"])).toBe(1);
    expect(open.err()).toContain("open mode");
  });

  test("the picture has a quiet zone and its two rows per line match the code", () => {
    const text = "https://showby.example/pair#abc";
    const modules = qr(text);
    const lines = drawQr(text)
      .split("\n")
      // oxlint-disable-next-line no-control-regex
      .map((each) => each.replace(/\x1b\[[0-9;]*m/g, ""));
    const size = modules.length + 8;
    expect(lines).toHaveLength(Math.ceil(size / 2));
    expect(lines.every((each) => [...each].length === size)).toBe(true);
    expect(lines[0]!.trim()).toBe("");
    expect(lines[1]!.trim()).toBe("");
    // Line 2 holds module rows 0 and 1, which start with the finder's top edge.
    expect([...lines[2]!][4]).toBe("█");
    expect(drawQr(text)).toContain("\x1b[30;107m");
  });
});

describe("showby devices", () => {
  const sessions = [
    {
      id: 3,
      label: "Chrome on Android",
      scopes: ["answer"],
      via: "pairing",
      state: "live",
      createdAt: "2026-11-28T09:00:00.000Z",
      lastUsedAt: "2026-11-28T10:00:00.000Z",
      madeBy: { kind: "session", id: 1, label: "Laptop" },
      descendants: 2,
    },
  ];
  const passkeys = [
    {
      id: 1,
      label: "Laptop",
      scopes: ["answer"],
      createdAt: "2026-11-28T09:00:00.000Z",
      madeBy: { kind: "person" },
      descendants: 0,
    },
  ];

  test("lists signed-in devices and passkeys by name, with their limits and what hangs from them, to admin only", async () => {
    const client = fakeClient({
      listSessions: () => ({
        sessions: [
          sessions[0],
          { ...sessions[0], id: 4, state: "left", project: "game", lane: "main" },
        ],
      }),
      listPasskeys: () => ({ passkeys: [passkeys[0], { ...passkeys[0], id: 2, project: "game" }] }),
    });
    const h = harness(client);
    expect(await h.run(["devices"])).toBe(0);
    expect(h.out()).toContain("   3  Chrome on Android  answer  by pairing");
    expect(h.out()).toContain("(2 more end with it)");
    expect(h.out()).toContain(
      "   4  Chrome on Android  (signed out)  answer  project game  lane main  by pairing",
    );
    expect(h.out()).toContain("   1  Laptop  answer  added 2026-11-28T09:00:00.000Z, never used");
    expect(h.out()).toContain("   2  Laptop  answer  project game  added");
    const refused = harness(fakeClient({ listSessions: forbidden, listPasskeys: forbidden }));
    expect(await refused.run(["devices"])).toBe(2);
    expect(refused.err()).toContain("admin");
  });

  test("revoke and remove-passkey say what ended with them", async () => {
    const client = fakeClient({
      revokeSession: () => ({ revoked: true, ended: 2, pluginsOff: 1 }),
      removePasskey: () => ({ removed: true, ended: 1, pluginsOff: 0 }),
    });
    const h = harness(client);
    expect(await h.run(["devices", "revoke", "3"])).toBe(0);
    expect(client.calls).toEqual([{ method: "revokeSession", args: [{ id: 3 }] }]);
    expect(h.out()).toContain(
      "signed out device 3, and 2 other devices, passkeys and tokens that it signed in or made",
    );
    expect(h.out()).toContain("switched off 1 plugin it had installed or changed");
    const passkey = harness(client);
    expect(await passkey.run(["devices", "remove-passkey", "1"])).toBe(0);
    expect(passkey.out()).toContain(
      "removed passkey 1, and 1 other device, passkey or token that came from it",
    );
    expect(passkey.out()).not.toContain("plugin");
  });
});

describe("showby token", () => {
  test("token new limits a token, list shows what made each, and revoke says what ended with it", async () => {
    const client = fakeClient({
      listTokens: () => ({
        tokens: [
          {
            id: 1,
            name: "agent",
            scopes: ["ask"],
            createdAt: "x",
            madeBy: { kind: "person" },
            descendants: 0,
          },
          {
            id: 2,
            name: "backup",
            scopes: ["answer"],
            createdAt: "x",
            madeBy: { kind: "session", id: 3, label: "Phone", state: "left" },
            descendants: 2,
          },
        ],
      }),
      revokeToken: () => ({ revoked: true, ended: 2, pluginsOff: 0 }),
      createToken: (input: object) => ({
        token: { id: 3, name: "agent", scopes: ["ask"], createdAt: "", ...input },
        secret: "sby_secret",
      }),
    });
    const h = harness(client);
    const made = ["new", "agent", "--scope", "ask", "--project", "game", "--lane", "art*"];
    expect(await h.run(["token", ...made])).toBe(0);
    expect(client.calls[0]?.args[0]).toEqual({
      name: "agent",
      scopes: ["ask"],
      project: "game",
      lane: "art*",
    });
    expect(h.out()).toBe("sby_secret\n");
    expect(await h.run(["token", "list"])).toBe(0);
    expect(h.out()).toContain("   1  agent  ask  made by the person token");
    expect(h.out()).toContain(
      '   2  backup  answer  made by device 3 "Phone" (signed out)  (2 more end with it)',
    );
    expect(await h.run(["token", "revoke", "2"])).toBe(0);
    expect(h.out()).toContain(
      "revoked token 2, and 2 other devices, passkeys and tokens that came from it",
    );
  });
});
