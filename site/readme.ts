// Makes the README's pictures in docs/images from the real page on its sample
// data (`?mock`), in headless Chrome, and the command-line picture from a real
// session against a Showby run from source on a free port with its own state.
//
//   bun run site/readme.ts
//
// Needs Chrome (or Chromium) and ImageMagick (`magick`). Nothing reads the
// pictures but the README, so nothing else needs either.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { THEME_TOKENS } from "../packages/protocol/src/themes.ts";
import { root } from "./assets.ts";
import { launch, type Browser, type Clip, type Page, type Viewport } from "./cdp.ts";
import {
  box,
  click,
  dist,
  frame,
  key,
  needs,
  run,
  scratch,
  servePage,
  shows,
  toAsk,
} from "./shots.ts";

const out = join(root, "docs", "images");

/**
 * GitHub shows a README at most about 880 px wide. A desk 1100 px wide at
 * 1.6x makes a picture 1760 px wide, two device pixels for each of GitHub's,
 * with its words at about 80% of their size on screen.
 */
const DESK: Viewport = { width: 1100, height: 720, scale: 1.6 };
const PAPER: Viewport = { ...DESK, scheme: "light" };
const PHONE: Viewport = { width: 390, height: 844, scale: 2, mobile: true };

/** A thin neutral edge, so a dark picture keeps its shape on GitHub's dark page and a light one on its light page. */
const EDGE = "#7a7a7a";

needs("magick");
const work = scratch("readme");
mkdirSync(out, { recursive: true });

const room = (name: string) => THEME_TOKENS.find((token) => token.name === name)!.room;
const { base, stop } = servePage({ "/term.html": join(work, "term.html") });

/**
 * Writes a capture with its edge, as WebP where the take is media (smaller at
 * the same sharpness) or as PNG where it is flat interface.
 */
async function save(
  name: string,
  png: Uint8Array,
  format: "webp" | "png",
  edge = 2,
): Promise<void> {
  const source = join(work, `${name}-source.png`);
  await Bun.write(source, png);
  const file = join(out, `${name}.${format}`);
  const framed = ["-strip", "-bordercolor", EDGE, "-border", String(edge)];
  const encode =
    format === "webp"
      ? ["-quality", "90", "-define", "webp:method=6"]
      : ["-define", "png:compression-level=9"];
  run(["magick", source, ...framed, ...encode, file]);
  const size = run(["magick", "identify", "-format", "%w×%h", file]);
  console.log(`${name}.${format}: ${size}, ${(Bun.file(file).size / 1024).toFixed(0)} KB`);
}

/** The region around an element, padded and kept inside the page. */
async function around(page: Page, expression: string, pad: number): Promise<Clip> {
  const rect = await box(page, expression);
  const x = Math.max(0, Math.floor(rect.x - pad));
  const y = Math.max(0, Math.floor(rect.y - pad));
  return {
    x,
    y,
    width: Math.ceil(rect.x + rect.width + pad) - x,
    height: Math.ceil(rect.y + rect.height + pad) - y,
  };
}

/** The desk on ask #142, its three clips caught a few seconds in. */
async function deskOn142(browser: Browser, viewport: Viewport): Promise<Page> {
  const page = await browser.open(viewport);
  await page.goto(`${base}/?mock`);
  await toAsk(page, "Which intro reads best");
  await page.until(`document.querySelectorAll('[aria-label="The take"] video').length === 3`);
  await frame(page, 2600);
  return page;
}

// ---------------------------------------------------------------- the command line

const SHOWBY = ["bun", "run", join(root, "apps", "cli", "src", "main.ts")];
/** The session shown, each command broken where a person would break it. */
const SESSION: string[][][] = [
  [
    ["ask", "Which intro reads best on the title screen?"],
    ["intro-bars.webm", "intro-fractal.webm", "intro-sweep.webm"],
    [
      "--options",
      "--label",
      "Bars",
      "--label",
      "Fractal",
      "--label",
      "Sweep",
      "--thing",
      "title-intro",
    ],
  ],
  [["answers"]],
  [["answers"]],
];

const quote = (word: string) => (/^[\w./=-]+$/.test(word) ? word : `"${word}"`);

/**
 * Runs the session against a Showby started from source in remote mode, on a
 * free port, with its state in a scratch folder and a person token made for
 * this run, and answers the ask between the commands as the page would, with
 * the answer operation. Returns what a terminal would show.
 */
