import { describe, expect, test } from "bun:test";
import { qr, type Pairing } from "@showby/protocol";
import {
  countdown,
  descendantsOf,
  endedWords,
  endingQuestion,
  endsDevice,
  howWords,
  madeByWords,
  PAIRING_MS,
  type PairingState,
  pairedLabel,
  qrPath,
  secondsLeft,
  stateOf,
  stateWords,
  stepPairing,
} from "./pairing.ts";

const PAIRING: Pairing = {
  code: "K7MW-3QXP",
  url: "https://showby.test/pair#Scd6eNUYdzaA9mEE9vCt2cxyBpsCq4Zk",
  expiresAt: "2026-11-29T12:10:00.000Z",
};

function waiting(now = 1000): PairingState {
  const started = stepPairing({ phase: "idle" }, { type: "start" });
  return stepPairing(started, { type: "started", pairing: PAIRING, now });
}

describe("the pairing panel", () => {
  test("D1: starting shows the pairing and waits, ten minutes by this device's clock", () => {
    const state = waiting(1000);
    expect(state).toEqual({ phase: "waiting", pairing: PAIRING, deadline: 1000 + PAIRING_MS });
    expect(secondsLeft(state, 1000)).toBe(600);
    expect(countdown(secondsLeft(state, 1000))).toBe("10:00");
    expect(countdown(secondsLeft(state, 1000 + 19_500))).toBe("9:41");
  });

  test("D1: the other device signing in turns it to used, with that device's name", () => {
    const used = stepPairing(waiting(), { type: "paired", label: "Safari on iPhone" });
    expect(used).toEqual({ phase: "used", label: "Safari on iPhone" });
    // A late tick does not undo it.
    expect(stepPairing(used, { type: "tick", now: Number.MAX_SAFE_INTEGER })).toBe(used);
  });

  test("D3: ten minutes unused and it lapses; a tick before that changes nothing", () => {
    const state = waiting(0);
    expect(stepPairing(state, { type: "tick", now: PAIRING_MS - 1 })).toBe(state);
    expect(stepPairing(state, { type: "tick", now: PAIRING_MS })).toEqual({ phase: "lapsed" });
    expect(stepPairing({ phase: "lapsed" }, { type: "paired", label: "x" })).toEqual({
      phase: "lapsed",
    });
  });

  test("D1: an answer to a start that was closed is dropped; a refusal is shown", () => {
    const closed = stepPairing({ phase: "starting" }, { type: "close" });
    expect(stepPairing(closed, { type: "started", pairing: PAIRING, now: 0 })).toEqual({
      phase: "idle",
    });
    const error = new Error("At most 20 pairings");
    expect(stepPairing({ phase: "starting" }, { type: "failed", error })).toEqual({
      phase: "failed",
      error,
    });
    // A pairing event while nothing is shown is not ours.
    expect(stepPairing({ phase: "idle" }, { type: "paired", label: "x" })).toEqual({
      phase: "idle",
    });
  });

  test("D1: only device.paired names a device, and an unnamed one is still told", () => {
    expect(pairedLabel({ type: "device.paired", data: { label: "Chrome on Pixel" } })).toBe(
      "Chrome on Pixel",
    );
    expect(pairedLabel({ type: "device.paired", data: {} })).toBe("A new device");
    expect(pairedLabel({ type: "ask.created", data: { label: "x" } })).toBeNull();
  });

  test("D1: the QR is drawn from whole modules offset by the quiet zone", () => {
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
  test("D4: rows without the new fields read as live, with nothing below them", () => {
    expect(stateOf({})).toBe("live");
    expect(stateOf({ state: "left" })).toBe("left");
    expect(stateOf({ state: "lapsed" })).toBe("lapsed");
    expect(stateOf({ state: "something new" })).toBe("live");
    expect(descendantsOf({})).toBe(0);
    expect(descendantsOf({ descendants: "3" })).toBe(0);
    expect(madeByWords({})).toBeNull();
    expect(stateWords("live")).toBeNull();
    expect(stateWords("left")).toBe("Signed out");
  });

  test("D4: where a device came from, including a maker that has since left", () => {
    expect(madeByWords({ madeBy: { kind: "person" } })).toBe("from the person token");
    expect(madeByWords({ madeBy: { kind: "token", label: "orchestrator" } })).toBe(
      "from the token orchestrator",
    );
    expect(madeByWords({ madeBy: { kind: "session", label: "Chrome on Mac" } })).toBe(
      "from Chrome on Mac",
    );
    expect(
      madeByWords({ madeBy: { kind: "session", label: "Chrome on Mac", state: "left" } }),
    ).toBe("from Chrome on Mac, now signed out");
    expect(madeByWords({ madeBy: { kind: "passkey" } })).toBe("from a passkey");
  });

  test("D4: how a device got in and from what reads as one phrase", () => {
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
    expect(howWords({ via: "pairing" })).toBe("with a code or link");
  });

  test("D4: nothing is asked when nothing else goes with it", () => {
    expect(endingQuestion("device", { descendants: 0 })).toBeNull();
    expect(endingQuestion("passkey", {})).toBeNull();
  });

  test("D4: before throwing out, the question says how many others go with it", () => {
    expect(endingQuestion("device", { descendants: 1 })).toBe(
      "Sign it out? 1 other device or passkey signed in from it will end too.",
    );
    expect(endingQuestion("device", { descendants: 3 })).toBe(
      "Sign it out? 3 other devices and passkeys signed in from it will end too.",
    );
    expect(endingQuestion("passkey", { descendants: 2 })).toBe(
      "Remove it? 2 other devices and passkeys signed in with it will end too.",
    );
    expect(endingQuestion("device", { descendants: 2, state: "left" } as never)).toBe(
      "Sign out everything from it? 2 devices and passkeys signed in from it will end.",
    );
    expect(endingQuestion("passkey", { descendants: 1 }, true)).toBe(
      "Remove it? 1 other device or passkey signed in with it will end too. This device is one of them, so it will be signed out too.",
    );
  });

  test("D4: what ended is said in one line", () => {
    expect(endedWords("device", 0)).toBe("Signed out.");
    expect(endedWords("device", 2)).toBe("Signed out, with 2 other devices and passkeys.");
    expect(endedWords("passkey", 1)).toBe("Removed, with 1 other device or passkey.");
    expect(endedWords("passkey", undefined)).toBe("Removed.");
  });

  test("D4: throwing out a maker of this device, however far up, ends this device", () => {
    const rows = {
      sessions: [
        { id: 1, madeBy: { kind: "person" } },
        { id: 2, madeBy: { kind: "session", id: 1 } },
        { id: 3, madeBy: { kind: "passkey", id: 7 } },
      ],
      passkeys: [{ id: 7, madeBy: { kind: "session", id: 2 } }],
    };
    expect(endsDevice({ kind: "session", id: 1 }, 3, rows)).toBe(true);
    expect(endsDevice({ kind: "passkey", id: 7 }, 3, rows)).toBe(true);
    expect(endsDevice({ kind: "session", id: 3 }, 3, rows)).toBe(true);
    expect(endsDevice({ kind: "session", id: 2 }, 1, rows)).toBe(false);
    expect(endsDevice({ kind: "session", id: 1 }, undefined, rows)).toBe(false);
  });
});
