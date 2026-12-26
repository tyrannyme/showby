// Which of several pages loads first: the one on screen. The others wait until it is done, so they
// never share its line, then come one at a time.

export interface Turn {
  onScreen: boolean;
  /** Called once, when the page may load. */
  go: () => void;
}

export function createTurns(later: (work: () => void) => void = (work) => void setTimeout(work)) {
  const waiting = new Set<Turn>();
  const loading = new Set<Turn>();
  let due = false;

  function next() {
    due = false;
    const first = [...waiting].find((turn) => turn.onScreen) ?? [...waiting][0];
    if (!first) return;
    const busy = [...loading];
    // One scrolled to starts beside one that is off screen.
    if (busy.length > 0 && !(first.onScreen && busy.every((turn) => !turn.onScreen))) return;
    waiting.delete(first);
    loading.add(first);
    first.go();
    soon();
  }
  // Pages that appear together all say where they are before one is picked.
  function soon() {
    if (due) return;
    due = true;
    later(next);
  }

  return {
    /** Waits for a turn, or with `now` takes one at once, as for a page the person started. */
    wait(turn: Turn, now = false) {
      waiting.delete(turn);
      if (now) {
        loading.add(turn);
        turn.go();
      } else if (!loading.has(turn)) waiting.add(turn);
      soon();
    },
    moved: soon,
    /** It is whole, it failed, or it is gone. */
    over(turn: Turn) {
      waiting.delete(turn);
      if (loading.delete(turn)) soon();
    },
  };
}

export const pageTurns = createTurns();