async function terminalSession(): Promise<string> {
  const home = join(work, "home");
  const folder = join(work, "game");
  mkdirSync(folder, { recursive: true });
  // The sample clips, under the names the ask gives them.
  const clips = ["clip-a", "clip-b", "clip-c"];
  SESSION[0]![1]!.forEach((name, i) => {
    run(["cp", join(dist, "mock", `${clips[i]}.webm`), join(folder, name)]);
  });
  const token = [...crypto.getRandomValues(new Uint8Array(24))]
    .map((byte) => byte.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 32);
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port;
  probe.stop(true);
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, SHOWBY_HOME: home, SHOWBY_PERSON_TOKEN: token };
  const server = Bun.spawn([...SHOWBY, "serve", "--remote", "--port", String(port)], {
    cwd: folder,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const started = Date.now();
    while (
      !(await fetch(`${url}/`).then(
        (r) => r.ok,
        () => false,
      ))
    ) {
      if (Date.now() - started > 20000) throw new Error("The local Showby did not start.");
      await Bun.sleep(200);
    }
    const cli = (args: string[]) => {
      const result = Bun.spawnSync([...SHOWBY, ...args], {
        cwd: folder,
        env: {
          ...env,
          SHOWBY_URL: url,
          SHOWBY_TOKEN: token,
          SHOWBY_PROJECT: "game",
          SHOWBY_LANE: "ui-polish",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0)
        throw new Error(`showby ${args.join(" ")} failed:\n${result.stderr}`);
      return `${result.stdout}${result.stderr}`.trimEnd();
    };
    // Off screen: a first ask makes the project, which then gets its icon, so
    // the ask shown does not remind the agent to add one. It is withdrawn.
    cli(["ask", "Is the icon set?", SESSION[0]![1]![0]!, "--thing", "icon-check"]);
    cli(["project", "icon", join(dist, "mock", "icon-game.svg")]);
    cli(["withdraw", "1"]);

    let shown = "";
    for (const [index, lines] of SESSION.entries()) {
      const typed = lines.map((words) => words.map(quote).join(" ")).join(" \\\n    ");
      shown += `$ showby ${typed}\n${cli(lines.flat())}\n`;
      if (index === 0) {
        const answer = await fetch(`${url}/api/answer`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            id: Number(/ask (\d+)/.exec(shown)![1]),
            verdict: { kind: "choice", choice: 1, text: "Calm, and it holds on the logo" },
          }),
        });
        if (!answer.ok) throw new Error(`The answer was refused: ${await answer.text()}`);
      }
    }
    return shown.trimEnd();
  } finally {
    server.kill();
    await server.exited;
  }
}

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The session as the page's mono face on its dark surface, the prompt in the accent. */
function terminalPage(session: string): string {
  let command = false;
  const lines = session.split("\n").map((line) => {
    if (line.startsWith("$ ")) {
      command = line.endsWith("\\");
      return `<b><i>$</i> ${escape(line.slice(2))}</b>`;
    }
    if (command) {
      command = line.endsWith("\\");
      return `<b>${escape(line)}</b>`;
    }
    return escape(line);
  });
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: "JetBrains Mono Variable"; font-weight: 100 800; src: url(/fonts/jetbrains-mono.woff2) format("woff2-variations"); }
html, body { margin: 0; background: ${room("background")}; }
pre { display: inline-block; margin: 0; padding: 22px 26px; background: ${room("surface")};
  color: ${room("dim")}; font: 400 14px/1.65 "JetBrains Mono Variable", monospace; }
