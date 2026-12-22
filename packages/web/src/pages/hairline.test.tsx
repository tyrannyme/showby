import { expect, test } from "bun:test";
import type { Ask } from "@showby/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { DeckStage, swipes } from "../components/deck.tsx";
import { useStage } from "../components/stage.tsx";
import { filesAreChoices } from "../lib/unfold.ts";
import { HairlineChoices } from "./queue.tsx";

const picture = (name: string) => ({
  name,
  mime: "image/png",
  kind: "picture",
  size: 10,
  sha256: name,
});

const studios = {
  id: 1,
  kind: "ask",
  project: "mocap",
  lane: "main",
  question: "Which parts should I build first?",
  multi: true,
  choices: [
    { label: "Across the room", description: "Hold up a palm to try again.", file: 0 },
    { label: "Mix takes", description: "Mix several takes into one.", file: 1 },
    { label: "Timeline", file: 2 },
  ],
  files: [picture("floor.png"), picture("takes.png"), picture("timeline.png")],
  state: "open",
  createdAt: "2026-12-21T10:00:00.000Z",
  queuedAt: "2026-12-21T10:00:00.000Z",
} as unknown as Ask;

const backdrops = {
  ...studios,
  id: 2,
  multi: false,
  question: "Are these three backdrops ready?",
  choices: [{ label: "Yes" }, { label: "Not yet" }],
} as unknown as Ask;

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Router ssrPath="/">{node}</Router>
    </QueryClientProvider>,
  );
}

function Stage({ ask }: { ask: Ask }) {
  const stage = useStage(ask);
  return (
    <DeckStage stage={stage} switcher={!filesAreChoices(ask)} limit={{ width: 390, height: 500 }} />
  );
}

test("the file switcher goes when the files are the choices, and stays when they are not", () => {
  const choices = render(<Stage ask={studios} />);
  expect(choices).not.toContain('role="tablist"');
  // The line under the take names the choice on screen, by its letter and label.
  expect(choices).toContain(">A<");
  expect(choices).toContain("Across the room");
  expect(choices).toContain('aria-label="Side by side"');
  expect(choices).toContain('aria-label="Full size"');
  expect(choices).toContain('aria-label="Download floor.png"');

  const files = render(<Stage ask={backdrops} />);
  expect(files).toContain('role="tablist"');
  expect(files.match(/role="tab"/g)).toHaveLength(3);
  expect(files).toContain('aria-selected="true"');
});

test("several pictures swipe on the stage; any other file, or one picture, does not", () => {
  const html = render(<Stage ask={studios} />);
  expect(html).toContain("snap-x");
  expect(html.match(/snap-start/g)).toHaveLength(3);
  // All are drawn from the start, so the next one is there as the finger drags it in.
  expect(html.match(/data-stage-picture/g)).toHaveLength(3);
  const [first, ...rest] = studios.files;
  expect(swipes({ files: [{ ...first!, kind: "clip" }, ...rest] })).toBe(false);
  expect(swipes({ files: [first!] })).toBe(false);
});

function Rows({ ask, focus = 0, open = 0 }: { ask: Ask; focus?: number; open?: number }) {
  const a = {
    ask,
    picks: [2],
    remarks: new Map(),
    remarking: null,
    busy: false,
    pressed: null,
    stage: { focus, layout: "flip" },
  };
  const fold = { open, unfold: true, settled: () => true };
  return <HairlineChoices a={a as never} fold={fold as never} onShow={() => {}} />;
}

test("a choice's thumbnail is its own button that shows its picture, apart from the one that picks", () => {
  const html = render(<Rows ask={studios} focus={1} open={1} />);
  // One button picks each choice; the thumbnail is another, never inside it.
  expect(html.match(/data-choice="/g)).toHaveLength(3);
  expect(html).toContain('aria-label="Show A, Across the room" aria-pressed="false"');
  expect(html).toContain('aria-label="Show B, Mix takes" aria-pressed="true"');
  const pick = html.slice(html.indexOf('data-choice="1"'), html.indexOf('aria-label="Show B'));
  expect(pick).not.toContain("<img");
  // The open choice shows its description; a closed one with its own picture does not.
  expect(html).toContain("Mix several takes into one.");
  expect(html).not.toContain("Hold up a palm to try again.");
  // Picks show in the boxes; no "on screen" words, no open arrows.
  expect(html).toContain('aria-pressed="true"');
  expect(html).not.toContain("on screen");
  expect(html).not.toContain("Show more about");
});

test("choices without pictures of their own show their descriptions and no thumbnail", () => {
  const words = {
    ...backdrops,
    files: [],
    choices: [
      { label: "Toolbar", description: "One tap, always in sight" },
      { label: "File menu", description: "Where the file actions are" },
    ],
  } as unknown as Ask;
  const html = render(<Rows ask={words} />);
  expect(html).toContain("One tap, always in sight");
  expect(html).toContain("Where the file actions are");
  expect(html).not.toContain('aria-label="Show');
  expect(html).not.toContain("aria-pressed");
});
