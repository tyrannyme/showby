import { describe, expect, test } from "bun:test";
import type { Ask, QueueView } from "@showby/protocol";
import { clock, playhead, rough } from "./format.ts";
import {
  askShape,
  layoutFor,
  moveFocus,
  noticeShows,
  replacedWords,
  shapeQueue,
  shouldReportDuration,
} from "./queue-view.ts";

function ask(id: number, kinds: string[] = ["clip"]): Ask {
  return {
    id,
    kind: "ask",
    project: "game",
    lane: "lane",
    question: `Question ${id}?`,
    choices: [],
    files: kinds.map((kind, index) => ({
      index,
      name: `${index}`,
      blob: "0".repeat(64),
      size: 1,
      mime: "video/webm",
      kind,
      price: 10,
    })),
    state: "open",
    place: "window",
    price: 10,
    createdAt: "2026-11-28T10:00:00Z",
    queuedAt: "2026-11-28T10:00:00Z",
  };
}

function view(ids: number[]): QueueView {
  return {
    window: ids.map((id) => ask(id)),
    windowPrice: ids.length * 10,
    waiting: { count: 5, price: 420 },
    snoozed: 1,
    paused: 3,
    held: 2,
    fyi: 0,
    focus: null,
  };
}

describe("shaping the queue", () => {
  test("the ask on screen: the first by default, the one in focus while in the window, the next in its place after an answer", () => {
    const screen = shapeQueue(view([3, 4, 5]), null);
    expect(screen.current?.id).toBe(3);
    expect(screen.strip.map((a) => a.id)).toEqual([3, 4, 5]);
    expect(shapeQueue(view([3, 4, 5]), 4).current?.id).toBe(4);
    expect(shapeQueue(view([3, 5]), 4, 1).current?.id).toBe(5);
    expect(shapeQueue(view([3]), 4, 1).current?.id).toBe(3);
    expect(shapeQueue(view([]), 4, 1).current).toBeNull();
  });

  test("counts and a rough time for what waits; times read as times", () => {
    const { counts } = shapeQueue(view([3]), null);
    expect(counts).toEqual({
      window: 1,
      waiting: 5,
      snoozed: 1,
      paused: 3,
      held: 2,
      fyi: 0,
      waitingTime: "about 7 min",
    });
    expect(clock(65)).toBe("1:05");
    expect(clock(3725)).toBe("1:02:05");
    expect(playhead(3.24)).toBe("0:03.2");
    expect(rough(30)).toBe("under a minute");
    expect(rough(0)).toBe("nothing");
    expect(rough(5400)).toBe("about 1.5 h");
  });

  test("a replacing ask from outside the window stays on screen, unless focus or a pause keeps it back", () => {
    const replacement = ask(9);
    const screen = shapeQueue(view([3]), 9, 0, replacement);
    expect(screen.current?.id).toBe(9);
    expect(screen.index).toBe(-1);
    const focused = { ...view([3]), focus: "game" };
    expect(shapeQueue(focused, 9, 0, { ...replacement, project: "site" }).current?.id).toBe(3);
    expect(shapeQueue(focused, 9, 0, { ...replacement, project: "game" }).current?.id).toBe(9);
    const paused = { ...replacement, place: "paused" as const };
    expect(shapeQueue(view([3]), 9, 0, paused).current?.id).toBe(3);
  });

  test("wrapping to the only ask leaves no move to record before a withdrawal", () => {
    const window = view([3]).window;
    expect(moveFocus(window, 0, 1)).toBeNull();
    expect(moveFocus(window, 0, -1)).toBeNull();
    expect(moveFocus(window, -1, 1)).toBe(3);
  });

  test("moving along the strip wraps round", () => {
    const window = view([3, 4, 5]).window;
    expect(moveFocus(window, 2, 1)).toBe(3);
    expect(moveFocus(window, 0, -1)).toBe(5);
    expect(moveFocus(window, -1, 1)).toBe(3);
    expect(moveFocus([], 0, 1)).toBeNull();
  });

  test("the layout is remembered per shape of ask", () => {
    const three = ask(1, ["clip", "clip", "clip"]);
    expect(askShape(three)).toBe("clip,clip,clip");
    expect(layoutFor(three, {})).toBe("flip");
    expect(layoutFor(three, { "clip,clip,clip": "side" })).toBe("side");
    expect(layoutFor(ask(2, ["picture", "clip"]), { "clip,clip,clip": "side" })).toBe("flip");
  });

  test("a length is reported only when it differs", () => {
    expect(shouldReportDuration(undefined, 6)).toBe(true);
    expect(shouldReportDuration(6, 6.04)).toBe(false);
    expect(shouldReportDuration(5, 6)).toBe(true);
    expect(shouldReportDuration(5, Number.NaN)).toBe(false);
  });
});

describe("the line saying what just happened", () => {
  test("the line saying what happened waits for its ask to leave, and arrives with the next; one about no answer shows at once", () => {
    expect(noticeShows({ after: 131 }, 131)).toBe(false);
    expect(noticeShows({ after: 131 }, 132)).toBe(true);
    // The window emptied: it shows over the empty room.
    expect(noticeShows({ after: 131 }, null)).toBe(true);
    expect(noticeShows({}, 131)).toBe(true);
    expect(noticeShows(null, 131)).toBe(false);
  });
});

describe("a new version of the ask on screen", () => {
  test("a new version of the ask on screen is news in plain words, and an answer refused for it says it was not sent", () => {
    const words = replacedWords(68, 72, false);
    expect(words).toBe("The agent sent a new version of #68. This is it, #72.");
    expect(words).not.toMatch(/error|fail|replaced/i);
    expect(replacedWords(68, 72, true)).toBe(
      "Your answer to #68 was not sent: its agent had just sent a new version. This is it, #72.",
    );
  });
});
