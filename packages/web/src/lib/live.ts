// When the page holds its live socket open. The server sends no notification
// while a browser holds that socket (N2), so a page that is put away must let
// go of it, or a tab left open in the background silences every notification.
//
// Hidden for a moment (switching tabs) keeps the socket through a short grace,
// so it does not flap; hidden for longer, or the page being frozen or left,
// closes it. Coming back opens it again and refetches, since events were missed.

/** How long a hidden page keeps its socket. */
export const HIDDEN_GRACE_MS = 10_000;

/** open: holding the socket. grace: hidden, closing soon. closed: put away. */
export type LivePhase = "open" | "grace" | "closed";

/** visible/hidden: visibilitychange. grace-over: the grace timer. put-away: pagehide or freeze. */
export type LiveSignal = "visible" | "hidden" | "grace-over" | "put-away";

export interface LiveStep {
  phase: LivePhase;
  /** Start the grace timer. */
  startGrace?: true;
  /** Stop the grace timer. */
  cancelGrace?: true;
  /** Close the socket and do not reconnect. */
  disconnect?: true;
  /** Open the socket again and refetch what the page shows. */
  reconnect?: true;
}

export function initialPhase(visibility: DocumentVisibilityState): LivePhase {
  return visibility === "hidden" ? "closed" : "open";
}

export function stepLive(phase: LivePhase, signal: LiveSignal): LiveStep {
  switch (phase) {
    case "open":
      if (signal === "hidden") return { phase: "grace", startGrace: true };
      if (signal === "put-away") return { phase: "closed", disconnect: true };
      return { phase };
    case "grace":
      if (signal === "visible") return { phase: "open", cancelGrace: true };
      if (signal === "grace-over") return { phase: "closed", disconnect: true };
      if (signal === "put-away") return { phase: "closed", cancelGrace: true, disconnect: true };
      return { phase };
    case "closed":
      if (signal === "visible") return { phase: "open", reconnect: true };
      return { phase };
  }
}
