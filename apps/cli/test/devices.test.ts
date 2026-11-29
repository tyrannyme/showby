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
  test("D1: prints the link, the short code, how long they last and the picture", async () => {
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
    expect(out).toContain("review, answer, watch, admin");
    expect(out).toContain("▀");
  });

  test("D1: --no-qr leaves the picture out, and --scope is passed on", async () => {
    const client = fakeClient({ me: () => PERSON_ME, startPairing: pairing });
    const h = harness(client);
    expect(await h.run(["signin", "--no-qr", "--scope", "answer"])).toBe(0);
    expect(client.calls.at(-1)?.args).toEqual([{ scopes: ["answer"], label: undefined }]);
    expect(h.out()).not.toContain("▀");
    expect(h.out()).toContain("able to: answer.");
  });

  test("D1: a scope that does not exist is refused before asking", async () => {
    const client = fakeClient({});
    const h = harness(client);
    expect(await h.run(["signin", "--scope", "everything"])).toBe(1);
    expect(h.err()).toContain('"everything" is not a scope');
    expect(client.calls).toEqual([]);
  });

  test("D1: open mode says there is nothing to sign in to", async () => {
    const client = fakeClient({ me: () => ({ ...PERSON_ME, open: true }) });
    const h = harness(client);
    expect(await h.run(["signin"])).toBe(1);
    expect(h.err()).toContain("open mode");
  });

  test("D1: the picture has a quiet zone and its two rows per line match the code", () => {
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

  test("D4: lists signed-in devices and passkeys by name", async () => {
    const client = fakeClient({
      listSessions: () => ({ sessions }),
      listPasskeys: () => ({ passkeys }),
    });
    const h = harness(client);
    expect(await h.run(["devices"])).toBe(0);
    expect(h.out()).toContain("   3  Chrome on Android  answer  by pairing");
    expect(h.out()).toContain("(2 more end with it)");
    expect(h.out()).toContain("   1  Laptop  answer  added 2026-11-28T09:00:00.000Z, never used");
  });

  test("D4: a device's project and lane limits are shown where it has them", async () => {
    const client = fakeClient({
      listSessions: () => ({ sessions: [{ ...sessions[0], project: "game", lane: "main" }] }),
      listPasskeys: () => ({ passkeys: [{ ...passkeys[0], project: "game" }] }),
    });
    const h = harness(client);
    expect(await h.run(["devices"])).toBe(0);
    expect(h.out()).toContain("Chrome on Android  answer  project game  lane main  by pairing");
    expect(h.out()).toContain("Laptop  answer  project game  added");
  });

  test("D4: a device that signed out is marked, with what still hangs from it", async () => {
    const client = fakeClient({
      listSessions: () => ({ sessions: [{ ...sessions[0], state: "left" }] }),
      listPasskeys: () => ({ passkeys: [] }),
    });
    const h = harness(client);
    expect(await h.run(["devices"])).toBe(0);
    expect(h.out()).toContain("Chrome on Android  (signed out)  answer");
    expect(h.out()).toContain("(2 more end with it)");
  });

  test("D4: revoke signs a device out by its id", async () => {
    const client = fakeClient({ revokeSession: () => ({ revoked: true, ended: 2 }) });
    const h = harness(client);
    expect(await h.run(["devices", "revoke", "3"])).toBe(0);
    expect(client.calls).toEqual([{ method: "revokeSession", args: [{ id: 3 }] }]);
    expect(h.out()).toContain(
      "signed out device 3, and 2 other devices and passkeys that it signed in",
    );
  });

  test("D4: remove-passkey says how many others ended with it", async () => {
    const client = fakeClient({ removePasskey: () => ({ removed: true, ended: 1 }) });
    const h = harness(client);
    expect(await h.run(["devices", "remove-passkey", "1"])).toBe(0);
    expect(h.out()).toContain("removed passkey 1, and 1 other device or passkey that came from it");
  });

  test("D4: without admin the listing is refused with exit 2", async () => {
    const client = fakeClient({ listSessions: forbidden, listPasskeys: forbidden });
    const h = harness(client);
    expect(await h.run(["devices"])).toBe(2);
    expect(h.err()).toContain("admin");
  });
});
