import { expect, test } from "bun:test";
import { isValidElement, type ReactElement } from "react";
import { SignedFrame } from "./screens.tsx";

type Slots = ReactElement<{ children: unknown[] }>;

/** What each slot of the frame holds: the pages must sit in the same one in both layouts. */
function slots(deck: boolean) {
  const frame = SignedFrame({
    deck,
    rail: <nav />,
    menu: <aside />,
    children: <p>pages</p>,
  }) as Slots;
  return frame.props.children.map((child) => (isValidElement(child) ? child.type : child));
}

test("the deck and the desk keep the pages in the same place, so a resize never remounts them", () => {
  expect(slots(false)).toEqual(["nav", "main", "aside"]);
  expect(slots(true)).toEqual([null, "main", "aside"]);
});
