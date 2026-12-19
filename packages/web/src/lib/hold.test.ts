import { describe, expect, test } from "bun:test";
import type { Ask, ShowbyClient } from "@showby/protocol";
import { createHolds, HOLD_MS } from "./hold.ts";

function setup() {
  let time = 0;
  let timer: { at: number; run: () => void } | null = null;
  const holds = createHolds({
    now: () => time,
    later: (run, ms) => {
      const own = { at: time + ms, run };
      timer = own;
      return () => {
        if (timer === own) timer = null;
      };
    },
  });
  const sent: string[] = [];
  const arrived = new Map<number, () => void>();
  const answer = (id: number) => {
    const ask = { id } as Ask;
    return holds.hold({
      ask,
      verdict: { kind: "none" },
      label: `#${id}`,
      send: (via) => {
        sent.push(`#${id}${via === leaving ? " leaving" : ""}`);
        return new Promise((resolve) => arrived.set(id, resolve));
      },
    });
  };
  const leaving = {} as ShowbyClient;
  return {
    holds,
    sent,
    answer,
    leaving,
    /** The page's queue has caught up with this answer. */
    async caughtUp(id: number) {
      arrived.get(id)!();
      await Bun.sleep(0);
    },
    /** Moves the clock on, running the timer when it is due, as setTimeout would. */
    wait(ms: number) {
      const end = time + ms;
      while (timer && timer.at <= end) {
        time = timer.at;
        const { run } = timer;
        timer = null;
        run();
      }
      time = end;
    },
  };
}

describe("held answers", () => {
  test("each waits its own HOLD_MS, then is sent", () => {
    const { holds, sent, answer, wait } = setup();
    answer(1);
    wait(1000);
    answer(2);
    wait(HOLD_MS - 1001);
    expect(sent).toEqual([]);
    wait(1);
    expect(sent).toEqual(["#1"]);
    expect(holds.held.map((h) => h.ask.id)).toEqual([2]);
    wait(1000);
    expect(sent).toEqual(["#1", "#2"]);
    expect(holds.held).toEqual([]);
  });

  test("undo takes back the last one, which is never sent; the others keep their time", () => {
    const { holds, sent, answer, wait } = setup();
    answer(1);
    wait(500);
    answer(2);
    expect(holds.undo()?.ask.id).toBe(2);
    wait(HOLD_MS * 2);
    expect(sent).toEqual(["#1"]);
    expect(holds.undo()).toBeUndefined();
  });

  test("an ask is held once, and leaving sends everything held at once", () => {
    const { holds, sent, answer, leaving, wait } = setup();
    expect(answer(1)).toBe(true);
    expect(answer(1)).toBe(false);
    answer(2);
    holds.release(leaving);
    expect(sent).toEqual(["#1 leaving", "#2 leaving"]);
    wait(HOLD_MS * 2);
    expect(sent).toHaveLength(2);
  });

  test("an ask stays gone while its answer is on the way, with no moment between", async () => {
    const { holds, answer, wait, caughtUp } = setup();
    const seen: boolean[] = [];
    answer(1);
    holds.subscribe(() => seen.push(holds.gone.has(1)));
    wait(HOLD_MS);
    expect(holds.held).toEqual([]);
    expect(holds.gone.has(1)).toBe(true);
    expect(answer(1)).toBe(false);
    expect(seen).toEqual([true]);
    await caughtUp(1);
    expect(seen).toEqual([true, false]);
  });
});

test("undo of several picks keeps them for the ask's screen, until it has them again", () => {
  const holds = createHolds({ later: () => () => {} });
  const ask = { id: 7 } as Ask;
  const send = () => Promise.resolve();
  holds.hold({ ask, verdict: { kind: "picks", picks: [0, 2] }, label: "#7", send });
  expect(holds.picksBack(7)).toEqual([]);
  holds.undo();
  expect(holds.picksBack(7)).toEqual([0, 2]);
  holds.forgetPicks(7);
  expect(holds.picksBack(7)).toEqual([]);
  // An answer of one choice brings nothing back picked.
  holds.hold({ ask, verdict: { kind: "choice", choice: 1 }, label: "#7", send });
  holds.undo();
  expect(holds.picksBack(7)).toEqual([]);
});
