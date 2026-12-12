import { describe, expect, test } from "bun:test";
import { qr, type Pairing } from "@showby/protocol";
import {
  countdown,
  descendantsOf,
  belowOf,
  endingQuestion,
  endsDevice,
  howWords,
  makerWords,
  offersSettings,
  PAIRING_MS,
  type PairingState,
  pairedDevice,
  pairingScopes,
  qrPath,
  secondsLeft,
  stateOf,
  stateWords,
  stepPairing,
  thrownOutMaker,
  throwOutWords,
} from "./pairing.ts";

const PAIRING: Pairing = {
  id: 42,
  createdAt: "2026-11-29T12:00:00.000Z",
  code: "K7MW-3QXP",
  url: "https://showby.test/pair#Scd6eNUYdzaA9mEE9vCt2cxyBpsCq4Zk",
  expiresAt: "2026-11-29T12:10:00.000Z",
};

function waiting(now = 1000): PairingState {
  const started = stepPairing({ phase: "idle" }, { type: "start" });
  return stepPairing(started, { type: "started", pairing: PAIRING, requestedAt: now, now });
}

describe("the pairing panel", () => {
  test("a different panel's pairing event leaves this code waiting", () => {
    const current = waiting();
    expect(stepPairing(current, { type: "paired", pairingId: 41, label: "Tablet" })).toBe(current);
  });

  test("the countdown charges the request time and respects the server lifetime despite clock skew", () => {
    const pairing = { ...PAIRING, expiresAt: "2026-11-29T12:08:00.000Z" };
    for (const requestedAt of [1000, Date.parse("2030-02-01T23:00:00Z")]) {
      const now = requestedAt + 30_000;
      const start = (at: number) =>
        stepPairing({ phase: "starting" }, { type: "started", pairing, requestedAt, now: at });
      expect(secondsLeft(start(now), now)).toBe(450);
      expect(start(requestedAt + 480_000)).toEqual({ phase: "lapsed" });
    }
  });

  test("a pairing waits ten minutes by this device's clock, until device.paired names who used it, or it lapses", () => {
    const state = waiting(1000);
    expect(state).toEqual({ phase: "waiting", pairing: PAIRING, deadline: 1000 + PAIRING_MS });
    expect(secondsLeft(state, 1000)).toBe(600);
    expect(countdown(secondsLeft(state, 1000))).toBe("10:00");
    expect(countdown(secondsLeft(state, 1000 + 19_500))).toBe("9:41");
    const paired = pairedDevice({
      type: "device.paired",
      data: { pairingId: PAIRING.id, label: "Safari on iPhone" },
    });
    expect(pairedDevice({ type: "device.paired", data: { pairingId: 1 } })?.label).toBe(
      "A new device",
    );
    expect(pairedDevice({ type: "device.paired", data: {} })).toBeNull();
    expect(pairedDevice({ type: "ask.created", data: { label: "x" } })).toBeNull();
    const used = stepPairing(waiting(), paired!);
    expect(used).toEqual({ phase: "used", label: "Safari on iPhone" });
    // A late tick does not undo it.
    expect(stepPairing(used, { type: "tick", now: Number.MAX_SAFE_INTEGER })).toBe(used);
    const fresh = waiting(0);
    expect(stepPairing(fresh, { type: "tick", now: PAIRING_MS - 1 })).toBe(fresh);
    expect(stepPairing(fresh, { type: "tick", now: PAIRING_MS })).toEqual({ phase: "lapsed" });
    expect(
      stepPairing({ phase: "lapsed" }, { type: "paired", pairingId: PAIRING.id, label: "x" }),
    ).toEqual({
      phase: "lapsed",
    });
    const closed = stepPairing({ phase: "starting" }, { type: "close" });
    expect(
      stepPairing(closed, { type: "started", pairing: PAIRING, requestedAt: 0, now: 0 }),
    ).toEqual({
      phase: "idle",
    });
    const error = new Error("At most 20 pairings");
    expect(stepPairing({ phase: "starting" }, { type: "failed", error })).toEqual({
      phase: "failed",
      error,
    });
    // A pairing event while nothing is shown is not ours.
    expect(
      stepPairing({ phase: "idle" }, { type: "paired", pairingId: PAIRING.id, label: "x" }),
    ).toEqual({
      phase: "idle",
    });
  });

  test("the QR is drawn from whole modules offset by the quiet zone", () => {
    const matrix = qr(PAIRING.url);
    const d = qrPath(matrix, 4);
    let dark = 0;
    for (const match of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      const [, x, y, run] = match.map(Number) as [number, number, number, number];
      expect(x).toBeGreaterThanOrEqual(4);
      expect(y).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < run; i++) expect(matrix[y - 4]![x - 4 + i]).toBe(true);
      dark += run;
    }
    expect(dark).toBe(matrix.flat().filter(Boolean).length);
  });
});

