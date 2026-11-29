// When the page holds its live socket open. It holds it whether the page is
// shown or hidden, so a background tab keeps hearing about changes and its
// icon and title stay true (tab-badge.ts). An open socket does not mean someone
// is looking: that is carried as beats on it, which stop while the page is
// hidden (presence.ts).
//
// The page being frozen or left (pagehide, freeze) closes it, since the browser
// is about to stop the page anyway. Coming back (pageshow, resume, or being
// shown) opens it again and refetches, since events were missed meanwhile.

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
