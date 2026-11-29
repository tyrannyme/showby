import { describe, expect, test } from "bun:test";
import { accessOf, accessTag, endedSockets, looking, viewingTag } from "../src/live.ts";

interface Fake {
  tags: string[];
  open: boolean;
}

const tagsOf = (socket: Fake) => socket.tags;
const isOpen = (socket: Fake) => socket.open;
const notEnded = (key: string) => key !== "session:4" && key !== "token:2";

describe("live sockets on Cloudflare", () => {
  const phone: Fake = { tags: [viewingTag("answer"), accessTag("session:4")], open: true };
  const laptop: Fake = { tags: [viewingTag("answer"), accessTag("session:5")], open: true };
  const waker: Fake = { tags: [accessTag("token:2")], open: true };
  const old: Fake = { tags: [viewingTag("answer")], open: true };

  test("a socket remembers the access that opened it", () => {
    expect(accessOf(phone.tags)).toBe("session:4");
    expect(accessOf(old.tags)).toBeNull();
  });

  test("D4: sockets whose session or token ended are the ones closed, with any that recorded no access", () => {
    expect(endedSockets([phone, laptop, waker, old], tagsOf, notEnded)).toEqual([
      phone,
      waker,
      old,
    ]);
  });

  test("D4: a signed-out browser's socket no longer counts as the person looking", () => {
    expect(looking([phone], tagsOf, isOpen, () => true)).toBe(true);
    expect(looking([phone], tagsOf, isOpen, (key) => key !== "session:4")).toBe(false);
    expect(looking([old], tagsOf, isOpen, () => true)).toBe(false);
    expect(looking([{ ...laptop, open: false }], tagsOf, isOpen, () => true)).toBe(false);
  });
});
