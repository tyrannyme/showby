import { expect, test } from "bun:test";
import { screenAt, whereItStopped } from "./where";

test("names the screen by its menu name", () => {
  expect(screenAt("/")).toBe("Queue");
  expect(screenAt("/quick")).toBe("Quick");
  expect(screenAt("/record/12")).toBe("Record");
  expect(screenAt("/maps/game/levels")).toBe("Maps");
  expect(screenAt("/hall")).toBe("Hall of fame");
});

test("says the screen, the ask in front and the window's size", () => {
  const size = { width: 1920, height: 880 };
  expect(whereItStopped({ path: "/", front: 2248, ...size })).toBe(
    "Screen: Queue. Ask on screen: #2248. Window: 1920 × 880.",
  );
  expect(whereItStopped({ path: "/", front: null, ...size })).toBe(
    "Screen: Queue. Window: 1920 × 880.",
  );
  expect(whereItStopped({ path: "/record/31", front: 2248, ...size })).toBe(
    "Screen: Record. Ask on screen: #31. Window: 1920 × 880.",
  );
  expect(whereItStopped({ path: "/settings", front: 2248, ...size })).toBe(
    "Screen: Settings. Window: 1920 × 880.",
  );
});
