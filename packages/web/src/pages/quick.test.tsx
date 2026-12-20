import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { QuickEmpty } from "./quick.tsx";

test("the empty quick page offers a way back to the queue", () => {
  const html = renderToStaticMarkup(
    <Router ssrPath="/quick">
      <QuickEmpty />
    </Router>,
  );
  expect(html).toContain("Nothing quick waits.");
  expect(html).toMatch(/<a [^>]*href="\/"[^>]*>Back to the queue<\/a>/);
});
