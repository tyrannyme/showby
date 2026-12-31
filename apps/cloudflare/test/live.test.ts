import { describe, expect, test } from "bun:test";
import { presenceLimits } from "@showby/server";
import {
  accessOf,
  accessTag,
  attachmentOf,
  endedSockets,
  lookers,
  takeBeat,
  viewingTag,
} from "../src/live.ts";

/** A socket as the hibernation API gives it: tags, and an attachment kept across hibernation. */
interface Fake {
  tags: string[];
  open: boolean;
  attachment?: unknown;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

function fakeSocket(tags: string[], label = "Chrome on Linux", open = true): Fake {
  return {
    tags,
    open,
    // structuredClone, as the runtime copies an attachment rather than keeping the object.
    attachment: structuredClone({ label }),
    deserializeAttachment() {
      return structuredClone(this.attachment ?? null);
    },
    serializeAttachment(value) {
      this.attachment = structuredClone(value);
    },
  };
}

const limits = presenceLimits({});
const T = 5_000_000;

const tagsOf = (socket: Fake) => socket.tags;
const isOpen = (socket: Fake) => socket.open;
const notEnded = (key: string) => key !== "session:4" && key !== "token:2";

describe("live sockets on Cloudflare", () => {
  const phone = fakeSocket([viewingTag("answer"), accessTag("session:4")]);
  const laptop = fakeSocket([viewingTag("answer"), accessTag("session:5")]);
  const waker = fakeSocket([accessTag("token:2")]);
  const old = fakeSocket([viewingTag("answer")]);

  test("a socket remembers the access that opened it, and once that ends it is closed and no longer counts as looking", () => {
    {
      // a socket remembers the access that opened it
      expect(accessOf(phone.tags)).toBe("session:4");
      expect(accessOf(old.tags)).toBeNull();
    }
    {
      // sockets whose session or token ended are the ones closed, with any that recorded no access
      expect(endedSockets([phone, laptop, waker, old], tagsOf, notEnded)).toEqual([
        phone,
        waker,
        old,
      ]);
    }
    {
      // a signed-out browser's socket no longer counts as the person looking
      const here = fakeSocket([viewingTag("answer"), accessTag("session:4")]);
      takeBeat(here, '{"type":"here","idle":0}', tagsOf, T);
      expect(lookers([here], tagsOf, isOpen, () => true, T, limits)).toHaveLength(1);
      expect(lookers([here], tagsOf, isOpen, (key) => key !== "session:4", T, limits)).toEqual([]);
      const closed = { ...here, open: false };
      expect(lookers([closed], tagsOf, isOpen, () => true, T, limits)).toEqual([]);
      const untagged = fakeSocket([viewingTag("answer")]);
      takeBeat(untagged, '{"type":"here","idle":0}', tagsOf, T);
      expect(lookers([untagged], tagsOf, isOpen, () => true, T, limits)).toEqual([]);
    }
  });

  test("a socket looks only while its beats, kept across hibernation, are recent and report recent input, and nothing else on it changes that", () => {
    {
      // an open browser socket that sends no beats is not looking
      const quiet = fakeSocket([viewingTag("answer"), accessTag("session:5")]);
      expect(lookers([quiet], tagsOf, isOpen, () => true, T, limits)).toEqual([]);
    }
    {
      // a beat is kept in the socket's attachment, so it survives hibernation, and lapses after 75 seconds
      const tab = fakeSocket([viewingTag("answer"), viewingTag("review"), accessTag("session:5")]);
      const heard = takeBeat(tab, '{"type":"here","idle":1000}', tagsOf, T);
      expect(heard).toEqual({ scopes: ["answer", "review"], beat: { type: "here", idle: 1000 } });
      expect(attachmentOf(tab)).toEqual({
        label: "Chrome on Linux",
        presence: { beatAt: T, inputAt: T - 1000 },
      });
      // Woken from hibernation: a fresh object over the same attachment.
      const woken = { ...tab };
      expect(lookers([woken], tagsOf, isOpen, () => true, T + 74_999, limits)).toEqual([
        { label: "Chrome on Linux", scopes: ["answer", "review"], until: T + 75_000 },
      ]);
      expect(lookers([woken], tagsOf, isOpen, () => true, T + 75_000, limits)).toEqual([]);
    }
    {
      // "away" ends presence at once; input past two minutes does too, though the tab is still visible
      const tab = fakeSocket([viewingTag("answer"), accessTag("session:5")]);
      takeBeat(tab, '{"type":"here","idle":0}', tagsOf, T);
      takeBeat(tab, '{"type":"away","idle":4000}', tagsOf, T + 1000);
      expect(attachmentOf(tab).presence).toBeNull();
      expect(lookers([tab], tagsOf, isOpen, () => true, T + 1000, limits)).toEqual([]);

      takeBeat(tab, '{"type":"here","idle":119000}', tagsOf, T);
      expect(lookers([tab], tagsOf, isOpen, () => true, T + 999, limits)).toHaveLength(1);
      expect(lookers([tab], tagsOf, isOpen, () => true, T + 1000, limits)).toEqual([]);
    }
    {
      // the waker's socket and anything that is not a beat change nothing
      const bot = fakeSocket([accessTag("token:7")]);
      expect(takeBeat(bot, '{"type":"here","idle":0}', tagsOf, T)).toBeNull();
      expect(attachmentOf(bot).presence).toBeUndefined();
      const tab = fakeSocket([viewingTag("answer"), accessTag("session:5")]);
      expect(takeBeat(tab, "hello", tagsOf, T)).toBeNull();
      expect(takeBeat(tab, new ArrayBuffer(8), tagsOf, T)).toBeNull();
      expect(attachmentOf(tab).presence).toBeUndefined();
    }
  });
});
