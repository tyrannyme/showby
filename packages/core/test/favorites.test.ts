import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("favorites", () => {
  test("the person stars an fyi or an answered ask, and takes the star off", () => {
    const r = rig();
    const { ask: fyi } = r.ask({ kind: "fyi", question: "The new title screen.", files: [] });
    const { ask } = r.ask({ question: "Which?", choices: [{ label: "A" }, { label: "B" }] });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "choice", choice: 1 } });

    const starred = r.core.favorite(PERSON, { id: fyi.id, on: true });
    expect(starred.favoriteAt).toBe(r.now());
    expect(r.core.getAsk(PERSON, { id: fyi.id }).ask.favoriteAt).toBe(r.now());
    r.core.favorite(PERSON, { id: ask.id, on: true });
    expect(r.core.queue(PERSON, undefined).favorites).toBe(2);

    const off = r.core.favorite(PERSON, { id: fyi.id, on: false });
    expect(off).not.toHaveProperty("favoriteAt");
    expect(r.core.queue(PERSON, undefined).favorites).toBe(1);
    // Saying it again changes nothing and writes no second event.
    r.core.favorite(PERSON, { id: fyi.id, on: false });
    const history = r.core.getAsk(PERSON, { id: fyi.id }).history.map((e) => e.type);
    expect(history.filter((type) => type === "ask.favorite")).toHaveLength(2);
  });

  test("the favorites filter lists only favorites, the newest made first, page by page", () => {
    const r = rig();
    const [one, , three, four] = [1, 2, 3, 4].map(
      (n) => r.ask({ kind: "fyi", question: `Step ${n}.`, files: [] }).ask.id,
    ) as [number, number, number, number];
    // Starred out of id order: 3, then 1, then 4.
    for (const id of [three, one, four]) {
      r.core.favorite(PERSON, { id, on: true });
      r.advance(1);
    }
    const all = r.core.listAsks(PERSON, { favorites: true }).asks.map((a) => a.id);
    expect(all).toEqual([four, one, three]);
    const first = r.core.listAsks(PERSON, { favorites: true, limit: 2 });
    expect(first.asks.map((a) => a.id)).toEqual([four, one]);
    const rest = r.core.listAsks(PERSON, { favorites: true, limit: 2, before: first.next });
    expect(rest.asks.map((a) => a.id)).toEqual([three]);
    expect(rest.next).toBeUndefined();
  });

  test("an agent's token cannot star, list favorites, or see a star", () => {
    const r = rig();
    const { ask } = r.ask({ kind: "fyi", question: "Done.", files: [] });
    r.core.favorite(PERSON, { id: ask.id, on: true });
    const agent = r.core.authenticate(
      r.core.createToken(PERSON, { name: "agent", scopes: ["ask", "watch"] }).secret,
    )!;
    expect(refusal(() => r.core.favorite(agent, { id: ask.id, on: false })).code).toBe("forbidden");
    expect(refusal(() => r.core.listAsks(agent, { favorites: true })).code).toBe("forbidden");
    const read = [
      r.core.getAsk(agent, { id: ask.id }),
      r.core.listAsks(agent, {}),
      r.core.events(agent, {}),
    ];
    expect(JSON.stringify(read)).not.toMatch(/favorite/i);
  });
});
