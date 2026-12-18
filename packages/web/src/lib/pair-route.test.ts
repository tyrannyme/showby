import { describe, expect, test } from "bun:test";
import { SHARED_PATH } from "@showby/protocol";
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
  test("the secret is read from the hash once and the address cleared before anything else", () => {
    const page = fake("/pair", `#${SECRET}`);
    const secret = takeSecret(page.location, page.history);
    expect(secret).toBe(SECRET);
    expect(page.steps).toEqual([`read hash #${SECRET}`, "replaceState /pair"]);
    expect(page.address()).toBe(PAIR_PATH);
    // Reading the address again finds nothing.
    expect(takeSecret(page.location, page.history)).toBeNull();
  });

  test("a malformed or missing secret is dropped with the address cleared; on any other page the hash is not read", () => {
    for (const hash of ["", "#", "#short", `#${SECRET}?x=1`, `#${SECRET}/..`]) {
      const page = fake("/pair", hash);
      expect(takeSecret(page.location, page.history)).toBeNull();
      expect(page.address()).toBe(PAIR_PATH);
    }
    const page = fake("/review", `#${SECRET}`);
    expect(takeSecret(page.location, page.history)).toBeNull();
    expect(page.steps).toEqual([]);
  });

  test("a shared link's secret is taken the same way from /shared, and only there", () => {
    const page = fake("/shared", `#${SECRET}`);
    expect(takeSecret(page.location, page.history, SHARED_PATH)).toBe(SECRET);
    expect(page.address()).toBe(SHARED_PATH);
    const pair = fake("/pair", `#${SECRET}`);
    expect(takeSecret(pair.location, pair.history, SHARED_PATH)).toBeNull();
    expect(pair.steps).toEqual([]);
  });

  test("a shared link pasted with capitals, spaces or a full stop still gives its secret", () => {
    const secret = "k7mq-3xht-9pwd-r4sn-bf2e";
    for (const hash of [
      `#${secret}`,
      `#${secret}.`,
      `#${secret.toUpperCase()}`,
      `#%20${secret.replaceAll("-", "%20")}%20`,
    ]) {
      const page = fake("/shared", hash);
      expect(takeSecret(page.location, page.history, SHARED_PATH)).toBe(secret);
    }
  });

  test("a signed-in device keeps the link unspent; a framed page waits for a tap", () => {
    expect(pairStart({ signedIn: true, secret: true, framed: false })).toBe("already");
    expect(pairStart({ signedIn: false, secret: true, framed: false })).toBe("send");
    expect(pairStart({ signedIn: false, secret: true, framed: true })).toBe("confirm");
    expect(pairStart({ signedIn: false, secret: false, framed: false })).toBe("missing");
  });

  test("the secret is sent once, in what the sender is handed, and then forgotten", async () => {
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

  test("a dropped secret is never sent, and nothing is kept in storage", () => {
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
