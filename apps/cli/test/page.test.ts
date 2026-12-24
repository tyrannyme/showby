import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { packPage, readyPages } from "../src/page.ts";
import { tempDir } from "./helpers.ts";

/** A folder with these files, and the path of its page. */
function site(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return join(dir, "page.html");
}
const data = (type: string, text: string) =>
  `data:${type};base64,${Buffer.from(text).toString("base64")}`;

describe("a page with files beside it", () => {
  test("its pictures, scripts, styles and what the styles load are written into it", () => {
    const path = site({
      "page.html": `<!doctype html><link rel="stylesheet" href="css/a.css"><style>b{background:url(p.png)}</style>
<img alt="a > b" src='my%20pic.png?v=2'><script src=app.js></script><i style="background:url('p.png')"></i>`,
      "css/a.css": "i{background:url(../p.png)}",
      "p.png": "P",
      "my pic.png": "M",
      "app.js": "run()",
    });
    const { html, packed, missing } = packPage(path);
    const p = data("image/png", "P");
    expect(html).toContain(`src="${data("image/png", "M")}"`);
    expect(html).toContain(`<style>b{background:url("${p}")}</style>`);
    expect(html).toContain(`style="background:url(&quot;${p}&quot;)"`);
    expect(html).toMatch(/<script src="data:text\/javascript[^"]*;base64,cnVuKCk="><\/script>/);
    const css = /href="data:text\/css[^,]*,([^"]+)"/.exec(html)![1]!;
    expect(Buffer.from(css, "base64").toString()).toBe(`i{background:url("${p}")}`);
    expect(packed.toSorted()).toEqual(["../p.png", "app.js", "css/a.css", "my%20pic.png", "p.png"]);
    expect(missing).toEqual([]);
  });

  test("links, other sites, code, comments and files that are no part of a page are left alone", () => {
    const html = `<a href="b.html">b</a><a href="p.png">p</a><img src="https://x.test/p.png"><img src="/p.png">
<!-- <img src="p.png"> --><script>const t = '<img src="p.png">';</script><img src="key"><svg><use href="#a"/></svg>`;
    const path = site({ "page.html": html, "p.png": "P", key: "secret", "b.html": "b" });
    expect(packPage(path)).toEqual({ html, packed: [], missing: [], tooBig: [] });
  });

  test("the copy keeps the page's name, and a file that is not there is named", async () => {
    const path = site({ "page.html": `<img src="p.png"><img src="q.png">`, "p.png": "P" });
    const said: string[] = [];
    const ready = await readyPages([path, "clip.mp4"], { write: (text) => void said.push(text) });
    expect(ready.paths[0]).not.toBe(path);
    expect(basename(ready.paths[0]!)).toBe("page.html");
    expect(ready.paths[1]).toBe("clip.mp4");
    expect(await Bun.file(ready.paths[0]!).text()).toContain('<img src="q.png">');
    expect(said.join("")).toContain("page.html loads q.png, which is not there");
    expect(said.join("")).toContain("Packed 1 file into page.html, so it opens on its own: p.png");
    ready.done();
    expect(await Bun.file(ready.paths[0]!).exists()).toBe(false);
  });
});
