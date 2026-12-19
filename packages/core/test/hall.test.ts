import { describe, expect, test } from "bun:test";
import type { Actor, TokenInput } from "@showby/protocol";
import { PERSON } from "../src/index.ts";
import { refusal, rig as makeRig, type Rig } from "./helpers.ts";

let AGENT: Actor;
let OTHER_AGENT: Actor;
let WATCHER: Actor;

/** A rig with three real tokens: an agent kept to game/art, one kept to another project, a watcher. */
function rig(): Rig {
  const r = makeRig();
  const token = (input: Omit<TokenInput, "name">) =>
    r.core.authenticate(r.core.createToken(PERSON, { name: "t", ...input }).secret)!;
  AGENT = token({ scopes: ["ask"], project: "game", lane: "art" });
  OTHER_AGENT = token({ scopes: ["ask"], project: "other" });
  WATCHER = token({ scopes: ["watch"] });
  return r;
}

function answered(r: Rig, project = "game", lane = "art") {
  const { ask } = r.ask({
    project,
    lane,
    question: "Which world?",
    files: [r.file("a.png", { blobMime: "image/png" }), r.file("b.png", { blobMime: "image/png" })],
    choices: [
      { label: "Islands", file: 0, description: "Floating islands round the city" },
      { label: "Ring", file: 1 },
    ],
  });
  r.core.answer(PERSON, { id: ask.id, verdict: { kind: "choice", choice: 0 } });
  return ask;
}

