// When the page holds its live socket open: shown or hidden, so a background
// tab's badge stays true (tab-badge.ts); someone looking is told by beats on it
// (presence.ts). Frozen or left closes it, as the browser is about to stop the
// page; coming back opens it again and refetches what was missed.

/** open: holding the socket. closed: put away. */
export type LivePhase = "open" | "closed";

/** back: pageshow, resume or visibilitychange. put-away: pagehide or freeze. */
export type LiveSignal = "back" | "put-away";

export interface LiveStep {
  phase: LivePhase;
  /** Close the socket and do not reconnect. */
  disconnect?: true;
  /** Open the socket again and refetch what the page shows. */
  reconnect?: true;
}

export function stepLive(phase: LivePhase, signal: LiveSignal): LiveStep {
  if (phase === "open")
    return signal === "put-away" ? { phase: "closed", disconnect: true } : { phase };
  return signal === "back" ? { phase: "open", reconnect: true } : { phase };
}
