// What a host keeps per live socket, and who that makes "looking".
import { describe, expect, test } from "bun:test";
import { PRESENCE, readBeat } from "@showby/protocol";
import { lookingNow, presenceAfter, presenceLimits } from "../src/presence.ts";

const limits = presenceLimits({});
const T = 1_000_000;

describe("presence on the host", () => {
  test('a device looks only after a beat from a page in use, until 75 seconds after it or two minutes after its input, never after "away"', () => {
    {
      // a beat from a page in use makes its device look, with its name and scopes
      const presence = presenceAfter({ type: "here", idle: 3_000 }, T);
      expect(presence).toEqual({ beatAt: T, inputAt: T - 3_000 });
      expect(
        lookingNow({ label: "Chrome on Linux", viewing: ["answer"], presence }, T, limits),
      ).toEqual({ label: "Chrome on Linux", scopes: ["answer"], until: T + PRESENCE.ttlMs });
    }
    {
      // presence expires 75 seconds after the last beat
      const presence = presenceAfter({ type: "here", idle: 0 }, T);
      const socket = { label: "Chrome on Linux", viewing: ["answer" as const], presence };
      expect(lookingNow(socket, T + 74_999, limits)).not.toBeNull();
      expect(lookingNow(socket, T + 75_000, limits)).toBeNull();
    }
    {
      // a tab left open is not someone looking, however fresh its beat
      const presence = presenceAfter({ type: "here", idle: 100_000 }, T);
      const socket = { label: "Chrome on Linux", viewing: ["answer" as const], presence };
      expect(lookingNow(socket, T + 19_999, limits)?.until).toBe(T + 20_000);
      expect(lookingNow(socket, T + 20_000, limits)).toBeNull();
    }
    {
      // "away", no beat at all, or a socket that shows nothing is not looking
      expect(presenceAfter({ type: "away", idle: 0 }, T)).toBeNull();
      const here = presenceAfter({ type: "here", idle: 0 }, T);
      expect(lookingNow({ label: "x", viewing: ["answer"], presence: null }, T, limits)).toBeNull();
      expect(lookingNow({ label: "x", viewing: ["answer"] }, T, limits)).toBeNull();
      // The waker's socket (no Origin) shows nothing, so even a beat from it does not count.
      expect(lookingNow({ label: "x", viewing: [], presence: here }, T, limits)).toBeNull();
    }
  });

  test("beats are read strictly, and tests can shorten the limits from the host's environment", () => {
    {
      expect(readBeat('{"type":"here","ask":8}')).toEqual({ type: "here", idle: 0, ask: 8 });
      expect(readBeat('{"type":"away","ask":8}')).toEqual({ type: "away", idle: 0 });
      // beats are read strictly; anything else on the socket is ignored
      expect(readBeat('{"type":"here","idle":1200.4}')).toEqual({ type: "here", idle: 1200 });
      expect(readBeat('{"type":"away"}')).toEqual({ type: "away", idle: 0 });
      expect(readBeat('{"type":"here","idle":-5}')).toEqual({ type: "here", idle: 0 });
      expect(readBeat('{"type":"other"}')).toBeNull();
      expect(readBeat("not json")).toBeNull();
      expect(readBeat(new Uint8Array(4))).toBeNull();
      expect(readBeat(`{"type":"here","pad":"${"x".repeat(300)}"}`)).toBeNull();
    }
    {
      // tests can shorten the limits from the host's environment
      expect(presenceLimits({})).toEqual({ ttlMs: 75_000, idleMs: 120_000 });
      expect(presenceLimits({ beatSeconds: "2" })).toEqual({
        ttlMs: 5_000,
        idleMs: 120_000,
      });
      expect(presenceLimits({ beatSeconds: "nope" })).toEqual(presenceLimits({}));
    }
  });
});
