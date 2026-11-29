// The bookkeeping of live sockets, kept apart from the Durable Object so it
// can be tested without the Workers runtime. Each socket carries tags: what
// its browser shows the person, and the access that opened it; its attachment
// carries the device's name and whether the person is at that page (N2).
import { type LiveBeat, readBeat } from "@showby/protocol";
import {
  type Looking,
  lookingNow,
  type Presence,
  presenceAfter,
  type PresenceLimits,
  type WatchScope,
} from "@showby/server";

/** The tag on a live socket whose browser shows the person this scope. */
export const viewingTag = (scope: "answer" | "review") => `viewing:${scope}`;

const ACCESS = "access:";

/** The tag that records what gave a socket access, as the app's accessKey says. */
export const accessTag = (key: string) => `${ACCESS}${key}`;

/** The access a socket was opened with, from its tags, or null if it has none. */
export function accessOf(tags: readonly string[]): string | null {
  const tag = tags.find((each) => each.startsWith(ACCESS));
  return tag ? tag.slice(ACCESS.length) : null;
}

/** Sockets whose access has ended, or that never recorded one: close these. */
export function endedSockets<S>(
  sockets: readonly S[],
  tagsOf: (socket: S) => readonly string[],
  valid: (key: string) => boolean,
): S[] {
  return sockets.filter((socket) => {
    const key = accessOf(tagsOf(socket));
    return key === null || !valid(key);
  });
}

/** The scopes a socket's browser shows the person, from its tags. */
export function viewingOf(tags: readonly string[]): WatchScope[] {
  return (["answer", "review"] as const).filter((scope) => tags.includes(viewingTag(scope)));
}

/**
 * What a socket keeps across hibernation besides its tags: its device's name,
 * and its presence while the person is at that page. It lives in memory with
 * the socket (serializeAttachment), never in storage.
 */
export interface Attachment {
  label: string;
  presence?: Presence | null;
}

/** The hibernation API's per-socket attachment, as these functions use it. */
export interface Attached {
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

export function attachmentOf(socket: Attached): Attachment {
  const value = socket.deserializeAttachment() as Partial<Attachment> | null;
  return { label: typeof value?.label === "string" ? value.label : "", presence: value?.presence };
}

/**
 * A message from a socket: when it is a beat from a browser that shows the
 * person something, its presence is stored on the socket and the beat is
 * returned with the scopes, for the app's `heard`. Anything else is ignored.
 */
export function takeBeat<S extends Attached>(
  socket: S,
  message: unknown,
  tagsOf: (socket: S) => readonly string[],
  now: number,
): { scopes: WatchScope[]; beat: LiveBeat } | null {
  const beat = readBeat(message);
  const scopes = viewingOf(tagsOf(socket));
  if (!beat || scopes.length === 0) return null;
  socket.serializeAttachment({ ...attachmentOf(socket), presence: presenceAfter(beat, now) });
  return { scopes, beat };
}

/** The devices in use now: open sockets whose access still works and whose presence has not lapsed. */
export function lookers<S extends Attached>(
  sockets: readonly S[],
  tagsOf: (socket: S) => readonly string[],
  isOpen: (socket: S) => boolean,
  valid: (key: string) => boolean,
  now: number,
  limits: PresenceLimits,
): Looking[] {
  return sockets.flatMap((socket) => {
    const tags = tagsOf(socket);
    const key = accessOf(tags);
    if (!isOpen(socket) || key === null || !valid(key)) return [];
    const { label, presence } = attachmentOf(socket);
    const looking = lookingNow({ label, viewing: viewingOf(tags), presence }, now, limits);
    return looking ? [looking] : [];
  });
}
