// Signed-in devices at the core: nothing outlives its maker being thrown out,
// even when the caller was authenticated before that happened.
import { describe, expect, test } from "bun:test";
import type { Actor } from "@showby/protocol";
import { MAX_PASSKEYS, PERSON, type NewPasskey } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

let credential = 0;
function newPasskey(): NewPasskey {
  return {
    credentialId: `cred-${credential++}`,
    publicKey: "AA",
    algorithm: -7,
    transports: [],
    label: "key",
    signCount: 0,
    origin: "https://showby.example",
    rpId: "showby.example",
  };
}

function personSession(r: ReturnType<typeof rig>) {
  return r.core.createSession({
    scopes: PERSON.scopes,
    via: "token",
    label: "Laptop",
    parent: "person",
  }).actor;
}

describe("the core checks the caller inside each transaction", () => {
  test("a session thrown out or signed out after it was authenticated can do or make nothing more", () => {
    {
      const r = rig();
      const actor = personSession(r);
      r.core.revokeSession(PERSON, { id: actor.sessionId! });
      expect(refusal(() => r.core.startPairing(actor, undefined)).code).toBe("unauthorized");
      expect(refusal(() => r.core.queue(actor, undefined)).code).toBe("unauthorized");
      expect(refusal(() => r.core.addPasskey(actor, newPasskey())).code).toBe("unauthorized");
    }
    {
      const r = rig();
      const actor = personSession(r);
      r.core.endSession(actor.sessionId!);
      expect(refusal(() => r.core.startPairing(actor, undefined)).code).toBe("unauthorized");
      expect(refusal(() => r.core.addPasskey(actor, newPasskey())).code).toBe("unauthorized");
      expect(
        refusal(() =>
          r.core.createSession({
            scopes: ["answer"],
            via: "token",
            label: "x",
            parent: `session:${actor.sessionId}`,
          }),
        ).code,
      ).toBe("unauthorized");
    }
  });

  test("a token revoked after it was authenticated can make no session or passkey", () => {
    const r = rig();
    const { token } = r.core.createToken(PERSON, { name: "t", scopes: ["answer"] });
    const actor: Actor = { scopes: ["answer"], tokenId: token.id };
    r.core.revokeToken(PERSON, { id: token.id });
    expect(refusal(() => r.core.addPasskey(actor, newPasskey())).code).toBe("unauthorized");
    expect(refusal(() => r.core.startPairing(actor, undefined)).code).toBe("unauthorized");
    expect(
      refusal(() =>
        r.core.createSession({
          scopes: ["answer"],
          via: "token",
          label: "x",
          parent: `token:${token.id}`,
        }),
      ).code,
    ).toBe("unauthorized");
  });

  test("a passkey below something thrown out cannot sign in, even with its row left behind", () => {
    const r = rig();
    const laptop = personSession(r);
    const passkey = r.core.addPasskey(laptop, newPasskey());
    // Thrown out by marking alone, as if the cascade had not reached the passkey.
    r.sql.run("UPDATE sessions SET ended = 'thrown' WHERE id = ?", laptop.sessionId!);
    expect(r.core.passkeyFor(`cred-${credential - 1}`)).toBeNull();
    expect(r.core.passkeySignIn(passkey.id, 1, "phone")).toBeNull();
  });

  test("a pairing whose maker no longer works redeems nothing", () => {
    const r = rig();
    const laptop = personSession(r);
    const { url } = r.core.startPairing(laptop, undefined);
    r.sql.run("UPDATE sessions SET ended = 'thrown' WHERE id = ?", laptop.sessionId!);
    expect(r.core.redeemPairing({ secret: url.split("#")[1]! }, undefined, "phone")).toBeNull();
  });

  test("the name the maker gave a pairing wins over the one the new device sends", () => {
    const r = rig();
    const laptop = personSession(r);
    const named = r.core.startPairing(laptop, { label: "Kitchen tablet" });
    const made = r.core.redeemPairing({ secret: named.url.split("#")[1]! }, "Chrome on Linux", "x");
    expect(r.core.sessionInfo(made!.actor.sessionId!)?.label).toBe("Kitchen tablet");
    const unnamed = r.core.startPairing(laptop, undefined);
    const own = r.core.redeemPairing(
      { secret: unnamed.url.split("#")[1]! },
      "Chrome on Linux",
      "x",
    );
    expect(r.core.sessionInfo(own!.actor.sessionId!)?.label).toBe("Chrome on Linux");
  });

  test("the copy refuses its 51st passkey in plain words, but the person token is never refused", () => {
    {
      const r = rig();
      // Each from a session of its own token, so no one maker reaches its own bound.
      const maker = () => {
        const { token } = r.core.createToken(PERSON, { name: "t", scopes: ["answer"] });
        return r.core.createSession({
          scopes: ["answer"],
          via: "token",
          label: "x",
          parent: `token:${token.id}`,
        }).actor;
      };
      for (let i = 0; i < MAX_PASSKEYS; i++) r.core.addPasskey(maker(), newPasskey());
      const error = refusal(() => r.core.addPasskey(maker(), newPasskey()));
      expect(error.code).toBe("conflict");
      expect(error.message).toBe("This Showby already has 50 passkeys.");
    }
    {
      const r = rig();
      const first = personSession(r);
      for (let i = 0; i < 25; i++) {
        r.advance(1);
        personSession(r);
      }
      expect(r.core.sessionInfo(first.sessionId!)).toBeNull();
      const live = r.sql.all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE parent = 'person' AND ended IS NULL",
      )[0]!.n;
      expect(live).toBe(20);
    }
  });

  test("agent tokens never consume the person's browser slots, but delegated credentials share a limit", () => {
    const r = rig();
    const first = personSession(r);
    for (let i = 0; i < 20; i++) {
      r.core.createToken(PERSON, { name: `agent ${i}`, scopes: ["ask"] });
    }
    const second = personSession(r);
    expect(r.core.sessionInfo(first.sessionId!)).not.toBeNull();
    for (let i = 0; i < 19; i++) {
      r.core.createToken(second, { name: `child ${i}`, scopes: ["ask"] });
    }
    const { code } = r.core.startPairing(second, undefined);
    expect(r.core.redeemPairing({ code }, "Phone", "x")).not.toBeNull();
    expect(refusal(() => r.core.startPairing(second, undefined)).code).toBe("conflict");
  });

  test("only the redeemed pairing is named in the feed when two devices are waiting", () => {
    const r = rig();
    const first = r.core.startPairing(personSession(r), undefined);
    const second = r.core.startPairing(personSession(r), undefined);
    expect(r.core.redeemPairing({ code: second.code }, "Tablet", "x")).not.toBeNull();
    const paired = r.core
      .events(PERSON, undefined)
      .events.filter((event) => event.type === "device.paired");
    expect(first.id).not.toBe(second.id);
    expect(paired.map((event) => event.data)).toMatchObject([
      { pairingId: second.id, label: "Tablet" },
    ]);
    expect(r.core.redeemPairing({ code: first.code }, "Phone", "x")).not.toBeNull();
  });

  test("offering a sign-in link at the person's limit ends no session; using it does", () => {
    const r = rig();
    const first = personSession(r);
    for (let i = 1; i < 20; i++) {
      r.advance(1);
      personSession(r);
    }
    const live = () =>
      r.sql.all<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE parent = 'person' AND ended IS NULL",
      )[0]!.n;
    expect(live()).toBe(20);
    const { url } = r.core.startPairing(PERSON, undefined);
    expect(live()).toBe(20);
    expect(r.core.sessionInfo(first.sessionId!)).not.toBeNull();
    expect(r.core.redeemPairing({ secret: url.split("#")[1]! }, "Phone", "x")).not.toBeNull();
    expect(live()).toBe(20);
    expect(r.core.sessionInfo(first.sessionId!)).toBeNull();
  });

  test("a push subscription whose session lapsed is told nothing", () => {
    const r = rig();
    const actor = personSession(r);
    r.core.subscribePush(actor, {
      endpoint: "https://push.example.net/lapse",
      keys: { p256dh: "BPub", auth: "auth" },
    });
    expect(r.core.pushTargets("answer")).toHaveLength(1);
    r.advance(91 * 24 * 60 * 60);
    expect(r.core.pushTargets("answer")).toEqual([]);
  });
});
