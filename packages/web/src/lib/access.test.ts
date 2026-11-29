import { describe, expect, test } from "bun:test";
import { PATHS } from "@showby/protocol";
import { ACCESS_ENDED, createAccessWatch, isSignInPath } from "./access.ts";

function watch() {
  let told = 0;
  const access = createAccessWatch(() => told++);
  return { access, told: () => told };
}

describe("being signed out from elsewhere", () => {
  test("D4: a live socket closed with 4001 signs this device out once and is not reopened", () => {
    const { access, told } = watch();
    access.signedIn();
    expect(access.socketClosed(ACCESS_ENDED)).toBe(true);
    expect(access.state).toBe("out");
    expect(access.socketClosed(ACCESS_ENDED)).toBe(true);
    expect(told()).toBe(1);
  });

  test("D4: any other close is a dropped connection: reconnect, still signed in", () => {
    const { access, told } = watch();
    access.signedIn();
    for (const code of [1000, 1001, 1006, 1011]) expect(access.socketClosed(code)).toBe(false);
    expect(access.state).toBe("in");
    expect(told()).toBe(0);
  });

  test("D4: a 401 from any operation signs this device out, once", () => {
    const { access, told } = watch();
    access.signedIn();
    access.response("/api/queue", 401);
    access.response("/api/me", 401);
    access.response("http://showby.test/api/events", 401);
    expect(told()).toBe(1);
  });

  test("D4: a 401 from a sign-in route is a wrong code or token, not a sign-out", () => {
    const { access, told } = watch();
    access.signedIn();
    for (const path of [PATHS.session, PATHS.pair, PATHS.passkeyOptions, PATHS.passkeyVerify]) {
      expect(isSignInPath(path)).toBe(true);
      access.response(path, 401);
    }
    expect(told()).toBe(0);
  });

  test("D4: before this load signed in, a 401 is the sign-in screen, not the signed-out line", () => {
    const { access, told } = watch();
    access.response("/api/me", 401);
    access.socketClosed(ACCESS_ENDED);
    expect(told()).toBe(0);
    expect(access.state).toBe("unknown");
  });

  test("D4: signing in again starts watching afresh", () => {
    const { access, told } = watch();
    access.signedIn();
    access.response("/api/queue", 401);
    access.signedIn();
    access.response("/api/queue", 200);
    expect(access.state).toBe("in");
    access.response("/api/queue", 401);
    expect(told()).toBe(2);
  });
});
