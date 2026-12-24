import { expect, test } from "bun:test";
import type { Shared } from "@showby/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { SharedAsk } from "./shared.tsx";

const fyi: Shared = {
  share: 3,
  askId: 12,
  question: "Built the title screen",
  choices: [],
  fyi: true,
  files: [
    { index: 0, blob: "a1", name: "still.png", kind: "picture", mime: "image/png", size: 100 },
    { index: 1, blob: "b2", name: "after.png", kind: "picture", mime: "image/png", size: 100 },
  ],
  label: "Sam",
  expiresAt: "2026-12-27T12:00:00.000Z",
};

test("a friend's page shows a shared fyi only to look at: its line and files, nothing to answer", () => {
  const html = renderToStaticMarkup(
    <SharedAsk shared={fyi} onChange={() => {}} onEnded={() => {}} />,
  );
  expect(html).toContain("Sam, you were sent this to look at.");
  expect(html).toContain("Built the title screen");
  expect(html).toContain("Full size");
  expect(html).not.toContain("<form");
  expect(html).not.toContain("<textarea");
  expect(html).not.toContain("Send my view");
});

test("a friend's page for an answered ask says so, and still takes their view", () => {
  const html = renderToStaticMarkup(
    <SharedAsk
      shared={{ ...fyi, fyi: undefined, since: "answered" }}
      onChange={() => {}}
      onEnded={() => {}}
    />,
  );
  expect(html).toContain("has answered it since. You can still say what you think");
  expect(html).toContain("Send my view");
});
