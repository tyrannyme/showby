import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { folderFiles, HEAVY_PAGE, isPageFolder, pageFiles, readyPages } from "../src/page.ts";
import { tempDir } from "./helpers.ts";

/** A folder with these files. */
function site(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const paths = (page: { files: { path: string }[] }) => page.files.map((file) => file.path).sort();
const ready = (path: string) => {
  const said: string[] = [];
  const pages = readyPages(["clip.mp4", path], { write: (text) => void said.push(text) });
  return { pages, said: said.join("") };
};

describe("a page with files beside it", () => {
  test("what its tags, styles and scripts load goes along, each at its place", () => {
    const dir = site({
      "site/page.html": `<!doctype html><link rel="stylesheet" href="css/a.css"><style>b{background:url(p.png)}</style>
<img alt="a > b" src='my%20pic.png?v=2' srcset="small.png 1x, big.png 2x"><script type="module" src=js/app.js></script>
<i style="background:url(&quot;../up.png&quot;)"></i>`,
      "site/css/a.css": `@import "b.css"; i{background:url(../p.png)}`,
      "site/css/b.css": "i{background:url('deep.png')}",
      "site/css/deep.png": "D",
      "site/p.png": "P",
      "site/my pic.png": "M",
      "site/small.png": "S",
      "site/big.png": "B",
      "site/js/app.js": `import "./more.js"; fetch("data/level.json"); img.src = \`art/\${name}.webp\`; load("sounds/" + name)`,
      "site/js/more.js": "",
      "site/data/level.json": "{}",
      "site/art/cat.webp": "C",
      "site/art/notes.key": "no",
      "site/sounds/hit.ogg": "O",
      "site/unused.png": "U",
      "up.png": "U",
    });
    const page = pageFiles(join(dir, "site/page.html"));
    expect(page.entry).toBe("site/page.html");
    expect(paths(page)).toEqual(
      [
        ..."art/cat.webp big.png css/a.css css/b.css css/deep.png data/level.json".split(" "),
        ..."js/app.js|js/more.js|my pic.png|p.png|small.png|sounds/hit.ogg".split("|"),
      ]
        .map((path) => `site/${path}`)
        .concat("up.png")
        .sort(),
    );
    expect(page.missing).toEqual([]);
  });

  test("empty strings in a bundle do not turn the code before the next asset into a path", () => {
    const dir = site({
      "index.html": '<script src="app.js"></script>',
      "app.js": `let image={url:""},i=this.data;if(i!==null){${"image.url=i;".repeat(21)}}load("model.glb")`,
      "model.glb": "model",
    });
    expect(paths(folderFiles(dir))).toEqual(["app.js", "model.glb"]);
    expect(paths(pageFiles(join(dir, "index.html")))).toEqual(["app.js", "model.glb"]);
  });

  test("script guesses skip code, oversized names and failed file checks, then keep looking", () => {
    const dir = site({
      "index.html": `<script>load("a{b}.png");load("a;b.png");load("${"x".repeat(260)}.png");
        load("file.txt/part.png");load("my%20picture.png")</script>`,
      "a{b}.png": "",
      "a;b.png": "",
      "file.txt": "",
      "my picture.png": "",
    });
    expect(paths(pageFiles(join(dir, "index.html")))).toEqual(["my picture.png"]);
  });

  test("links, other sites, comments and anything private or outside its folder stay behind", () => {
    const dir = site({
      "site/page.html": `<a href="b.html">b</a><a href="p.png">p</a><img src="https://x.test/p.png">
<!-- <img src="p.png"> --><img src="key"><svg><use href="#a"/></svg>
<script>fetch("../outside.json"); fetch(".env"); fetch("secret.key"); fetch(".hidden/a.json"); fetch("node_modules/x/a.json")</script>`,
      "site/p.png": "P",
      "site/key": "secret",
      "site/secret.key": "secret",
      "site/.env": "A=1",
      "site/.hidden/a.json": "{}",
      "site/node_modules/x/a.json": "{}",
      "site/b.html": "b",
      "outside.json": "{}",
    });
    const page = pageFiles(join(dir, "site/page.html"));
    expect(page).toEqual({ entry: "page.html", files: [], missing: [], rooted: [], storage: [] });
  });

  test("one storage warning covers inline, imported and dynamically named scripts", () => {
    const dir = site({
      "index.html": `<script type="module">import "./app.js"; localStorage.getItem("theme")</script>`,
      "app.js": `window.sessionStorage.clear(); localStorage.clear(); document.cookie = "a=b"`,
      "chunk.js": `indexedDB.open("game")`,
    });
    const { said } = ready(dir);
    expect(said.match(/no saved storage/g)).toHaveLength(1);
    for (const word of [
      "localStorage",
      "sessionStorage",
      "document.cookie",
      "indexedDB",
      "try/catch",
    ])
      expect(said).toContain(word);
    const single = ready(join(dir, "index.html")).said;
    expect(single).toContain("localStorage");
    expect(single).not.toContain("indexedDB");
  });

  test("storage in prose or a similar name is quiet, a cookie read alone warns", () => {
    const dir = site({
      "one.html": "<p>localStorage</p><script>let localStorageKey, documentCookies</script>",
      "handler.html": '<body onload="sessionStorage.clear()">',
      "two.html": "<script>read(document['cookie'])</script>",
    });
    expect(ready(join(dir, "one.html")).said).toBe("");
    expect(ready(join(dir, "handler.html")).said).toContain("sessionStorage");
    expect(ready(join(dir, "two.html")).said).toContain("document.cookie");
  });

  test("a folder with an index.html goes along whole, but for hidden files and packages", () => {
    const dir = site({
      "index.html": `<a href="more/b.html">b</a>`,
      "more/b.html": "b",
      "any.thing": "x",
      ".git/config": "x",
      ".env": "x",
      "node_modules/x/index.js": "x",
    });
    expect(isPageFolder(dir)).toBe(true);
    expect(isPageFolder(join(dir, "more"))).toBe(false);
    const page = folderFiles(dir);
    expect(paths(page)).toEqual(["any.thing", "more/b.html"]);
    expect(page.name).toEndWith(".html");
  });

  test("the agent hears what goes along, what is not there, and what a page here cannot reach", () => {
    const dir = site({
      "page.html": `<img src="p.png"><img src="q.png"><script src="/assets/app.js"></script>`,
      "p.png": "P",
    });
    const { pages, said } = ready(join(dir, "page.html"));
    expect([...pages.keys()]).toEqual([1]);
    expect(said).toContain("page.html brings 1 file: p.png");
    expect(said).toContain("page.html loads q.png, which is not there");
    expect(said).toContain("page.html loads /assets/app.js from the site's root");
    expect(said).not.toContain("slow");
  });

  test("a heavy page is named with what is heavy in it", () => {
    const big = "x".repeat(HEAVY_PAGE);
    const beside = site({ "page.html": `<video src="a.webm"></video><img src="p.png">`, "a.webm": big, "p.png": "P" }); // prettier-ignore
    expect(ready(join(beside, "page.html")).said).toContain(
      "warning: page.html is 5.0 MB with its files, which is slow on an ordinary line. Heaviest: a.webm (5.0 MB), p.png (1 B).",
    );
    const packed = site({ "page.html": big });
    expect(ready(join(packed, "page.html")).said).toContain("page.html is 5.0 MB in one file");
  });
});
