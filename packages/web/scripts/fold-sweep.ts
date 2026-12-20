// bun run sweep:fold — before a release. Shows a long ask (six choices, each with its own
// picture and a description), then one that takes several picks of ten, then seven with
// remarks half-written on three of them, at the front of the queue in a development build, with
// scrollbars that take room, and steps the window through every height at desk and phone
// widths. Fails on any console error or a screen that stopped working: a layout that feeds on
// its own measurement shows only at particular heights, which no unit test walks.
import { join } from "node:path";
import { createServer } from "vite";
import { launch } from "../../../site/cdp.ts";
import { startShowby } from "./sample.ts";

const SIZES = [
  { width: 1920, from: 600, to: 1440, mobile: false },
  { width: 1680, from: 600, to: 1300, mobile: false },
  { width: 1366, from: 560, to: 1000, mobile: false },
  { width: 390, from: 560, to: 940, mobile: true },
];
const STEP = Number(process.argv[2] ?? 3);

const showby = await startShowby(false);
const bytes = await Bun.file(join(import.meta.dir, "..", "sample", "picture.jpg")).bytes();
const blob = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
await showby.client.putBlob(blob, bytes);
const long = (labels: string[], multi: boolean) =>
  showby.client.ask({
    project: "sweep",
    lane: "fold",
    question: multi
      ? "Which of the ten shapes would you keep? Pick any."
      : "Which of the six shapes should the finished piece take?",
    note: "Each one is drawn at the same size and lit the same way. Pick the shape that reads best from afar.",
    choices: labels.map((label, file) => ({
      label,
      description: `${label}: a tall outline with a clear top, read well at small sizes.`,
      file,
    })),
    files: labels.map((label) => ({
      name: `${label}.jpg`,
      mime: "image/jpeg",
      kind: "picture" as const,
      blob,
    })),
    ...(multi ? { multi } : {}),
  });
const ASKS = [
  { labels: ["Court", "Drum", "Major", "Garden", "Fort", "Tower"], multi: false },
  {
    labels: ["Court", "Drum", "Major", "Garden", "Fort", "Tower", "Arch", "Spire", "Dome", "Keep"],
    multi: true,
  },
  {
    labels: ["Court", "Drum", "Major", "Garden", "Fort", "Tower", "Arch"],
    multi: true,
    remarks: true,
  },
];
/** Remarks as the page keeps them half-written, in this tab (lib/drafts.ts), on an open Showby. */
const remarked = (id: number) =>
  JSON.stringify({
    owner: "open",
    drafts: [],
    remarks: [
      [
        id,
        [
          [0, "too thin"],
          [2, "this one, but shorter, and with less of the top so it reads from afar"],
          [5, "keep"],
        ],
      ],
    ],
  });

process.env.SHOWBY_DEV_SERVER = showby.url;
const vite = await createServer({
  root: join(import.meta.dir, ".."),
  logLevel: "warn",
  server: { port: 0, host: "localhost" },
});
await vite.listen();
const pageUrl = vite.resolvedUrls!.local[0]!;
const browser = await launch({ scrollbars: true });
const problems: string[] = [];
try {
  for (const each of ASKS) {
    const { ask } = await long(each.labels, each.multi);
    const kind = `${each.labels.length} choices${each.multi ? ", several picks" : ""}${"remarks" in each ? ", remarks" : ""}`;
    for (const size of SIZES) {
      const page = await browser.open({
        width: size.width,
        height: size.from,
        scale: 1,
        mobile: size.mobile,
      });
      let height = size.from;
      const where = () => `${kind}, ${size.width} × ${height}`;
      page.on("Runtime.consoleAPICalled", (event) => {
        if (event.type !== "error") return;
        const text = event.args
          .map((arg: any) => String(arg.value ?? arg.description ?? "").split("\n")[0])
          .filter((line: string) => line && !/^%[a-z]$/.test(line))
          .join(" ");
        problems.push(`${where()}: ${text}`);
      });
      page.on("Runtime.exceptionThrown", (event) =>
        problems.push(
          `${where()}: ${event.exceptionDetails.exception?.description?.split("\n")[0]}`,
        ),
      );
      await page.goto(pageUrl);
      await page.until(`document.querySelector("main h1")`, 30000);
      if ("remarks" in each) {
        // A phone's first run offers notifications over the ask; this walk has seen it.
        await page.eval(`localStorage.setItem("showby.firstRun", "done")`);
        await page.eval(
          `sessionStorage.setItem("showby.drafts", ${JSON.stringify(remarked(ask.id))})`,
        );
        await page.goto(pageUrl);
        await page.until(`document.body.innerText.includes("too thin")`, 30000);
      }
      for (; height <= size.to; height += STEP) {
        await page.send("Emulation.setDeviceMetricsOverride", {
          width: size.width,
          height,
          deviceScaleFactor: 1,
          mobile: size.mobile,
        });
        const stopped = await page.eval<boolean>(
          `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
          done(document.body.innerText.includes("This screen stopped working")))))`,
        );
        if (stopped) {
          problems.push(`${where()}: the screen stopped working`);
          break;
        }
      }
      console.log(`${kind}: ${size.width} wide, ${size.from}–${size.to} high: walked`);
      await page.close();
    }
    await showby.client.withdraw({ id: ask.id });
  }
} finally {
  await browser.close();
  await vite.close();
  await showby.stop();
}
if (problems.length) {
  console.error(`The long ask broke the queue:\n${[...new Set(problems)].join("\n")}`);
  process.exit(1);
}
console.log("The long ask stayed up at every height.");
