import { expect, test } from "bun:test";
import { Transport } from "@/lib/playback";
import { mediaMember } from "./viewers.tsx";

/** A media element that has loaded nothing yet, as on a phone before the tap. */
function unloaded(answer: () => Promise<void>) {
  const element = {
    duration: NaN,
    currentTime: 0,
    muted: false,
    playbackRate: 1,
    asked: 0,
    play() {
      element.asked++;
      return answer();
    },
    pause() {},
  };
  return element;
}

const still = { schedule: () => () => {} };

test("a tap plays a clip that has not loaded, within the tap: Safari refuses one asked for later", () => {
  // Its length read when it was sent, or known to nobody.
  for (const known of [13.6, undefined]) {
    const element = unloaded(() => new Promise(() => {}));
    const transport = new Transport(still);
    transport.join(mediaMember(element as unknown as HTMLMediaElement, transport, known));
    expect(element.asked).toBe(0);
    transport.toggle();
    expect(element.asked).toBe(1);
  }
});

test("a play the browser refuses goes back to Play, never playing with nothing moving", async () => {
  const refused = Object.assign(new Error("needs a tap"), { name: "NotAllowedError" });
  const element = unloaded(() => Promise.reject(refused));
  const transport = new Transport(still);
  transport.join(mediaMember(element as unknown as HTMLMediaElement, transport, 5));
  transport.play();
  await Promise.resolve();
  await Promise.resolve();
  expect(transport.playing).toBe(false);
});

test("the files off screen are let in once the one on screen has come whole, and stay in", () => {
  const transport = new Transport(still);
  let heard = 0;
  transport.subscribe(() => heard++);
  expect(transport.settled).toBe(false);
  transport.settle();
  transport.settle();
  expect(transport.settled).toBe(true);
  expect(heard).toBe(1);
});
