import { expect, test } from "bun:test";
import { PAGE_SANDBOX } from "@showby/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { pageRuns } from "@/lib/page-runs";
import PageViewer from "./page-viewer.tsx";
import type { ViewerProps } from "./viewers.tsx";

const draw = async (html: string) => {
  const url = `data:text/html,${encodeURIComponent(html)}`;
  await pageRuns(url);
  const props = { file: { name: "page.html" }, url } as ViewerProps;
  return renderToStaticMarkup(<PageViewer {...props} />);
};

test("a page that runs waits behind a button, with nothing loaded", async () => {
  const waiting = await draw("<canvas></canvas><script>requestAnimationFrame(draw)</script>");
  expect(waiting).not.toContain("<iframe");
  expect(waiting).toContain('aria-label="Start page.html"');
});

test("a page's frame gives it only scripts, the mouse and a gamepad", async () => {
  const frame = /<iframe[^>]*>/.exec(await draw("<h1>Report</h1>"))![0];
  // Exactly these: no same origin, forms, popups or navigation, and no sound by itself.
  expect(PAGE_SANDBOX).toBe("allow-scripts allow-pointer-lock");
  expect(frame).toContain(`sandbox="${PAGE_SANDBOX}"`);
  expect(/ allow="([^"]*)"/.exec(frame)?.[1]).toBe("gamepad");
  expect(frame).not.toContain("allowfullscreen");
});
