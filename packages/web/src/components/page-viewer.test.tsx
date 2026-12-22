import { expect, test } from "bun:test";
import { PAGE_SANDBOX } from "@showby/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import PageViewer from "./page-viewer.tsx";
import type { ViewerProps } from "./viewers.tsx";

test("a page's frame gives it only scripts, the mouse and a gamepad", () => {
  const props = { file: { name: "game.html" }, url: "/api/files/1/0" } as ViewerProps;
  const frame = /<iframe[^>]*>/.exec(renderToStaticMarkup(<PageViewer {...props} />))![0];
  // Exactly these: no same origin, forms, popups or navigation, and no sound by itself.
  expect(PAGE_SANDBOX).toBe("allow-scripts allow-pointer-lock");
  expect(frame).toContain(`sandbox="${PAGE_SANDBOX}"`);
  expect(/ allow="([^"]*)"/.exec(frame)?.[1]).toBe("gamepad");
  expect(frame).not.toContain("allowfullscreen");
});
