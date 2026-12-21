import { describe, expect, test } from "bun:test";
import type { Ask, QueueView } from "@showby/protocol";
import { clearDrafts, draftOf, keepDraft } from "./drafts.ts";
import { replacementLookup } from "./replacements.ts";
import { clock, playhead } from "./format.ts";
import {
  answerLineGone,
  askShape,
  layoutFor,
  moveFocus,
  noticeShows,
  replacedWords,
  shapeQueue,
  shouldReportDuration,
  withoutAnswered,
  withoutGone,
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
    })),
    state: "open",
    place: "window",
    createdAt: "2026-11-28T10:00:00Z",
    queuedAt: "2026-11-28T10:00:00Z",
  };
}

function view(ids: number[]): QueueView {
  return {
    window: ids.map((id) => ask(id)),
    snoozed: 1,
    paused: 3,
    held: 2,
    fyi: 0,
    quick: 0,
    focus: null,
  };
}

describe("shaping the queue", () => {
  test("an ask whose answer is held is out of the window", () => {
    const shown = withoutGone(view([3, 4, 5]), [{ ask: ask(4) }, { ask: ask(9) }]);
    expect(shown.window.map((a) => a.id)).toEqual([3, 5]);
    expect(shapeQueue(shown, 4, 1).current?.id).toBe(5);
    const same = view([3]);
    expect(withoutGone(same, [{ ask: ask(4) }])).toBe(same);
  });

  test("a quick ask whose answer is held is out of the Quick count at once", () => {
    const shown = withoutGone({ ...view([3]), quick: 2 }, [{ ask: { ...ask(7), kind: "quick" } }]);
    expect(shown.quick).toBe(1);
    expect(shown.window.map((a) => a.id)).toEqual([3]);
  });

  test("the ask on screen: the first by default, the one in focus while in the window, the next in its place after an answer", () => {
    const screen = shapeQueue(view([3, 4, 5]), null);
    expect(screen.current?.id).toBe(3);
    expect(screen.strip.map((a) => a.id)).toEqual([3, 4, 5]);
    expect(shapeQueue(view([3, 4, 5]), 4).current?.id).toBe(4);
    expect(shapeQueue(view([3, 5]), 4, 1).current?.id).toBe(5);
    expect(shapeQueue(view([3]), 4, 1).current?.id).toBe(3);
    expect(shapeQueue(view([]), 4, 1).current).toBeNull();
  });

  test("counts; times read as times", () => {
    const { counts } = shapeQueue(view([3]), null);
    expect(counts).toEqual({ window: 1, snoozed: 1, paused: 3, held: 2, fyi: 0, quick: 0 });
    expect(clock(65)).toBe("1:05");
    expect(clock(3725)).toBe("1:02:05");
    expect(playhead(3.24)).toBe("0:03.2");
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

  test("a stale or ineligible outside copy never masks the current window", () => {
    const latest = view([3]);
    latest.window[0]!.replaces = 2;
    for (const change of [
      { state: "superseded", replacedBy: 3 },
      { state: "held" },
      { state: "answered" },
      { state: "withdrawn" },
      { place: "snoozed" },
      { snoozedUntil: "2030-01-01T00:00:00Z" },
    ] as const) {
      expect(shapeQueue(view([3]), 2, 0, { ...ask(2), ...change }).current?.id).toBe(3);
    }
    expect(shapeQueue(latest, 2, 0, ask(2)).current?.id).toBe(3);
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

  test("the line saying what was answered shows while the answer is held, and nothing once it is sent", () => {
    const answered = { undo: 131 };
    expect(answerLineGone(answered, new Set([131]))).toBe(false);
    expect(answerLineGone(answered, new Set())).toBe(true);
    // Another answer held does not keep it.
    expect(answerLineGone(answered, new Set([132]))).toBe(true);
    // Put back keeps its line, to bring it back; warnings and news are not answers.
    expect(answerLineGone({ undo: 131, back: 131 }, new Set())).toBe(false);
    expect(answerLineGone({}, new Set())).toBe(false);
    expect(answerLineGone(null, new Set())).toBe(false);
  });
});

const detail = (row: Ask, ...takes: number[]) => ({ ask: row, takes, history: [], verdicts: [] });

describe("a new version of the ask on screen", () => {
  test("a delayed replacement follows the whole chain and carries the draft to the eligible end", async () => {
    for (const stale of [false, true]) {
      clearDrafts();
      keepDraft(1, "make it calmer");
      let queue = view([1]);
      const middle = Promise.withResolvers<ReturnType<typeof detail>>();
      const final = { ...ask(3), replaces: 2 };
      const read = async (id: number) => (id === 2 ? middle.promise : detail(final, 1, 2, 3));
      const lookup = replacementLookup(read, () => queue);
      const pending = lookup.follow(1, 2);
      queue = { ...view([]), window: [final] };
      middle.resolve(
        detail(stale ? ask(2) : { ...ask(2), state: "superseded", replacedBy: 3 }, 1, 2),
      );
      expect((await pending)?.detail.ask.id).toBe(3);
      expect(draftOf(3)).toBe("make it calmer");
      expect(draftOf(2)).toBe("");
      expect(draftOf(1)).toBe("");
    }
  });

  test("a superseded ask can lead to a replacement outside the window without overwriting its edits", async () => {
    const queue = view([9]);
    const middle = detail({ ...ask(2), state: "superseded", replacedBy: 3 }, 1, 2, 3);
    const last = detail({ ...ask(3), place: "window" }, 1, 2, 3);
    const read = async (id: number) => (id === 2 ? middle : last);
    const lookup = replacementLookup(read, () => queue);
    clearDrafts();
    keepDraft(1, "a draft");
    const pending = lookup.follow(1, 2);
    keepDraft(3, "");
    expect((await pending)?.detail.ask.id).toBe(3);
    expect(draftOf(3)).toBe("");
  });

  test("an ineligible end never gets the draft, and a newer lookup wins over a late one", async () => {
    const queue = view([9]);
    for (const change of [
      { state: "held" },
      { state: "answered" },
      { place: "snoozed" },
      { place: "paused" },
    ] as const) {
      clearDrafts();
      keepDraft(1, "unfinished");
      const lookup = replacementLookup(
        async () => detail({ ...ask(2), ...change }, 1, 2),
        () => queue,
      );
      expect(await lookup.follow(1, 2)).toBeNull();
      expect(draftOf(1)).toBe("unfinished");
      expect(draftOf(2)).toBe("");
    }
    const pending = Promise.withResolvers<ReturnType<typeof detail>>();
    const lookup = replacementLookup(
      async (id) => (id === 2 ? pending.promise : detail(ask(4), 3, 4)),
      () => queue,
    );
    const old = lookup.follow(1, 2);
    expect((await lookup.follow(3, 4))?.detail.ask.id).toBe(4);
    pending.resolve(detail(ask(2), 1, 2));
    expect(await old).toBeNull();
    expect(draftOf(1)).toBe("unfinished");
  });

  test("navigation or a late change to the target invalidates a pending lookup", async () => {
    for (const cancel of [true, false]) {
      const queue = view([9]);
      const late = Promise.withResolvers<ReturnType<typeof detail>>();
      let first = true;
      const lookup = replacementLookup(
        async () => {
          if (!first) return detail({ ...ask(2), state: "answered" }, 1, 2);
          first = false;
          return late.promise;
        },
        () => queue,
      );
      clearDrafts();
      keepDraft(1, "draft");
      const pending = lookup.follow(1, 2);
      if (cancel) lookup.cancel();
      else lookup.changed(2);
      late.resolve(detail(ask(2), 1, 2));
      expect(await pending).toBeNull();
      expect(draftOf(1)).toBe("draft");
      expect(draftOf(2)).toBe("");
    }
  });

  test("a new version of the ask on screen is news in plain words, and an answer refused for it says it was not sent", () => {
    const words = replacedWords(68, 72, false);
    expect(words).toBe("The agent sent a new version of #68. This is it, #72.");
    expect(words).not.toMatch(/error|fail|replaced/i);
    expect(replacedWords(68, 72, true)).toBe(
      "Your answer to #68 was not sent: its agent had just sent a new version. This is it, #72.",
    );
  });
});

test("advance from a confirmed answer at once, unless it leaves the window empty", () => {
  const all = view([1, 2, 3]);
  expect(withoutAnswered(all, 2)).toEqual({ ...all, window: [ask(1), ask(3)] });
  expect(all.window).toHaveLength(3);
  expect(withoutAnswered(all, 4)).toBeUndefined();
  expect(withoutAnswered({ ...all, window: [ask(1)] }, 1)).toBeUndefined();
});