describe("devices and what goes with them", () => {
  test("device lineage: state, how a device got in, and who made a token or plugin", () => {
    expect(stateOf({})).toBe("live");
    expect(stateOf({ state: "left" })).toBe("left");
    expect(stateOf({ state: "lapsed" })).toBe("lapsed");
    expect(stateOf({ state: "something new" })).toBe("live");
    expect(descendantsOf({})).toBe(0);
    expect(stateWords("live")).toBeNull();
    expect(stateWords("left")).toBe("Signed out");
    expect(howWords({ via: "token", madeBy: { kind: "person" } })).toBe("with the person token");
    expect(howWords({ via: "token", madeBy: { kind: "token", label: "orchestrator" } })).toBe(
      "with the token orchestrator",
    );
    expect(howWords({ via: "pairing", madeBy: { kind: "session", label: "Chrome on Mac" } })).toBe(
      "with a code or link from Chrome on Mac",
    );
    expect(howWords({ via: "passkey", madeBy: { kind: "passkey", label: "Pixel" } })).toBe(
      "with the passkey Pixel",
    );
    expect(
      howWords({
        via: "pairing",
        madeBy: { kind: "session", label: "Chrome on Mac", state: "left" },
      }),
    ).toBe("with a code or link from Chrome on Mac, now signed out");
    expect(howWords({ via: "pairing", madeBy: { kind: "passkey" } })).toBe(
      "with a code or link from a passkey",
    );
    expect(howWords({ via: "pairing", madeBy: { kind: "person" } })).toBe(
      "with a code or link from the person token",
    );
    expect(howWords({ via: "pairing" })).toBe("with a code or link");
    expect(makerWords({ kind: "session", id: 2, label: "Chrome on Android", state: "live" })).toBe(
      "by Chrome on Android",
    );
    expect(makerWords({ kind: "person" })).toBe("with the person token");
    expect(makerWords({ kind: "token", id: 1, label: "orchestrator" })).toBe(
      "with the token orchestrator",
    );
    expect(makerWords({ kind: "session", id: 2, label: "Chrome on Android" })).toBe(
      "by Chrome on Android, since thrown out",
    );
    expect(makerWords(undefined)).toBeNull();
    expect(thrownOutMaker({ kind: "session", id: 2, label: "Chrome on Android" })).toBe(
      "Chrome on Android",
    );
    expect(
      thrownOutMaker({ kind: "session", id: 2, label: "Chrome on Android", state: "left" }),
    ).toBeNull();
    // A revoked token keeps its name, so the data cannot tell; nothing is guessed.
    expect(thrownOutMaker({ kind: "token", id: 1, label: "orchestrator" })).toBeNull();
    expect(thrownOutMaker({ kind: "session", id: 2 })).toBeNull();
  });

  test("the question before a throw-out says how many others go, by kind when the lists agree", () => {
    expect(endingQuestion("device", { descendants: 0 })).toBeNull();
    expect(endingQuestion("passkey", {})).toBeNull();
    expect(endingQuestion("device", { descendants: 1 })).toBe(
      "Sign it out? 1 other device, passkey or token made from it will end too.",
    );
    expect(endingQuestion("device", { descendants: 3 })).toBe(
      "Sign it out? 3 other devices, passkeys and tokens made from it will end too.",
    );
    expect(endingQuestion("passkey", { descendants: 2 })).toBe(
      "Remove it? 2 other devices, passkeys and tokens made with it will end too.",
    );
    expect(endingQuestion("device", { descendants: 2, state: "left" } as never)).toBe(
      "Sign out everything from it? 2 devices, passkeys and tokens made from it will end.",
    );
    expect(endingQuestion("passkey", { descendants: 1 }, true)).toBe(
      "Remove it? 1 other device, passkey or token made with it will end too. This device is one of them, so it will be signed out too.",
    );
    const below = { devices: 2, passkeys: 0, tokens: 1 };
    expect(endingQuestion("device", { descendants: 3 }, false, below)).toBe(
      "Sign it out? 2 other devices and 1 token made from it will end too.",
    );
    expect(endingQuestion("token", { descendants: 3 }, false, below)).toBe(
      "Revoke it? 2 devices and 1 other token made with it will end too.",
    );
    expect(endingQuestion("token", { descendants: 0 }, false, below)).toBeNull();
    // Lists that disagree with the server are not trusted for the kinds.
    expect(endingQuestion("device", { descendants: 4 }, false, below)).toBe(
      "Sign it out? 4 other devices, passkeys and tokens made from it will end too.",
    );
  });

  test("what a throw-out did is said in one line, with nothing said about zero", () => {
    const below = { devices: 2, passkeys: 0, tokens: 1 };
    expect(throwOutWords("device", { ended: 3, pluginsOff: 1 }, below)).toBe(
      "Signed out. 2 other devices and 1 token ended with it, and 1 plugin was switched off.",
    );
    expect(throwOutWords("device", { ended: 0, pluginsOff: 0 })).toBe("Signed out.");
    expect(throwOutWords("passkey", { ended: 0, pluginsOff: 2 })).toBe(
      "Removed, and 2 plugins were switched off.",
    );
    expect(
      throwOutWords("token", { ended: 1, pluginsOff: 0 }, { devices: 1, passkeys: 0, tokens: 0 }),
    ).toBe("Revoked. 1 device ended with it.");
    expect(throwOutWords("passkey", { ended: 2, pluginsOff: 0 })).toBe(
      "Removed. 2 other devices, passkeys and tokens ended with it.",
    );
    expect(
      throwOutWords("device", { ended: 3, pluginsOff: 0 }, { devices: 1, passkeys: 1, tokens: 1 }),
    ).toBe("Signed out. 1 other device, 1 passkey and 1 token ended with it.");
    expect(throwOutWords("passkey", {})).toBe("Removed.");
  });

  test("what is below something is counted through devices that left, and a maker of this device ends it", () => {
    const rows = {
      sessions: [
        { id: 1, madeBy: { kind: "person" }, state: "left" },
        { id: 2, madeBy: { kind: "session", id: 1 }, state: "live" },
        { id: 3, madeBy: { kind: "token", id: 9 }, state: "live" },
      ],
      passkeys: [{ id: 7, madeBy: { kind: "session", id: 2 } }],
      tokens: [{ id: 9, madeBy: { kind: "session", id: 1 } }],
    } as const;
    expect(belowOf({ kind: "session", id: 1 }, rows)).toEqual({
      devices: 2,
      passkeys: 1,
      tokens: 1,
    });
    expect(belowOf({ kind: "token", id: 9 }, rows)).toEqual({ devices: 1, passkeys: 0, tokens: 0 });
    expect(endsDevice({ kind: "token", id: 9 }, 3, rows)).toBe(true);
    const chain = {
      sessions: [
        { id: 1, madeBy: { kind: "person" } },
        { id: 2, madeBy: { kind: "session", id: 1 } },
        { id: 3, madeBy: { kind: "passkey", id: 7 } },
      ],
      passkeys: [{ id: 7, madeBy: { kind: "session", id: 2 } }],
    } as const;
    expect(endsDevice({ kind: "session", id: 1 }, 3, chain)).toBe(true);
    expect(endsDevice({ kind: "passkey", id: 7 }, 3, chain)).toBe(true);
    expect(endsDevice({ kind: "session", id: 3 }, 3, chain)).toBe(true);
    expect(endsDevice({ kind: "session", id: 2 }, 1, chain)).toBe(false);
    expect(endsDevice({ kind: "session", id: 1 }, undefined, chain)).toBe(false);
  });
});

describe("what a new device may do", () => {
  test("a new device gets the caller's scopes without ask, and admin only when allowed and held", () => {
    expect(pairingScopes(["ask", "review", "answer", "watch", "admin"], false)).toEqual([
      "review",
      "answer",
      "watch",
    ]);
    expect(pairingScopes(["ask", "review", "answer", "watch", "admin"], true)).toEqual([
      "review",
      "answer",
      "watch",
      "admin",
    ]);
    expect(offersSettings(["review", "answer", "watch", "admin"])).toBe(true);
    expect(offersSettings(["review", "answer", "watch"])).toBe(false);
    expect(pairingScopes(["answer", "watch"], true)).toEqual(["answer", "watch"]);
  });
});
