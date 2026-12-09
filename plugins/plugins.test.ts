import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { moduleProblems, toPluginModule } from "../packages/plugin/src/index.ts";
import { PluginManifest } from "../packages/protocol/src/model.ts";
import { outcome, sameLane } from "./lane-history/index.js";
import { loopSeek, clock } from "./loop/index.js";
import { inline, parse, safeHref } from "./markdown/parse.js";

const ids = readdirSync(import.meta.dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "examples" && d.name !== "node_modules")
  .map((d) => d.name);

describe("first-party plugins", () => {
  test("there is one for each extension point, with the markdown kind's own price and only the rating control answering", async () => {
    {
      // there is one for each extension point
      expect(ids.toSorted()).toEqual(["lane-history", "loop", "markdown", "rating"]);
    }
    {
      // the markdown kind has its own price
      const manifest = PluginManifest.parse(
        await Bun.file(`${import.meta.dir}/markdown/showby.json`).json(),
      );
      expect(manifest.kinds?.[0]).toMatchObject({ kind: "doc", price: 30 });
      expect(manifest.kinds?.[0]?.match.ext).toContain(".md");
    }
    {
      // the rating control answers and the loop control only inspects
      const rating = PluginManifest.parse(
        await Bun.file(`${import.meta.dir}/rating/showby.json`).json(),
      );
      const loop = PluginManifest.parse(
        await Bun.file(`${import.meta.dir}/loop/showby.json`).json(),
      );
      expect(rating.controls?.[0]?.answers).toBe(true);
      expect(loop.controls?.[0]?.answers).toBeUndefined();
    }
  });

  for (const id of ids) {
    test(`${id}'s manifest is valid and its module exports what it declares`, async () => {
      const raw: unknown = await Bun.file(`${import.meta.dir}/${id}/showby.json`).json();
      const manifest = PluginManifest.parse(raw);
      expect(manifest.id).toBe(id);
      expect(manifest.entry).toBeDefined();
      const module = toPluginModule(await import(`./${id}/${manifest.entry}`));
      expect(moduleProblems(manifest, module)).toEqual([]);
      for (const kind of manifest.kinds ?? []) {
        expect(typeof module.viewers?.[kind.kind]).toBe("function");
      }
    });
  }
});

describe("markdown", () => {
  test("raw HTML stays text, only http, https and mailto links are kept, and pictures become links", () => {
    {
      // raw HTML stays text
      expect(parse("<script>alert(1)</script>")).toEqual([
        { type: "paragraph", children: [{ type: "text", text: "<script>alert(1)</script>" }] },
      ]);
    }
    {
      // only http, https and mailto links are kept, and pictures become links
      expect(safeHref("javascript:alert(1)")).toBeNull();
      expect(safeHref(" https://example.com ")).toBe("https://example.com");
      expect(inline("[x](javascript:alert(1))")).toEqual([
        { type: "link", href: null, children: [{ type: "text", text: "x" }] },
      ]);
      expect(inline("![cat](https://example.com/cat.png)")).toEqual([
        {
          type: "link",
          href: "https://example.com/cat.png",
          children: [{ type: "text", text: "Picture: cat" }],
        },
      ]);
    }
  });

  test("headings, lists, code, quotes and tables, without taking snake_case words for emphasis", () => {
    {
      // headings, lists, code, quotes and tables
      const doc = parse(
        [
          "# Title",
          "",
          "Some **bold**, *em*, `code` and ~~gone~~.",
          "",
          "- one",
          "- two",
          "  - nested",
          "",
          "3. three",
          "4. four",
          "",
          "```js",
          "let a = '<b>';",
          "```",
          "",
          "> quoted",
          "",
          "| a | b |",
          "|:--|--:|",
          "| 1 | 2 |",
          "",
          "---",
        ].join("\n"),
      );
      expect(doc.map((b) => b.type)).toEqual([
        "heading",
        "paragraph",
        "list",
        "list",
        "code",
        "quote",
        "table",
        "rule",
      ]);
      expect(doc[1]).toEqual({
        type: "paragraph",
        children: [
          { type: "text", text: "Some " },
          { type: "strong", children: [{ type: "text", text: "bold" }] },
          { type: "text", text: ", " },
          { type: "em", children: [{ type: "text", text: "em" }] },
          { type: "text", text: ", " },
          { type: "code", text: "code" },
          { type: "text", text: " and " },
          { type: "del", children: [{ type: "text", text: "gone" }] },
          { type: "text", text: "." },
        ],
      });
      const bullets = doc[2];
      expect(bullets?.type === "list" && bullets.items[1]?.map((b) => b.type)).toEqual([
        "paragraph",
        "list",
      ]);
      expect(doc[3]).toMatchObject({ ordered: true, start: 3 });
      expect(doc[4]).toEqual({ type: "code", lang: "js", text: "let a = '<b>';" });
      expect(doc[6]).toMatchObject({ align: ["left", "right"] });
    }
    {
      // snake_case words are not emphasis
      expect(inline("a snake_case_name here")).toEqual([
        { type: "text", text: "a snake_case_name here" },
      ]);
    }
  });
});

describe("loop and lane history", () => {
  test("the loop jumps back to its start at its end, and only while playing", () => {
    const loop = { start: 1, end: 3 };
    expect(loopSeek(loop, 3.01, true)).toBe(1);
    expect(loopSeek(loop, 2, true)).toBeNull();
    expect(loopSeek(loop, 3.5, false)).toBeNull();
    expect(loopSeek({ start: 1, end: null }, 9, true)).toBeNull();
    expect(clock(62.5)).toBe("1:02.50");
  });

  test("lane history says how each ask ended, and follows the lane within its own project only", () => {
    {
      // lane history says how each ask ended
      const base = {
        id: 1,
        kind: "ask" as const,
        project: "p",
        lane: "l",
        question: "q",
        choices: [{ label: "Left" }, { label: "Right" }],
        files: [],
        price: 5,
        createdAt: "",
        queuedAt: "",
      };
      const verdict = (answer: object) => ({ id: 1, askId: 1, at: "", answer }) as never;
      expect(
        outcome({ ...base, state: "answered", verdict: verdict({ kind: "choice", choice: 1 }) }),
      ).toBe("Right");
      expect(
        outcome({
          ...base,
          state: "answered",
          verdict: verdict({ kind: "custom", control: "rating/score", value: { score: 4 } }),
        }),
      ).toBe('rating/score: {"score":4}');
      expect(outcome({ ...base, state: "returned", returnReason: "Too dark" })).toBe(
        "Returned: Too dark",
      );
      expect(outcome({ ...base, state: "open" })).toBe("");
    }
    {
      // lane history follows the lane within its own project only
      const ask = { project: "game", lane: "main" };
      expect(sameLane({ project: "game", lane: "main" }, ask)).toBe(true);
      expect(sameLane({ project: "tool", lane: "main" }, ask)).toBe(false);
      expect(sameLane({ lane: "main" }, ask)).toBe(false);
    }
  });
});
