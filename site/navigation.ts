// bun run test:navigation — a real page and a disposable queue in headless Chrome.
import { startShowby } from "../packages/web/scripts/sample.ts";
import { launch } from "./cdp.ts";

const sample = await startShowby(false);
try {
  await sample.client.ask({
    lane: "art",
    question: "Keep this crop?",
    files: [],
    choices: [{ label: "Keep" }, { label: "Change" }],
  });
  const browser = await launch();
  try {
    const page = await browser.open({ width: 1440, height: 900, scale: 1 });
    await page.goto(sample.url);
    await page.until('document.querySelector("main h1")');
    // Hold the first read long enough for both the lazy fallback and the
    // delayed loading label to paint if the queue leaves too soon.
    await page.eval(`
      const main = document.querySelector("main");
      const rail = document.querySelector("nav");
      const fetchNow = window.fetch;
      window.fetch = async (url, init) => {
        if (url === "/api/held") await new Promise(done => setTimeout(done, 500));
        return fetchNow(url, init);
      };
      window.gaps = [];
      function check() {
        const text = main.innerText;
        if (!main.isConnected || !rail.isConnected ||
            !(text.includes("Keep this crop?") || text.includes("Nothing is held."))) {
          gaps.push(text.slice(0, 80));
        }
        requestAnimationFrame(check);
      }
      check();
      rail.querySelector('a[href="/review"]').click();
    `);
    await page.until('main.innerText.includes("Nothing is held.")');
    await page.eval("rail.querySelector('a[href=\"/\"]').click()");
    await page.until('main.innerText.includes("Keep this crop?")');
    const gaps = await page.eval<string[]>("gaps");
    if (gaps.length)
      throw new Error(`${gaps.length} incomplete frames. First ${JSON.stringify(gaps[0])}`);
  } finally {
    await browser.close();
  }
} finally {
  await sample.stop();
}
