// Records the real page on a sample Showby being answered, for the
// top of the site: at a desk, a line typed and a key pressed, then the next ask;
// on a phone, a choice's still tapped to show it and the choice tapped, then the next ask. Each is
// encoded as WebM (VP9) and as MP4 (H.264, for Safari), with a WebP poster.
//
//   bun run site/recording.ts
//
// Needs Chrome (or Chromium), ffmpeg with libvpx-vp9 and libopenh264, and
// ImageMagick (`magick`). The build does not need any of them: the recordings
// it writes are committed with the other captures.
import { join } from "node:path";
import type { Page } from "./cdp.ts";
import { INTRO, clipsReady, click, find, key, notNow, run, shoot, toAsk } from "./shots.ts";

const out = join(import.meta.dir, "src", "captures");

/** A finger on the button for a moment, so its pressed look shows. */
async function tap(page: Page, text: string): Promise<void> {
  const { x, y } = await find(page, text);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await Bun.sleep(140);
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function type(page: Page, text: string): Promise<void> {
  for (const char of text) {
    await page.send("Input.insertText", { text: char });
    await Bun.sleep(45);
  }
}

await shoot(["ffmpeg", "magick"], async ({ open, work, again }) => {
  /**
   * Records the screen while `act` runs, then encodes it at `width` pixels wide.
   * Chrome sends a frame only when the screen changes, so each frame is held
   * until the next one arrives, as long as it was on screen.
   */
  async function record(page: Page, name: string, width: number, act: () => Promise<void>) {
    const frames: { file: string; at: number }[] = [];
    const writes: Promise<unknown>[] = [];
    page.on("Page.screencastFrame", (params) => {
      const file = join(work, `${name}-${String(frames.length).padStart(5, "0")}.jpg`);
      frames.push({ file, at: Date.now() / 1000 });
      writes.push(Bun.write(file, Buffer.from(params.data, "base64")));
      void page.send("Page.screencastFrameAck", { sessionId: params.sessionId });
    });
    // Chrome sends a still screen only when the next change comes, so one
    // pixel, too faint to see, changes on every frame while recording.
    await page.eval(`(() => {
      const tick = document.createElement("div");
      tick.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;z-index:9999";
      document.body.append(tick);
      let odd = false;
      const step = () => {
        odd = !odd;
        tick.style.background = odd ? "rgba(0,0,0,0.01)" : "rgba(0,0,0,0.02)";
        requestAnimationFrame(step);
      };
      step();
    })()`);
    await page.send("Page.startScreencast", { format: "jpeg", quality: 95, everyNthFrame: 1 });
    await Bun.sleep(300);
    const from = Date.now() / 1000;
    await act();
    const to = Date.now() / 1000;
    await page.send("Page.stopScreencast");
    await Promise.all(writes);

    // Only the frames inside the act, the first one starting it.
    const kept = frames.filter((frame, i) => frame.at >= from || (frames[i + 1]?.at ?? 0) > from);
    const list = kept.map((frame, i) => {
      const length = (kept[i + 1]?.at ?? to) - Math.max(frame.at, from);
      return `file '${frame.file}'\nduration ${Math.max(length, 0.001).toFixed(4)}\n`;
    });
    const listFile = join(work, `${name}.txt`);
    await Bun.write(listFile, `${list.join("")}file '${kept.at(-1)!.file}'\n`);

    const input = ["-y", "-f", "concat", "-safe", "0", "-i", listFile];
    const scale = `fps=30,scale=${width}:-2:flags=lanczos,format=yuv420p`;
    const file = (ext: string) => join(out, `${name}.${ext}`);
    await run`ffmpeg ${input} -vf ${scale} -c:v libvpx-vp9 -b:v 0 -crf 40 -row-mt 1 -deadline good -cpu-used 1 -an ${file("webm")}`;
    await run`ffmpeg ${input} -vf ${scale} -c:v libopenh264 -b:v 900k -an -movflags +faststart ${file("mp4")}`;
    // The poster is the first frame, so nothing jumps when the recording starts.
    await run`magick ${kept[0]!.file} -strip -resize ${width}x -quality 82 ${file("webp")}`;
    const size = (ext: string) => `${(Bun.file(file(ext)).size / 1024).toFixed(0)} KB`;
    console.log(
      `recorded ${name}: ${(to - from).toFixed(1)} s, webm ${size("webm")}, mp4 ${size("mp4")}, poster ${size("webp")}`,
    );
  }

  // A phone, short enough that the take, the question and the answers fill it:
  // the notifications prompt put away, then the intro ask with its three clips.
  const phone = await open({ width: 390, height: 700, scale: 2, mobile: true });
  await phone.until(`document.body.innerText.includes("Turn on notifications")`);
  await notNow(phone);
  await toAsk(phone, INTRO);
  await clipsReady(phone);
  await click(phone, "Play");
  await record(phone, "hero-phone", 720, async () => {
    await Bun.sleep(1700);
    await tap(phone, "Show B, Fractal");
    await Bun.sleep(1900);
    await tap(phone, "B Fractal");
    await Bun.sleep(2300);
    await tap(phone, "A Ship it");
    await Bun.sleep(2100);
  });
  await phone.close();
  // The phone answered the asks the desk answers.
  await again();

  // A desk, at a size whose words stay legible when the hero shows it at about
  // 800 px: the intro ask, a line typed, B with Alt to send it with Fractal, then the next ask.
  const desk = await open({ width: 1120, height: 700, scale: 2 });
  await toAsk(desk, INTRO, 3);
  await clipsReady(desk);
  await click(desk, "Play", 400);
  await record(desk, "hero-desk", 1680, async () => {
    await Bun.sleep(2200);
    await key(desk, "/");
    await Bun.sleep(250);
    await type(desk, "Calm, and it holds on the logo");
    await Bun.sleep(500);
    await key(desk, "b", true);
    await Bun.sleep(2300);
    await key(desk, "a");
    await Bun.sleep(2100);
  });
  await desk.close();
});