describe("the hall of fame", () => {
  test("an agent reads only what was chosen: no friends' views, no words, no attachments", () => {
    const r = rig();
    const { ask } = r.ask({
      project: "game",
      lane: "art",
      question: "Which world?",
      choices: [{ label: "Islands" }, { label: "Ring" }],
    });
    const link = r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" });
    const friend = r.core.openShare(link.url.slice(link.url.indexOf("#") + 1));
    if ("error" in friend) throw friend.error;
    r.core.giveOpinion(friend.actor, { choice: 1, text: "Too dark" });
    const shot = r.file("mine.png", { blobMime: "image/png" });
    r.core.answer(PERSON, {
      id: ask.id,
      verdict: {
        kind: "choice",
        choice: 0,
        text: "Mine",
        files: [{ name: "mine.png", blob: shot.blob }],
      },
      withViews: true,
    });
    r.core.putInHall(PERSON, { id: ask.id, why: "Clear." });
    for (const reader of [OTHER_AGENT, AGENT, WATCHER]) {
      for (const read of [r.core.hall(reader, {}), r.core.hall(reader, { id: ask.id })]) {
        const [one] = read.entries;
        expect(one!.ask.verdict?.answer).toEqual({ kind: "choice", choice: 0 });
        expect(one!.ask.verdict).not.toHaveProperty("views");
        expect(JSON.stringify(read)).not.toMatch(/Sam|Too dark|Mine|mine\.png|opinions|shares/);
      }
    }
    const how = r.core.writeHow(AGENT, { id: ask.id, project: "game", lane: "art", how: "One." });
    expect(JSON.stringify(how)).not.toMatch(/Sam|Too dark|Mine/);
    // The person still sees it all.
    const own = r.core.hall(PERSON, {}).entries[0]!.ask.verdict!;
    expect(own.answer).toMatchObject({ text: "Mine", files: [{ name: "mine.png" }] });
    expect(own.views).toEqual([expect.objectContaining({ label: "Sam", text: "Too dark" })]);
  });

  test("an agent reads every pick of an ask that takes several, and still no words", () => {
    const r = rig();
    const { ask } = r.ask({
      project: "game",
      lane: "art",
      files: [],
      choices: [{ label: "Islands" }, { label: "Ring" }, { label: "Rivers" }],
      multi: true,
    });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "picks", picks: [0, 2], text: "Mine" } });
    r.core.putInHall(PERSON, { id: ask.id, why: "Clear." });
    const [one] = r.core.hall(OTHER_AGENT, { id: ask.id }).entries;
    expect(one!.ask.multi).toBe(true);
    expect(one!.ask.verdict?.answer).toEqual({ kind: "picks", picks: [0, 2] });
  });

  test("the person puts an answered ask in with a why, changes it, and takes it out", () => {
    const r = rig();
    const ask = answered(r);
    const entry = r.core.putInHall(PERSON, { id: ask.id, why: "Seven real directions." });
    expect(entry).toMatchObject({ why: "Seven real directions.", since: r.now() });
    expect(entry.ask).toMatchObject({ id: ask.id, question: "Which world?" });
    expect(entry.how).toBeUndefined();
    r.advance(60);
    const changed = r.core.putInHall(PERSON, { id: ask.id, why: "Chosen in a minute." });
    expect(changed.why).toBe("Chosen in a minute.");
    // Changing the why keeps when it went in.
    expect(changed.since).toBe(entry.since);
    expect(r.core.putInHall(PERSON, { id: ask.id, why: "" }).why).toBeUndefined();
    expect(r.core.hall(PERSON, {}).entries.map((e) => e.ask.id)).toEqual([ask.id]);
    expect(r.core.getAsk(PERSON, { id: ask.id }).hall).toMatchObject({ since: entry.since });
    expect(r.core.takeOutOfHall(PERSON, { id: ask.id })).toEqual({ out: true });
    expect(r.core.takeOutOfHall(PERSON, { id: ask.id })).toEqual({ out: false });
    expect(r.core.hall(PERSON, {}).entries).toEqual([]);
    expect(r.core.getAsk(PERSON, { id: ask.id }).hall).toBeUndefined();
    const types = r.core.getAsk(PERSON, { id: ask.id }).history.map((h) => h.type);
    expect(types.filter((t) => t === "hall.changed")).toHaveLength(4);
  });

  test("a change that changes nothing adds nothing to the ask's history", () => {
    const r = rig();
    const ask = answered(r);
    const changes = () =>
      r.core
        .getAsk(PERSON, { id: ask.id })
        .history.filter((h) => h.type === "hall.changed")
        .map((h) => (h.data as { change: string }).change);
    r.core.putInHall(PERSON, { id: ask.id, why: "Clear." });
    r.core.putInHall(PERSON, { id: ask.id, why: "Clear." });
    r.core.putInHall(PERSON, { id: ask.id });
    r.core.writeHow(PERSON, { id: ask.id, how: "" });
    r.core.writeHow(AGENT, { id: ask.id, project: "game", lane: "art", how: "One." });
    r.core.writeHow(AGENT, { id: ask.id, project: "game", lane: "art", how: "One." });
    r.core.writeHow(PERSON, { id: ask.id, how: "" });
    r.core.writeHow(PERSON, { id: ask.id, how: "" });
    expect(changes()).toEqual(["in", "how", "how cleared"]);
  });

  test("an empty why is allowed, and an ask put in again keeps the how its maker wrote", () => {
    const r = rig();
    const ask = answered(r);
    expect(r.core.putInHall(PERSON, { id: ask.id }).why).toBeUndefined();
    r.core.writeHow(AGENT, { id: ask.id, project: "game", lane: "art", how: "One decision." });
    r.core.takeOutOfHall(PERSON, { id: ask.id });
    r.advance(60);
    const back = r.core.putInHall(PERSON, { id: ask.id, why: "Back" });
    expect(back).toMatchObject({ how: "One decision.", why: "Back", since: r.now() });
  });

  test("only an answered ask goes in", () => {
    const r = rig();
    const open = r.ask({ project: "game", lane: "art" }).ask;
    expect(refusal(() => r.core.putInHall(PERSON, { id: open.id })).code).toBe("conflict");
    const fyi = r.ask({ project: "game", lane: "art", kind: "fyi", question: "Merged" }).ask;
    const error = refusal(() => r.core.putInHall(PERSON, { id: fyi.id }));
    expect(error.message).toContain("fyi");
    expect(refusal(() => r.core.putInHall(PERSON, { id: 999 })).code).toBe("not_found");
  });

  test("only a caller that may answer puts an ask in or takes it out", () => {
    const r = rig();
    const ask = answered(r);
    for (const actor of [AGENT, WATCHER, { scopes: ["review"] } as Actor]) {
      expect(refusal(() => r.core.putInHall(actor, { id: ask.id })).code).toBe("forbidden");
      expect(refusal(() => r.core.takeOutOfHall(actor, { id: ask.id })).code).toBe("forbidden");
    }
  });

  test("every signed-in caller reads the whole hall, whatever project its token keeps to", () => {
    const r = rig();
    const ask = answered(r);
    r.core.putInHall(PERSON, { id: ask.id, why: "Good" });
    for (const actor of [AGENT, OTHER_AGENT, WATCHER]) {
      expect(r.core.hall(actor, {}).entries.map((e) => e.ask.id)).toEqual([ask.id]);
      expect(r.core.hall(actor, { id: ask.id }).entries).toHaveLength(1);
    }
    expect(r.core.hall(OTHER_AGENT, { project: "game", lane: "art" }).entries).toHaveLength(1);
    expect(r.core.hall(OTHER_AGENT, { project: "game", lane: "sound" }).entries).toHaveLength(0);
    // What only the person sees of an ask stays out.
    expect(r.core.hall(OTHER_AGENT, {}).entries[0]!.ask).not.toHaveProperty("shares");
  });

  test("the newest put in comes first", () => {
    const r = rig();
    const a = answered(r);
    r.advance(1);
    const b = answered(r, "game", "sound");
    r.core.putInHall(PERSON, { id: b.id });
    r.advance(1);
    r.core.putInHall(PERSON, { id: a.id });
    expect(r.core.hall(PERSON, {}).entries.map((e) => e.ask.id)).toEqual([a.id, b.id]);
  });

  test("only the lane that made the ask writes or replaces how; it or the person clears it", () => {
    const r = rig();
    const ask = answered(r);
    const lane = { project: "game", lane: "art" };
    expect(
      refusal(() => r.core.writeHow(AGENT, { id: ask.id, ...lane, how: "Early" })).message,
    ).toContain("not in the hall");
    r.core.putInHall(PERSON, { id: ask.id });
    const written = r.core.writeHow(AGENT, { id: ask.id, ...lane, how: "One decision." });
    expect(written).toMatchObject({ how: "One decision.", howAt: r.now() });
    expect(r.core.writeHow(PERSON, { id: ask.id, ...lane, how: "Replaced." }).how).toBe(
      "Replaced.",
    );
    // Another lane, even with the person's token, and a token kept to another project.
    const other = refusal(() =>
      r.core.writeHow(PERSON, { id: ask.id, project: "game", lane: "sound", how: "Mine" }),
    );
    expect(other.code).toBe("forbidden");
    expect(other.message).toContain("game/art");
    const kept = refusal(() => r.core.writeHow(OTHER_AGENT, { id: ask.id, ...lane, how: "Mine" }));
    expect(kept.code).toBe("forbidden");
    expect(kept.message).toContain("this token may not use that lane");
    // Naming no lane writes nothing, and only the person clears that way.
    const unnamed = refusal(() => r.core.writeHow(PERSON, { id: ask.id, how: "Mine" }));
    expect(unnamed.code).toBe("invalid");
    // The hint says the person may write it too, naming the maker's lane.
    expect(unnamed.hint).toContain(
      "--project game --lane art. The person may write, replace or clear it too",
    );
    expect(refusal(() => r.core.writeHow(AGENT, { id: ask.id, how: "" })).code).toBe("invalid");
    expect(r.core.writeHow(PERSON, { id: ask.id, how: "" }).how).toBeUndefined();
    r.core.writeHow(AGENT, { id: ask.id, ...lane, how: "Again." });
    const cleared = r.core.writeHow(AGENT, { id: ask.id, ...lane, how: "  " });
    expect(cleared.how).toBeUndefined();
    expect(cleared.howAt).toBeUndefined();
  });

  test("why and how have limits", () => {
    const r = rig();
    const ask = answered(r);
    expect(refusal(() => r.core.putInHall(PERSON, { id: ask.id, why: "x".repeat(281) })).code).toBe(
      "invalid",
    );
    r.core.putInHall(PERSON, { id: ask.id });
    const lane = { project: "game", lane: "art" };
    expect(
      refusal(() => r.core.writeHow(AGENT, { id: ask.id, ...lane, how: "x".repeat(1201) })).code,
    ).toBe("invalid");
  });

  test("the files of an ask in the hall may be read by any signed-in caller", () => {
    const r = rig();
    const ask = answered(r);
    expect(r.core.inHall(ask.id)).toBe(false);
    r.core.putInHall(PERSON, { id: ask.id });
    expect(r.core.inHall(ask.id)).toBe(true);
    r.core.takeOutOfHall(PERSON, { id: ask.id });
    expect(r.core.inHall(ask.id)).toBe(false);
  });
});
