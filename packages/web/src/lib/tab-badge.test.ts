import { describe, expect, test } from "bun:test";
import { badgeCount } from "@showby/protocol";
import { DOT_COLOUR, tabIcon, tabIconSvg, tabTitle } from "./tab-badge.ts";

describe("the tab's badge", () => {
  test("zero or an unknown count shows the plain icon and title; a count goes in the title, capped at 99+, with a dot drawn again only when that changes", () => {
    for (const count of [0, null]) {
      expect(tabTitle(count)).toBe("Showby");
      expect(tabIcon(count)).toBe("plain");
    }
    expect(tabIconSvg("plain")).not.toContain(DOT_COLOUR);
    expect(tabTitle(1)).toBe("(1) Showby");
    expect(tabTitle(9)).toBe("(9) Showby");
    expect(tabTitle(12)).toBe("(12) Showby");
    expect(tabTitle(250)).toBe("(99+) Showby");
    for (const count of [1, 9, 12]) expect(tabIcon(count)).toBe("dot");
    expect(tabIconSvg("dot")).toContain(DOT_COLOUR);
    expect(tabIcon(3)).toBe(tabIcon(4));
    expect(tabIcon(0)).not.toBe(tabIcon(1));
  });

  test("the count is the app badge's: the asks in front and quick asks, or held asks for a review-only device", () => {
    const counts = { window: 2, quick: 5, held: 3 };
    expect(tabTitle(badgeCount(["answer", "review"], counts))).toBe("(7) Showby");
    expect(tabTitle(badgeCount(["review"], counts))).toBe("(3) Showby");
    expect(tabTitle(badgeCount(["watch"], counts))).toBe("Showby");
  });
});
