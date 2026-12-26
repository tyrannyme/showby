import { expect, test } from "bun:test";
import { access, signedInAgain } from "./client.ts";
import { keys, queryClient } from "./data.ts";
import {
  carryDraft,
  clearDrafts,
  draftOf,
  dropDraft,
  keepDraft,
  keepRemark,
  refillRemarks,
  remarksOf,
  remarksToSend,
  restoreDrafts,
} from "./drafts.ts";

test("a draft is kept by ask, and dropped when emptied or answered", () => {
  clearDrafts();
  expect(draftOf(1)).toBe("");
  keepDraft(1, "make it calmer");
  expect(draftOf(1)).toBe("make it calmer");
  keepDraft(1, "");
  expect(draftOf(1)).toBe("");
  keepDraft(2, "warmer");
  dropDraft(2);
  expect(draftOf(2)).toBe("");
});

test("a new version takes the old draft, unless it has its own", () => {
  keepDraft(10, "make it");
  carryDraft(10, 11);
  expect(draftOf(11)).toBe("make it");
  keepDraft(12, "mine");
  carryDraft(10, 12);
  expect(draftOf(12)).toBe("mine");
  carryDraft(99, 13);
  expect(draftOf(13)).toBe("");
});

test("a replacement mounted by the queue before its details arrive already has the draft", () => {
  keepDraft(20, "make it quieter");
  expect(draftOf(21, 20)).toBe("make it quieter");
  keepDraft(21, "quieter still");
  carryDraft(20, 21);
  expect(draftOf(21, 20)).toBe("quieter still");
  keepDraft(22, "another draft");
  keepDraft(23, "");
  carryDraft(22, 23);
  expect(draftOf(23, 22)).toBe("");
});

test("a new session in the same tab inherits no drafts after remote sign-out", () => {
  signedInAgain();
  queryClient.setQueryData(keys.queue, { window: [] });
  keepDraft(30, "private answer");
  keepDraft(31, "another answer");
  access.response("/api/queue", 401);
  expect(queryClient.getQueryData(keys.queue)).toBeUndefined();
  signedInAgain();
  expect(draftOf(30)).toBe("");
  expect(draftOf(31)).toBe("");
});

test("a reload restores pending edits only for the same session, including a cleared line", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const stored = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
  const me = { open: false, session: { id: 7, label: "This tab" } };
  try {
    restoreDrafts(me);
    keepDraft(1, "a pending answer");
    carryDraft(1, 2);
    keepDraft(3, "");
    keepDraft(4, "sent");
    keepRemark(4, 0, "sent too");
    dropDraft(4);
    keepRemark(6, 1, "too thin");
    // Simulate losing the module's memory while keeping the tab's storage.
    const snapshot = [...stored];
    clearDrafts();
    for (const [key, value] of snapshot) stored.set(key, value);
    restoreDrafts(me);
    expect(draftOf(1)).toBe("");
    expect(draftOf(2)).toBe("a pending answer");
    expect(draftOf(3, 2)).toBe("");
    expect(draftOf(4)).toBe("");
    expect(remarksOf(4).size).toBe(0);
    expect(remarksOf(6).get(1)).toBe("too thin");
    restoreDrafts({ ...me, session: { id: 8, label: "This tab" } });
    expect(draftOf(2)).toBe("");
    expect(remarksOf(6).size).toBe(0);
    expect(stored.size).toBe(0);
    restoreDrafts({ open: true });
    keepDraft(5, "local draft");
    expect(stored.size).toBe(1);
    clearDrafts();
    expect(stored.size).toBe(0);
  } finally {
    clearDrafts();
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("remarks are kept by ask and choice, sent in the order of the choices, and go with the answer", () => {
  keepRemark(40, 2, "this one, but shorter");
  keepRemark(40, 0, " too thin ");
  keepRemark(40, 1, "   ");
  expect(remarksOf(40).get(2)).toBe("this one, but shorter");
  expect(remarksToSend(40)).toEqual([
    { choice: 0, text: "too thin" },
    { choice: 2, text: "this one, but shorter" },
  ]);
  keepRemark(40, 2, "");
  expect(remarksToSend(40)).toEqual([{ choice: 0, text: "too thin" }]);
  keepDraft(40, "a line");
  dropDraft(40);
  expect(remarksOf(40).size).toBe(0);
  expect(draftOf(40)).toBe("");
});

test("an answer taken back fills in its line and remarks, until the person changes them", () => {
  expect(draftOf(50, undefined, "warmer")).toBe("warmer");
  keepDraft(50, "");
  expect(draftOf(50, undefined, "warmer")).toBe("");
  refillRemarks(50, 9, [{ choice: 1, text: "too thin" }]);
  expect(remarksToSend(50)).toEqual([{ choice: 1, text: "too thin" }]);
  keepRemark(50, 1, "");
  refillRemarks(50, 9, [{ choice: 1, text: "too thin" }]);
  expect(remarksToSend(50)).toEqual([]);
  dropDraft(50);
});
