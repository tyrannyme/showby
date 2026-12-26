import { expect, test } from "bun:test";
import { createTurns, type Turn } from "./page-turns.ts";

function rig() {
  const due: (() => void)[] = [];
  const turns = createTurns((work) => void due.push(work));
  const went: string[] = [];
  const page = (name: string, onScreen: boolean): Turn => ({ onScreen, go: () => went.push(name) });
  const settle = () => {
    while (due.length > 0) due.shift()!();
  };
  return { turns, went, page, settle };
}

test("the page on screen loads first, and the others one at a time after it", () => {
  const { turns, went, page, settle } = rig();
  const [a, b, c] = [page("a", false), page("b", true), page("c", false)];
  for (const each of [a, b, c]) turns.wait(each);
  settle();
  expect(went).toEqual(["b"]);
  turns.over(b);
  settle();
  expect(went).toEqual(["b", "a"]);
  // Scrolled to while another loads off screen: it does not wait for that one.
  c.onScreen = true;
  turns.moved();
  settle();
  expect(went).toEqual(["b", "a", "c"]);
});

test("a page the person starts loads at once, and one that is gone lets the next go", () => {
  const { turns, went, page, settle } = rig();
  const [a, b, c] = [page("a", true), page("b", true), page("c", true)];
  turns.wait(a);
  settle();
  turns.wait(b, true);
  turns.wait(c);
  settle();
  expect(went).toEqual(["a", "b"]);
  turns.over(a);
  settle();
  expect(went).toEqual(["a", "b"]);
  turns.over(b);
  settle();
  expect(went).toEqual(["a", "b", "c"]);
});
