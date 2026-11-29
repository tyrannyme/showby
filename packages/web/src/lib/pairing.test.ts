import { describe, expect, test } from "bun:test";
import { qr, type Pairing } from "@showby/protocol";
import {
  countdown,
  descendantsOf,
  belowOf,
  endingQuestion,
  endsDevice,
  howWords,
  madeByWords,
  makerWords,
  offersSettings,
  PAIRING_MS,
  type PairingState,
  pairedLabel,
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
  });

  test("D4: the question names each kind when the page's lists add up to the server's count", () => {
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

  test("D4: what a throw-out did is said in one line, with nothing said about zero", () => {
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

  test("D4: what sits below something is counted by kind, through devices that left", () => {
    const rows = {
      sessions: [
        { id: 1, madeBy: { kind: "person" }, state: "left" },
        { id: 2, madeBy: { kind: "session", id: 1 }, state: "live" },
        { id: 3, madeBy: { kind: "token", id: 9 }, state: "live" },
      ],
      passkeys: [{ id: 7, madeBy: { kind: "session", id: 2 } }],
      tokens: [{ id: 9, madeBy: { kind: "session", id: 1 } }],
    };
    expect(belowOf({ kind: "session", id: 1 }, rows)).toEqual({
      devices: 2,
      passkeys: 1,
      tokens: 1,
    });
    expect(belowOf({ kind: "token", id: 9 }, rows)).toEqual({ devices: 1, passkeys: 0, tokens: 0 });
    expect(endsDevice({ kind: "token", id: 9 }, 3, rows)).toBe(true);
  });

  test("D4: who made a token or a plugin, and a device maker that was thrown out", () => {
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

describe("what a new device may do", () => {
  test("D1: by default a new device gets the caller's scopes without ask and admin", () => {
    expect(pairingScopes(["ask", "review", "answer", "watch", "admin"], false)).toEqual([
      "review",
      "answer",
      "watch",
    ]);
  });

  test("D1: letting it change settings adds admin, never ask", () => {
    expect(pairingScopes(["ask", "review", "answer", "watch", "admin"], true)).toEqual([
      "review",
      "answer",
      "watch",
      "admin",
    ]);
  });

  test("D1: the choice is offered only by a device that has admin to give", () => {
    expect(offersSettings(["review", "answer", "watch", "admin"])).toBe(true);
    expect(offersSettings(["review", "answer", "watch"])).toBe(false);
    expect(pairingScopes(["answer", "watch"], true)).toEqual(["answer", "watch"]);
  });
});
