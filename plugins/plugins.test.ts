import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { moduleProblems, toPluginModule } from "../packages/plugin/src/index.ts";
import { PluginManifest } from "../packages/protocol/src/model.ts";
import { earlierAsks, outcome, sameLane } from "./lane-history/index.js";
import { loopSeek, clock } from "./loop/index.js";
import { readStart } from "./markdown/index.js";
import { inline, parse, safeHref } from "./markdown/parse.js";
import { shiftScore } from "./rating/index.js";

const ids = readdirSync(import.meta.dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name !== "examples" && d.name !== "node_modules")
  .map((d) => d.name);

describe("first-party plugins", () => {
  test("there is one for each extension point, with the markdown kind and only the rating control answering", async () => {
    {
      // there is one for each extension point
      expect(ids.toSorted()).toEqual(["lane-history", "loop", "markdown", "rating"]);
    }
    {
      // the markdown kind is its own
      const manifest = PluginManifest.parse(
        await Bun.file(`${import.meta.dir}/markdown/showby.json`).json(),
      );
      expect(manifest.kinds?.[0]).toMatchObject({ kind: "doc" });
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

  test("a bare address is a link, whole, without the sentence's last stop", () => {
    const link = (href: string) => ({
      type: "link" as const,
      href,
      children: [{ type: "text" as const, text: href }],
    });
    expect(inline("See https://example.com/_a_/b_c?d=1.")).toEqual([
      { type: "text", text: "See " },
      link("https://example.com/_a_/b_c?d=1"),
      { type: "text", text: "." },
    ]);
    expect(inline("**http://127.0.0.1:7415**")).toEqual([
      { type: "strong", children: [link("http://127.0.0.1:7415")] },
    ]);
    expect(inline("xhttps://example.com https://")).toEqual([
      { type: "text", text: "xhttps://example.com https://" },
    ]);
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

describe("markdown on long or unclosed text", () => {
  // Each of these took seconds to minutes when every unclosed "*", "_" or "["
  // searched to the end of its paragraph.
  const globs = "files matching *.ts and *.js were skipped ";
  const cases: [string, string][] = [
    ["globs in one 200 KB paragraph", globs.repeat(200_000 / globs.length)],
    ["unclosed ** in 200 KB", "**a ".repeat(50_000)],
    ["unclosed ![ in 200 KB", "![".repeat(100_000)],
    ["unclosed _ in 200 KB", "_a ".repeat(66_000)],
    ["globs in one 2 MB paragraph", globs.repeat(2_000_000 / globs.length)],
    [
      "backtick runs that never close, longest first",
      `a ${Array.from({ length: 1900 }, (_, k) => "`".repeat(1900 - k)).join(" ")}`,
    ],
    ["a million nested quotes", `${"> ".repeat(1_000_000)}x`],
  ];
  for (const [name, text] of cases) {
    test(`${name} reads in well under a second`, () => {
      // Processor time, not the clock's: a busy machine must not fail this.
      const started = process.cpuUsage();
      parse(text);
      const { user, system } = process.cpuUsage(started);
      expect((user + system) / 1000).toBeLessThan(1000);
    });
  }

  test("unclosed marks stay text, and closed ones still work after them", () => {
    expect(inline("*.ts and *.js, [x and ![y")).toEqual([
      { type: "text", text: "*.ts and *.js, [x and ![y" },
    ]);
    expect(inline("`` a ` b ``")).toEqual([{ type: "code", text: "a ` b" }]);
    expect(inline("**a `c` *b* d** e")).toEqual([
      {
        type: "strong",
        children: [
          { type: "text", text: "a " },
          { type: "code", text: "c" },
          { type: "text", text: " " },
          { type: "em", children: [{ type: "text", text: "b" }] },
          { type: "text", text: " d" },
        ],
      },
      { type: "text", text: " e" },
    ]);
  });
});

const bytes = (text: string) => new TextEncoder().encode(text);

describe("markdown file loading", () => {
  test("a range answer says the file goes on when its total is larger", async () => {
    const part = new Response(bytes("# Hi"), {
      status: 206,
      headers: { "Content-Range": "bytes 0-3/100" },
    });
    expect(await readStart(part, 4)).toEqual({ text: "# Hi", cut: true });
    const whole = new Response(bytes("# Hi"), {
      status: 206,
      headers: { "Content-Range": "bytes 0-3/4" },
    });
    expect(await readStart(whole, 10)).toEqual({ text: "# Hi", cut: false });
  });

  test("a whole file sent anyway is read only up to the limit, cut at a whole character", async () => {
    // "é" is two bytes, so a limit of 4 falls inside the second one.
    const response = new Response(bytes("aéé" + "x".repeat(1000)));
    expect(await readStart(response, 4)).toEqual({ text: "aé", cut: true });
    expect(await readStart(new Response(bytes("aé")), 4)).toEqual({ text: "aé", cut: false });
  });

  test("an empty file is empty, and a failed load says its status", async () => {
    const empty = new Response(null, { status: 416, headers: { "Content-Range": "bytes */0" } });
    expect(await readStart(empty, 4)).toEqual({ text: "", cut: false });
    expect(readStart(new Response("gone", { status: 404 }), 4)).rejects.toThrow("status 404");
  });
});

const press = (key: string, code: string, shiftKey = true) => ({
  key,
  code,
  shiftKey,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
});

describe("rating keys", () => {
  test("Shift and a digit scores, but a digit the layout types with Shift does not", () => {
    // QWERTY: Shift+3 gives "#".
    expect(shiftScore(press("#", "Digit3"))).toBe(3);
    // AZERTY: the digit 1 itself needs Shift, so the person typed 1 to see file 1.
    expect(shiftScore(press("1", "Digit1"))).toBeNull();
    expect(shiftScore(press("3", "Digit3", false))).toBeNull();
    expect(shiftScore(press("^", "Digit6"))).toBeNull();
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
        createdAt: "",
        queuedAt: "",
      };
      const verdict = (answer: object) => ({ id: 1, askId: 1, at: "", answer }) as never;
      expect(
        outcome({ ...base, state: "answered", verdict: verdict({ kind: "choice", choice: 1 }) }),
      ).toBe("Right");
      expect(
        outcome({ ...base, state: "answered", verdict: verdict({ kind: "picks", picks: [0, 1] }) }),
      ).toBe("Left, Right");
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

  test("lane history lists only the lane's asks from before this one", async () => {
    const all = [9, 8, 7, 6, 5].map((id) => ({ id, kind: id === 7 ? "fyi" : "ask" }));
    let asked: Record<string, unknown> = {};
    const client = {
      listAsks: async (input?: { kind?: string; before?: number; limit?: number }) => {
        asked = input ?? {};
        const asks = all
          .filter((a) => !input?.kind || a.kind === input.kind)
          .filter((a) => !input?.before || a.id < input.before)
          .slice(0, input?.limit);
        return { asks } as never;
      },
    };
    const asks = await earlierAsks(client, { id: 8, project: "game", lane: "main" } as never);
    expect(asks.map((a) => a.id)).toEqual([6, 5]);
    expect(asked).toMatchObject({ project: "game", lane: "main", kind: "ask", before: 8 });
  });
});
