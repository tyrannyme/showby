import { expect, test } from "bun:test";
import { pageRuns, pageRunsKnown, runsByItself } from "./page-runs.ts";

test("a game waits to be started; a report opens at once", () => {
  const loop = "requestAnimationFrame(draw)";
  expect(runsByItself(`<canvas id=c></canvas><script>${loop}</script>`)).toBe(true);
  expect(runsByItself(`<script>onkeydown=0;addEventListener("keydown",k);${loop}</script>`)).toBe(
    true,
  );
  expect(runsByItself("<script>new AudioContext()</script>")).toBe(true);
  expect(runsByItself(`<canvas></canvas><script src="https://x.example/three.js">`)).toBe(true);
  expect(runsByItself("<video muted autoplay src=a.webm></video>")).toBe(true);

  expect(runsByItself("<h1>Report</h1><p>It uses requestAnimationFrame on a canvas.</p>")).toBe(
    false,
  );
  expect(runsByItself("<video controls src=a.webm></video>")).toBe(false);
  expect(runsByItself(`<script>tabs.onclick=()=>show(1)</script>`)).toBe(false);
  // A mockup that eases a panel in, or draws one chart.
  expect(runsByItself(`<script>${loop}</script>`)).toBe(false);
  expect(runsByItself("<canvas></canvas><script>chart(c.getContext('2d'))</script>")).toBe(false);
});

test("a page that cannot be read waits, and is asked for again", async () => {
  const url = "http://127.0.0.1:1/none";
  expect(await pageRuns(url)).toBe(true);
  expect(pageRunsKnown(url)).toBeUndefined();
});
