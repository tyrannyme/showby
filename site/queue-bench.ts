// bun run bench:queue [runs] — medians from fresh Chrome profiles and disposable
// loopback queues. Use the built page, including its live socket and service worker.
import { join } from "node:path";
import { MEDIA, startShowby } from "../packages/web/scripts/sample.ts";
import { launch, type Page } from "./cdp.ts";

type Sample = Awaited<ReturnType<typeof startShowby>>;
const question = (id: number) => `Keep take ${id}?`;

async function seed({ client }: Sample, count: number) {
  if (!count) return;
  const files = [];
  for (const [name, mime, kind, duration] of [MEDIA.picture, MEDIA["clip-a"], MEDIA.sound]) {
    const bytes = await Bun.file(join(import.meta.dir, "../packages/web/sample", name)).bytes();
    const blob = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await client.putBlob(blob, bytes);
    files.push({ name, mime, kind, duration, blob });
  }
  for (let id = 1; id <= count; id++) {
    const file = files[(id - 1) % 4];
    await client.ask({
      project: "preview",
      lane: `batch-${Math.ceil(id / 4)}`,
      question: question(id),
      choices: [{ label: "Keep" }, { label: "Try again" }],
      note: file ? undefined : "Check the spacing and the contrast of the labels. ".repeat(40),
      files: file ? [file] : [],
      // The same few files go round, which a real ask may not do without saying so.
      again: true,
    });
  }
  if ((await client.queue()).window.length !== count) throw new Error("Incomplete queue");
}

const menu = 'button[aria-label^="Menu"]';
const choice = 'button[data-choice="0"]:enabled';
const list = 'section[aria-label="In front"]';

// Time in the renderer, independent of DevTools polling. Interactive means a
// laid-out headline and an enabled action. For an empty queue that is the menu.
const observe = (count: number) => `
  window.whenReady = (ready, click) => new Promise((resolve, reject) => {
    const start = click ? performance.now() : 0;
    const timer = setTimeout(() => reject(Error("Timed out: " + ready)), 10000);
    const observer = new MutationObserver(() => {
      const target = ready();
      if (!target || !target.getClientRects().length) return;
      observer.disconnect();
      clearTimeout(timer);
      resolve(performance.now() - start);
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    if (click) document.querySelector(click).click();
  });
  window.interactive = whenReady(() =>
    document.querySelector("main h1") && document.querySelector('${count ? choice : menu}'));
`;

async function measure(page: Page, sample: Sample, count: number) {
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: observe(count) });
  await page.goto(sample.url);
  const interactiveMs = await page.eval<number>("interactive");
  await page.until('performance.getEntriesByName("first-paint").length');
  // Include the initial socket catch-up and the next take's 300 ms look-ahead.
  await Bun.sleep(500);
  const load = await page.eval<Record<string, number>>(`(() => {
    const resources = performance.getEntriesByType("resource");
    const paths = prefix => resources.filter(r => new URL(r.name).pathname.startsWith(prefix));
    const bytes = rows => rows.reduce((sum, r) => sum + r.encodedBodySize, 0);
    return {
      paintMs: performance.getEntriesByName("first-paint")[0].startTime,
      jsBytes: bytes(resources.filter(r => r.name.endsWith(".js"))),
      cssBytes: bytes(resources.filter(r => r.name.endsWith(".css"))),
      queueReads: paths("/api/queue").length,
      queueBytes: bytes(paths("/api/queue")),
      mediaBytes: bytes(paths("/api/files/"))
    };
  })()`);
  const result: Record<string, number> = { ...load, interactiveMs };
  if (!count) return result;

  result.menuMs = await page.eval(
    `whenReady(() => document.querySelector('${list} button'), '${menu}')`,
  );
  // Scroll a viewport at a time, through to the final picture in the line.
  const id = count - 3;
  const target = `${list} button[title="${question(id)}"]`;
  await page.eval(`(async () => {
    const sheet = document.querySelector('[data-slot="sheet-content"]');
    for (let top = 0; top < sheet.scrollHeight; top += sheet.clientHeight * 0.8) {
      sheet.scrollTop = top;
      await new Promise(requestAnimationFrame);
    }
  })()`);
  await page.until(`document.querySelector('${target}')`);
  await page.send("HeapProfiler.collectGarbage");
  result.heapBytes = (await page.send("Runtime.getHeapUsage")).usedSize;
  result.rows = await page.eval(`document.querySelectorAll('${list} button').length`);
  const heading = (n: number) =>
    `document.querySelector("main h1")?.textContent === "${question(n)}"`;
  result.openMs = await page.eval(`whenReady(() =>
    ${heading(id)} && document.querySelector('${choice}'), '${target}')`);
  await page.until('document.querySelector("[data-stage-picture]")?.naturalWidth > 0');
  result.submitMs = await page.eval(`whenReady(() =>
    ${heading(id + 1)} && document.querySelector('${choice}'), '${choice}')`);
  // The page holds an answer for a few seconds, to be taken back, before it sends it.
  for (let tries = 0; (await sample.client.getAsk({ id })).ask.state !== "answered"; tries++) {
    if (tries === 80) throw new Error("No answer");
    await Bun.sleep(100);
  }
  await Bun.sleep(150);
  result.answerReads =
    (await page.eval<number>(
      'performance.getEntriesByName(location.origin + "/api/queue").length',
    )) - result.queueReads!;
  return result;
}

async function run(count: number) {
  const sample = await startShowby(false);
  try {
    await seed(sample, count);
    const browser = await launch();
    try {
      const page = await browser.open({ width: 1440, height: 900, scale: 1 });
      return await measure(page, sample, count);
    } finally {
      await browser.close();
    }
  } finally {
    await sample.stop();
  }
}

const runs = Number(process.argv[2] ?? 5);
if (!Number.isInteger(runs) || runs < 1) throw new Error("Give a positive number of runs.");
for (const count of [0, 20, 200, 500]) {
  const samples = [];
  for (let i = 0; i < runs; i++) samples.push(await run(count));
  const median: Record<string, number> = {};
  for (const key of Object.keys(samples[0]!)) {
    const values = samples.map((sample) => sample[key]!).toSorted((a, b) => a - b);
    const mid = (runs - 1) / 2;
    median[key] = +((values[Math.floor(mid)]! + values[Math.ceil(mid)]!) / 2).toFixed(1);
  }
  console.log(JSON.stringify({ count, runs, ...median }));
}
