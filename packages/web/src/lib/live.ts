// The live socket stays open shown or hidden, so a background tab's badge stays
// true. Frozen or left closes it; coming back opens it and refetches.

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