b { color: ${room("foreground")}; font-weight: 500; }
i { color: ${room("accent")}; font-style: normal; }
</style><pre>${lines.join("\n")}</pre>`;
}

// ---------------------------------------------------------------- the pictures

const browser = await launch();
try {
  // The command line: a real session, drawn in the page's own type.
  const session = await terminalSession();
  await Bun.write(join(work, "term.html"), terminalPage(session));
  const term = await browser.open({ width: 900, height: 400, scale: 2 });
  await term.goto(`${base}/term.html`);
  await term.until(`document.fonts.status === "loaded"`);
  await save(
    "command-line",
    await term.shot({ clip: await around(term, `document.querySelector("pre")`, 0) }),
    "png",
  );
  await term.close();
  // The README keeps the same session as text, under the picture, for copying
  // and for screen readers.
  const readme = join(root, "README.md");
  const text = await Bun.file(readme).text();
  const block = /(command-line\.png[\s\S]*?```console\n)[\s\S]*?(\n```)/;
  if (block.test(text)) {
    await Bun.write(
      readme,
      text.replace(block, (_, start, end) => `${start}${session}${end}`),
    );
    console.log("wrote the session into README.md");
  } else console.log(`\nThe session, for the README:\n\n${session}\n`);

  // The desk on an ask with three options to compare.
  const desk = await deskOn142(browser, DESK);
  await save("desk", await desk.shot(), "webp");

  // One of them full size, the answers still along the bottom.
  await key(desk, "Enter");
  await Bun.sleep(500);
  await key(desk, "2");
  await Bun.sleep(500);
  // Space plays and pauses the clip in the full-size view.
  await key(desk, " ");
  await Bun.sleep(1800);
  await key(desk, " ");
  await Bun.sleep(400);
  await save("full-size", await desk.shot(), "webp");
  await key(desk, "Escape");
  await Bun.sleep(500);

  // The menu over the desk: the counts, the asks in front, the projects with
  // their icons, pause and focus.
  await click(desk, "Menu");
  if (await shows(desk, "Dismiss")) await click(desk, "Dismiss");
  const projects = await box(desk, `document.querySelector('section[aria-label="Projects"]')`);
  const menu = { x: 0, y: 0, width: DESK.width, height: Math.ceil(projects.y + projects.height) };
  await save("menu", await desk.shot({ clip: menu }), "webp");
  await desk.close();

  // The second look.
  const review = await browser.open(DESK);
  await review.goto(`${base}/review?mock`);
  await review.until(`document.querySelectorAll('[aria-label="The take"] video').length === 2`);
  await frame(review, 2600);
  await save("second-look", await review.shot(), "webp");
  await review.close();

  // Settings, Devices, signing in another device. The sample data makes the
  // code and link in the page's own memory: no server ever held them, so they
  // sign nothing in anywhere, and they are gone when the page closes.
  const settings = await browser.open({ ...DESK, height: 1400 });
  await settings.goto(`${base}/settings?mock=remote`);
  await settings.until(`document.body.innerText.includes("Sign in another device")`);
  await click(settings, "Sign in another device", 1000);
  await settings.until(`document.querySelector("section svg, section canvas, section img")`);
  const devices = `[...document.querySelectorAll("section")].find((s) => s.innerText.startsWith("Devices"))`;
  const top = await box(settings, devices);
  const panel = await box(
    settings,
    `[...${devices}.querySelectorAll("*")].find((el) => el.innerText?.startsWith("Sign in another device") && el.querySelector("svg, canvas, img"))`,
  );
  // From under the rule above the section to just past the pairing panel.
  const pad = 24;
  const clip: Clip = {
    x: Math.floor(top.x - pad),
    y: Math.ceil(top.y + 2),
    width: Math.ceil(top.width + pad * 2),
    height: Math.ceil(panel.y + panel.height - top.y + 8),
  };
  await save("devices", await settings.shot({ clip }), "png");
  await settings.close();

  // On a phone: the sign-in screen, then answering ask #142.
  const signin = await browser.open(PHONE);
  await signin.goto(`${base}/?mock=signed-out`);
  await signin.until(`document.body.innerText.includes("Sign in with a passkey")`);
  await Bun.sleep(400);
  await save("phone-signin", await signin.shot(), "png", 4);
  await signin.close();

  const phone = await browser.open(PHONE);
  await phone.goto(`${base}/?mock`);
  await Bun.sleep(1500);
  // The notifications offer, unless the desk's menu already put it away.
  if (await shows(phone, "Turn on notifications")) await click(phone, "Not now", 800);
  await phone.until(`!document.body.innerText.includes("Bring back")`, 30000);
  await toAsk(phone, "Which intro reads best");
  await frame(phone, 2600);
  await save("phone-answer", await phone.shot(), "webp", 4);
  await phone.close();

  // The light theme, paper, on a picture.
  const paper = await browser.open(PAPER);
  await paper.goto(`${base}/?mock`);
  await toAsk(paper, "forest backdrop");
  await Bun.sleep(800);
  await save("paper", await paper.shot(), "webp");
  await paper.close();
} finally {
  await browser.close();
  stop();
  rmSync(work, { recursive: true, force: true });
}
