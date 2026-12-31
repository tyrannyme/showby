import { expect, test } from "bun:test";
import { FRAME_STYLE } from "../src/files.ts";
import { HEAVY_BYTES, layPage, runsByItself } from "../src/lay-page.ts";

const noop = () => {};
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const lay = (html: string, scripts?: string) => {
  const laid = layPage(new TextEncoder().encode(html), scripts);
  return { ...laid, html: text(laid.entry) };
};
/** Bytes heavy enough to be taken out of a page, each kind its own. */
const heavy = (seed: number, size = 20_000) =>
  Uint8Array.from({ length: size }, (_, i) => (i * 7 + seed) & 0xff);
const data = (mime: string, bytes: Uint8Array) =>
  `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
/** The page without the lines Showby adds to it. */
const own = (html: string) =>
  html
    .replace(/<script>\(\(\)=>\{document\.currentScript[\s\S]*?<\/script>/, "")
    .replace(text(FRAME_STYLE), "");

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

test("a heavy picture, clip or font written into a page becomes a file beside it", () => {
  const [picture, font, clip] = [heavy(1), heavy(2, 20_001), heavy(3, 20_002)];
  const laid = lay(`<!doctype html><meta charset="utf-8"><title>é</title>
<style>@font-face{src:url("${data("font/otf", font)}")}</style>
<img alt="a > b" src='${data("image/webp", picture)}'><video preload="none" src=${data("video/webm", clip)}></video>`);
  expect(own(laid.html)).toBe(`<!doctype html><meta charset="utf-8"><title>é</title>
<style>@font-face{src:url("showby~/1")}</style>
<img crossorigin="anonymous" alt="a > b" src="showby~/2"><video crossorigin="anonymous" preload="none" src="showby~/3"></video>`);
  expect(laid.parts.map(({ name, mime }) => [name, mime])).toEqual([
    ["1", "font/otf"],
    ["2", "image/webp"],
    ["3", "video/webm"],
  ]);
  expect(laid.parts.map((part) => part.bytes)).toEqual([font, picture, clip]);
});

test("light data, links, words, comments and data inside a script stay exactly as they were", () => {
  const address = data("image/png", heavy(4));
  const html = `<!doctype html><img src="data:image/png;base64,AAAA"><a href="${address}">save</a>
<!-- <img src="${address}"> --><script>const cat = "${address}"; const tag = '<img src="${address}">';</script><p>${address}</p>`;
  const laid = lay(html);
  expect(own(laid.html)).toBe(html);
  expect(laid.parts).toEqual([]);
  // Beside a <base> a new address would lead elsewhere.
  const based = `<!doctype html><base href="/x/"><img src="${address}">`;
  expect(own(lay(based).html)).toBe(based);
});

test("a page's own files are asked for with CORS, and another site's are left as they are", () => {
  const laid = own(
    lay(
      `<img src="art/a.png"><img src="https://x.test/a.png"><img crossorigin src="b.png"><link rel="stylesheet" href="a.css"><link rel="icon" href="i.png"><script type="module" src="./m.js"></script><video poster="p.png"></video>`,
    ).html,
  );
  expect(laid).toBe(
    `<img crossorigin="anonymous" src="art/a.png"><img src="https://x.test/a.png"><img crossorigin src="b.png"><link crossorigin="anonymous" rel="stylesheet" href="a.css"><link rel="icon" href="i.png"><script crossorigin="anonymous" type="module" src="./m.js"></script><video poster="p.png"></video>`,
  );
});

test("Showby's lines come after the encoding or the doctype, never before", () => {
  const before = (html: string) => lay(html).html.split("<script>(()=>")[0];
  expect(before(`<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>`)).toBe(
    `<!DOCTYPE html>\n<html><head><meta charset="utf-8">`,
  );
  expect(before(`<!-- hi --><!doctype html><h1>`)).toBe(`<!-- hi --><!doctype html>`);
  expect(before(`<h1>`)).toBe("");
  expect(before(`<script>localStorage.clear()</script><meta charset="utf-8">`)).toBe("");
});

test("a frame with blocked storage gets two fresh stores, without replacing available storage", () => {
  const html = lay("<!doctype html>").html;
  const code = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  // Only run Showby's own script, on an empty document.
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "document", "location", "parent", "setInterval", code);
  const frame = (blocked = true) => {
    const win = { localStorage: {}, sessionStorage: {} };
    if (blocked)
      for (const key of Object.keys(win))
        Object.defineProperty(win, key, {
          get() {
            throw new Error("blocked");
          },
        });
    run(
      win,
      { currentScript: { remove: noop }, images: [] },
      { href: "" },
      { postMessage: noop },
      noop,
    );
    return win as { localStorage: Storage; sessionStorage: Storage };
  };
  const { localStorage: local, sessionStorage: session } = frame();
  local.setItem("mode", "dark");
  expect(local["mode"]).toBe("dark");
  expect(session.getItem("mode")).toBeNull();
  session["count"] = 3;
  expect(session.getItem("count")).toBe("3");
  expect(local.key(0)).toBe("mode");
  expect(frame().localStorage.length).toBe(0);
  local.removeItem("mode");
  session.clear();
  expect(local.length + session.length).toBe(0);
  expect(frame(false).localStorage.getItem).toBeUndefined();
});

test("a page still heavy is read in by a loader that knows its size and encoding", () => {
  const html = `<!doctype html><script>const all = "${"QUJD".repeat(HEAVY_BYTES / 3)}"</script><meta charset="windows-1252"><h1>hi</h1>`;
  const laid = lay(html);
  const page = laid.parts.find((part) => part.name === "page.html")!;
  expect(text(page.bytes)).toBe(html + text(FRAME_STYLE));
  expect(laid.entry.length).toBeLessThan(4000);
  expect(laid.html).toContain(`bytes=[0,${page.bytes.length}]`);
  expect(laid.html).toContain('new TextDecoder("windows-1252")');
});

test("the lines added to a page are scripts a browser can read", () => {
  const loader = lay(`<script>"${"QUJD".repeat(HEAVY_BYTES / 3)}"</script>`).html;
  for (const html of [lay("<h1>hi</h1>").html, loader]) {
    const code = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    // oxlint-disable-next-line typescript/no-implied-eval -- only read, never run
    expect(() => new Function(code)).not.toThrow();
  }
});
