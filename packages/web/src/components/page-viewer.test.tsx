import { expect, spyOn, test } from "bun:test";
import { PAGE_SANDBOX } from "@showby/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { openPage } from "@/lib/page-open";
import { loadingWords } from "./page-loading.tsx";
import PageViewer from "./page-viewer.tsx";
import type { ViewerProps } from "./viewers.tsx";

const draw = async (runs: boolean) => {
  const url = `/api/files/${runs ? 1 : 2}/0`;
  const answer = { url: "/api/pages/t.t/index.html", runs, entry: "index.html", files: {} };
  const asked = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(answer));
  await openPage(url);
  expect(asked.mock.calls).toEqual([[`${url}/page`]]);
  asked.mockRestore();
  const props = { file: { name: "page.html" }, url } as ViewerProps;
  return renderToStaticMarkup(<PageViewer {...props} />);
};

test("a page that runs waits behind a button, with nothing loaded", async () => {
  const waiting = await draw(true);
  expect(waiting).not.toContain("<iframe");
  expect(waiting).toContain('aria-label="Start page.html"');
});

test("a page's frame gives it only scripts, forms, the mouse and a gamepad", async () => {
  const frame = /<iframe[^>]*>/.exec(await draw(false))![0];
  // Exactly these: no same origin, popups or navigation, and no sound by itself.
  expect(PAGE_SANDBOX).toBe("allow-scripts allow-pointer-lock allow-forms");
  expect(frame).toContain('src="/api/pages/t.t/index.html"');
  expect(frame).toContain(`sandbox="${PAGE_SANDBOX}"`);
  expect(/ allow="([^"]*)"/.exec(frame)?.[1]).toBe("gamepad");
  expect(frame).not.toContain("allowfullscreen");
});

test("while it loads, the person reads how far it is", () => {
  const at = { state: "loading", painted: false } as const;
  expect(loadingWords(null)).toBe("Loading the page…");
  expect(loadingWords({ ...at, unit: "bytes", done: 4.2 * 1024 ** 2, total: 18 * 1024 ** 2 })).toBe(
    "Loading the page: 4.2 MB of 18.0 MB",
  );
  expect(loadingWords({ ...at, unit: "files", done: 3, total: 14 })).toBe(
    "Loading the page: 3 of 14 pictures",
  );
});
