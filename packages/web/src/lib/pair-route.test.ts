import { describe, expect, test } from "bun:test";
import { createPairOnce, PAIR_PATH, pairStart, takeSecret } from "./pair-route.ts";

const SECRET = "Scd6eNUYdzaA9mEE9vCt2cxyBpsCq4Zk";

/** A fake address and history that write down every read of the hash and every change. */
function fake(pathname: string, hash: string) {
  const steps: string[] = [];
  let current = { pathname, hash };
  const location = {
    get pathname() {
      return current.pathname;
    },
    get hash() {
      steps.push(`read hash ${current.hash}`);
      return current.hash;
    },
  };
  const history = {
    replaceState(_data: unknown, _unused: string, url?: string) {
      steps.push(`replaceState ${url}`);
      current = { pathname: url ?? current.pathname, hash: "" };
    },
  };
  return { location, history, steps, address: () => current.pathname + current.hash };
}

describe("/pair", () => {
  test("D1: the secret is read from the hash once and the address cleared before anything else", () => {
    const page = fake("/pair", `#${SECRET}`);
    const secret = takeSecret(page.location, page.history);
    expect(secret).toBe(SECRET);
    expect(page.steps).toEqual([`read hash #${SECRET}`, "replaceState /pair"]);
    expect(page.address()).toBe(PAIR_PATH);
    // Reading the address again finds nothing.
    expect(takeSecret(page.location, page.history)).toBeNull();
  });

  test("D1: a malformed or missing secret is dropped, and the address is still cleared", () => {
    for (const hash of ["", "#", "#short", `#${SECRET}?x=1`, `#${SECRET}/..`]) {
      const page = fake("/pair", hash);
      expect(takeSecret(page.location, page.history)).toBeNull();
      expect(page.address()).toBe(PAIR_PATH);
    }
  });

  test("D1: on any other page the address is left alone and the hash is not read", () => {
    const page = fake("/review", `#${SECRET}`);
    expect(takeSecret(page.location, page.history)).toBeNull();
    expect(page.steps).toEqual([]);
  });

  test("D1: a signed-in device keeps the link unspent; a framed page waits for a tap", () => {
    expect(pairStart({ signedIn: true, secret: true, framed: false })).toBe("already");
    expect(pairStart({ signedIn: false, secret: true, framed: false })).toBe("send");
    expect(pairStart({ signedIn: false, secret: true, framed: true })).toBe("confirm");
    expect(pairStart({ signedIn: false, secret: false, framed: false })).toBe("missing");
  });

  test("D3: the secret is sent once, in what the sender is handed, and then forgotten", async () => {
    const once = createPairOnce(SECRET);
    const sent: string[] = [];
    const post = async (secret: string) => {
      sent.push(secret);
      return { ok: true };
    };
    const first = once.send(post);
    const second = once.send(post);
    expect(second).toBe(first);
    await first;
    expect(sent).toEqual([SECRET]);
    // Nothing in the holder still names it.
    expect(JSON.stringify(once)).not.toContain(SECRET);
  });

  test("D3: a dropped secret is never sent, and nothing is kept in storage", () => {
    const writes: string[] = [];
    const storage = { setItem: (key: string) => writes.push(key) };
    Object.assign(globalThis, { localStorage: storage, sessionStorage: storage });
    try {
      const once = createPairOnce(SECRET);
      once.drop();
      expect(once.has).toBe(false);
      expect(once.send(async () => 1)).toBeNull();
      expect(writes).toEqual([]);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
      Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });
});
