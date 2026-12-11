// The live socket stays open shown or hidden, so a background tab's badge stays
// true. Frozen or left closes it; coming back opens it, and any open after a
// socket was lost refetches, since events may have been missed meanwhile.

/** open: holding the socket. closed: put away. */
export type LivePhase = "open" | "closed";

/** back: pageshow, resume or visibilitychange. put-away: pagehide or freeze. */
export type LiveSignal = "back" | "put-away";

export interface LiveStep {
  phase: LivePhase;
  /** Close the socket and do not reconnect. */
  disconnect?: true;
  /** Open the socket again; opening it refetches what the page shows. */
  reconnect?: true;
}

export function stepLive(phase: LivePhase, signal: LiveSignal): LiveStep {
  if (phase === "open")
    return signal === "put-away" ? { phase: "closed", disconnect: true } : { phase };
  return signal === "back" ? { phase: "open", reconnect: true } : { phase };
}

/** opened: a socket opened. lost: one closed, by the network, the server or the page. */
export type SocketChange = "opened" | "lost";

/**
 * missed: a socket was lost since the last open, so events may have gone by.
 * The first open after page load refetches nothing; the page has just loaded.
 */
export function stepSocket(
  missed: boolean,
  change: SocketChange,
): { missed: boolean; refetch?: true } {
  if (change === "lost") return { missed: true };
  return missed ? { missed: false, refetch: true } : { missed: false };
}
