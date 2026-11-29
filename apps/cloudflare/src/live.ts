// The bookkeeping of live sockets, kept apart from the Durable Object so it
// can be tested without the Workers runtime. Each socket carries tags: what
// its browser shows the person, and the access that opened it.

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

/** True when an open socket whose access still works shows the person this scope. */
export function looking<S>(
  sockets: readonly S[],
  tagsOf: (socket: S) => readonly string[],
  isOpen: (socket: S) => boolean,
  valid: (key: string) => boolean,
): boolean {
  return sockets.some((socket) => {
    const key = accessOf(tagsOf(socket));
    return isOpen(socket) && key !== null && valid(key);
  });
}
