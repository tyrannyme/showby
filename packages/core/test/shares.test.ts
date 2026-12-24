// Sharing one ask with a friend: the link's rules, the guest's reach, and what an opinion does
// and does not do.
import { describe, expect, test } from "bun:test";
import { type Actor, readShareSecret, SHARE } from "@showby/protocol";
import { MAX_PER_MAKER } from "../src/devices.ts";
import { PERSON } from "../src/index.ts";
import { clip, refusal, rig, type Rig } from "./helpers.ts";

const secretOf = (url: string) => url.slice(url.indexOf("#") + 1);

/** An ask with two choices, shared with Sam; the friend's guest actor. */
function shared(r: Rig, by: Actor = PERSON) {
  const ask = r.ask({ thing: "logo", choices: [{ label: "Keep" }, { label: "Redo" }] }).ask;
  const made = r.core.shareAsk(by, { id: ask.id, label: "Sam" });
  const opened = r.core.openShare(secretOf(made.url));
  if ("error" in opened) throw opened.error;
  return { ask, made, guest: opened.actor, cookie: opened.secret };
}

/** The link has ended: the guest is refused, and its cookie says why. */
function ends(r: Rig, guest: Actor, cookie: string, words: string) {
  expect(refusal(() => r.core.sharedAsk(guest, undefined))).toMatchObject({
    code: "unauthorized",
  });
  const access = r.core.guest(cookie);
  expect("error" in access && access.error.message).toContain(words);
}

describe("sharing an ask", () => {
  test("sharing and a friend's view leave the ask where it was", () => {
    const r = rig();
    const { ask, made, guest } = shared(r);
    expect(made.url).toMatch(/^\/shared#[2-9a-hjkmnp-z]{4}(-[2-9a-hjkmnp-z]{4}){4}$/);
    expect(made.share.label).toBe("Sam");
    const after = r.core.getAsk(PERSON, { id: ask.id }).ask;
    expect(after.place).toBe("window");
    expect(after.snoozedUntil).toBeUndefined();
    expect(after.queuedAt).toBe(ask.queuedAt);
    expect(after.shares?.map((s) => s.label)).toEqual(["Sam"]);

    r.advance(600);
    r.core.giveOpinion(guest, { choice: 1, text: "The old one read better" });
    const viewed = r.core.getAsk(PERSON, { id: ask.id });
    expect(viewed.ask.place).toBe("window");
    expect(viewed.ask.queuedAt).toBe(ask.queuedAt);
    expect(viewed.ask.opinions).toEqual([
      {
        share: made.share.id,
        label: "Sam",
        choice: 1,
        text: "The old one read better",
        at: r.now(),
      },
    ]);
    expect(viewed.history.map((h) => h.type)).toEqual(["ask.created", "ask.shared", "ask.opinion"]);
  });

  test("a not now stands through sharing and views, and the person brings the ask back as any other", () => {
    const r = rig();
    const { ask, guest } = shared(r);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "not_now" } });
    const until = r.core.getAsk(PERSON, { id: ask.id }).ask.snoozedUntil;
    r.core.shareAsk(PERSON, { id: ask.id, label: "Aris" });
    r.core.giveOpinion(guest, { text: "Keep" });
    r.core.takeBackOpinion(guest, undefined);
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.snoozedUntil).toBe(until);
    r.core.unsnooze(PERSON, { id: ask.id });
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.place).toBe("window");
  });

  test("an ask an older version put away on sharing is an ordinary snoozed ask", () => {
    const r = rig();
    const { ask, guest } = shared(r);
    const until = new Date(Date.parse(r.now()) + 24 * 3600_000).toISOString();
    r.sql.run("UPDATE asks SET snoozed_until = ? WHERE id = ?", until, ask.id);
    r.core.giveOpinion(guest, { text: "Keep" });
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.place).toBe("snoozed");
    r.core.unsnooze(PERSON, { id: ask.id });
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.place).toBe("window");
  });

  test("an opinion writes no letter and answers nothing; changing it keeps the newest and records each", () => {
    const r = rig();
    const { ask, guest } = shared(r);
    r.core.giveOpinion(guest, { choice: 0 });
    r.advance(60);
    const view = r.core.giveOpinion(guest, { choice: "none", text: "Neither" });
    expect(view.opinion).toMatchObject({ choice: "none", text: "Neither" });
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toHaveLength(0);
    const now = r.core.getAsk(PERSON, { id: ask.id });
    expect(now.ask.state).toBe("open");
    expect(now.verdicts).toHaveLength(0);
    expect(now.ask.opinions).toHaveLength(1);
    expect(now.history.filter((h) => h.type === "ask.opinion")).toHaveLength(2);
  });

  test("an opinion is a choice of the ask, none of these, or a line of at most 280 characters", () => {
    const r = rig();
    const { guest } = shared(r);
    expect(refusal(() => r.core.giveOpinion(guest, { choice: 2 })).code).toBe("invalid");
    expect(refusal(() => r.core.giveOpinion(guest, {})).code).toBe("invalid");
    expect(
      refusal(() => r.core.giveOpinion(guest, { text: "x".repeat(SHARE.lineMax + 1) })).code,
    ).toBe("invalid");
    expect(r.core.giveOpinion(guest, { text: "x".repeat(SHARE.lineMax) }).opinion).toBeDefined();
  });

  test("any ask that reached the person can be shared, answered or not, by a caller holding answer", () => {
    const r = rig();
    const fyi = r.ask({ kind: "fyi", question: "Built it" }).ask;
    r.core.withdraw(PERSON, { id: fyi.id });
    expect(r.core.shareAsk(PERSON, { id: fyi.id, label: "Sam" }).share.label).toBe("Sam");
    const ask = r.ask({ thing: "a" }).ask;
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
    const first = r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" });
    // Ended and given again, as "New link" does.
    r.core.revokeShare(PERSON, { id: first.share.id });
    const again = r.core.openShare(
      secretOf(r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" }).url),
    );
    expect("actor" in again && r.core.sharedAsk(again.actor, undefined).since).toBe("answered");
    const other = r.ask({ thing: "b" }).ask;
    const reader: Actor = { scopes: ["watch", "review"] };
    expect(refusal(() => r.core.shareAsk(reader, { id: other.id, label: "Sam" })).code).toBe(
      "forbidden",
    );
    expect(refusal(() => r.core.shareAsk(PERSON, { id: 999, label: "Sam" })).code).toBe(
      "not_found",
    );
  });

  test("links per ask are capped and a name has one live link; past either it is refused, never pushed out", () => {
    const r = rig();
    const ask = r.ask({ thing: "a" }).ask;
    r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" });
    const twice = refusal(() => r.core.shareAsk(PERSON, { id: ask.id, label: "sam" }));
    expect(twice.code).toBe("conflict");
    expect(twice.hint).toContain("Revoke");
    for (let i = 1; i < SHARE.maxLinks; i++)
      r.core.shareAsk(PERSON, { id: ask.id, label: `F${i}` });
    const full = refusal(() => r.core.shareAsk(PERSON, { id: ask.id, label: "Kim" }));
    expect(full.code).toBe("conflict");
    expect(full.hint).toContain("Revoke");
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.shares).toHaveLength(SHARE.maxLinks);
  });

  test("a guest reads only its ask, and may call nothing but the guest operations", () => {
    const r = rig();
    const { ask, guest } = shared(r);
    r.ask({ thing: "other", question: "Something else?" });
    const view = r.core.sharedAsk(guest, undefined);
    expect(view).toMatchObject({ askId: ask.id, label: "Sam", question: ask.question });
    expect(view.choices.map((c) => c.label)).toEqual(["Keep", "Redo"]);
    expect(view.files).toHaveLength(1);
    expect(view).not.toHaveProperty("project");
    for (const call of [
      () => r.core.me(guest, undefined),
      () => r.core.queue(guest, undefined),
      () => r.core.getAsk(guest, { id: ask.id }),
      () => r.core.listAsks(guest, undefined),
      () => r.core.events(guest, undefined),
      () => r.core.answer(guest, { id: ask.id, verdict: { kind: "none" } }),
      () => r.core.shareAsk(guest, { id: ask.id, label: "Kim" }),
      () => r.core.startPairing(guest, undefined),
      () => r.core.revokeSession(guest, { id: 1 }),
    ]) {
      expect(refusal(call).code).toBe("unauthorized");
    }
    // And nobody else may call the guest operations.
    expect(refusal(() => r.core.sharedAsk(PERSON, undefined)).code).toBe("forbidden");
    expect(refusal(() => r.core.giveOpinion(PERSON, { choice: 0 })).code).toBe("forbidden");
  });

  test("nothing that happens to the ask ends its link: the friend still opens it, reads it and gives a view", () => {
    const closings = [
      [
        "answered",
        (r: Rig, id: number) => r.core.answer(PERSON, { id, verdict: { kind: "none" } }),
      ],
      ["withdrawn", (r: Rig, id: number) => r.core.withdraw(PERSON, { id })],
      ["replaced", (r: Rig, id: number) => r.ask({ question: "Again?", after: id })],
    ] as const;
    for (const [since, close] of closings) {
      const r = rig();
      const { ask, made, guest } = shared(r);
      r.core.giveOpinion(guest, { choice: 0 });
      r.advance(60);
      close(r, ask.id);
      // Closed with its view in hand, there is nothing to tell the person.
      expect(r.core.standingViews()).toEqual([]);
      // The same address, on a device that never opened it before.
      const opened = r.core.openShare(secretOf(made.url));
      if ("error" in opened) throw opened.error;
      expect(r.core.sharedAsk(opened.actor, undefined)).toMatchObject({ askId: ask.id, since });
      r.advance(60);
      r.core.giveOpinion(opened.actor, { choice: 1, text: "Late" });
      const after = r.core.getAsk(PERSON, { id: ask.id }).ask;
      expect(after.opinions?.map((o) => o.text)).toEqual(["Late"]);
      expect(after.verdict?.answer).toEqual(since === "answered" ? { kind: "none" } : undefined);
      // A view given since is news, and the person can still end the link.
      expect(r.core.standingViews().map((v) => v.text)).toEqual(["Late"]);
      expect(after.shares).toHaveLength(1);
      r.core.revokeShare(PERSON, { id: made.share.id });
      expect("error" in r.core.openShare(secretOf(made.url))).toBe(true);
    }
  });

  test("a link ends with its revoke, its expiry, and the throw-out of its maker", () => {
    {
      const r = rig();
      const { ask, made, guest, cookie } = shared(r);
      expect(r.core.revokeShare(PERSON, { id: made.share.id }).revoked).toBe(true);
      ends(r, guest, cookie, "turned it off");
      expect(r.core.getAsk(PERSON, { id: ask.id }).ask.shares).toBeUndefined();
      expect("error" in r.core.openShare(secretOf(made.url))).toBe(true);
    }
    {
      const r = rig();
      const { guest, cookie } = shared(r);
      // A week is long; the ask, put away for a day, comes back meanwhile.
      r.advance(SHARE.days * 24 * 3600);
      ends(r, guest, cookie, "ran out");
    }
    {
      const r = rig();
      const phone = r.core.createSession({
        scopes: ["answer"],
        via: "token",
        label: "Phone",
        parent: "person",
      }).actor;
      const { ask, guest, cookie } = shared(r, phone);
      expect(r.core.getAsk(PERSON, { id: ask.id }).ask.shares).toHaveLength(1);
      r.core.revokeSession(PERSON, { id: phone.sessionId! });
      ends(r, guest, cookie, "has ended");
      expect(r.core.getAsk(PERSON, { id: ask.id }).ask.shares).toBeUndefined();
    }
    {
      // A new person token ends the links the old one made.
      const r = rig();
      r.core.adoptPersonToken("old");
      const { guest, cookie } = shared(r);
      r.core.adoptPersonToken("new");
      ends(r, guest, cookie, "turned it off");
    }
  });

  test("a device that leaves keeps its links working, as it keeps what else it made", () => {
    const r = rig();
    const phone = r.core.createSession({
      scopes: ["answer"],
      via: "token",
      label: "Phone",
      parent: "person",
    }).actor;
    const { guest } = shared(r, phone);
    r.core.revokeSession(phone, { id: phone.sessionId! });
    expect(r.core.sharedAsk(guest, undefined).label).toBe("Sam");
  });

  test("a device let go to make room for newer sign-ins keeps its links working", () => {
    const r = rig();
    const signIn = (label: string) =>
      r.core.createSession({ scopes: ["answer"], via: "token", label, parent: "person" }).actor;
    const { guest } = shared(r, signIn("Phone"));
    for (let i = 0; i < MAX_PER_MAKER; i++) {
      r.advance(60);
      signIn(`Newer ${i}`);
    }
    expect(r.core.sharedAsk(guest, undefined).label).toBe("Sam");
  });

  test("a link opens on several devices; a wrong secret or cookie gets one plain answer", () => {
    const r = rig();
    const { made } = shared(r);
    const again = r.core.openShare(secretOf(made.url));
    expect("actor" in again).toBe(true);
    const wrong = r.core.openShare("not-the-secret");
    expect("error" in wrong && wrong.error.code).toBe("unauthorized");
    expect("error" in r.core.guest("sbg_nothing")).toBe(true);
    expect("error" in r.core.guest(secretOf(made.url))).toBe(true);
  });

  test("without answer, no operation shows a friend's name, link or view; one sent with the answer stays", () => {
    const r = rig();
    const agent: Actor = { scopes: ["ask", "watch"] };
    const ask = r.ask({ thing: "a", choices: [{ label: "A" }] }, agent).ask;
    const made = r.core.shareAsk(PERSON, { id: ask.id, label: "Sam" });
    const opened = r.core.openShare(secretOf(made.url));
    if ("error" in opened) throw opened.error;
    r.core.giveOpinion(opened.actor, { choice: 0, text: "Fine" });
    const replaced = r.ask({ thing: "a", choices: [{ label: "A" }] }, agent);
    expect(r.core.getAsk(PERSON, { id: replaced.ask.id }).ask.sharedBefore).toEqual(["Sam"]);
    const reads = () => [
      replaced,
      r.core.getAsk(agent, { id: ask.id }),
      r.core.getAsk(agent, { id: replaced.ask.id }),
      r.core.listAsks(agent, undefined),
      r.core.events(agent, undefined),
      r.core.lastAnswers(agent, undefined),
    ];
    for (const read of reads()) {
      expect(JSON.stringify(read)).not.toMatch(/Sam|Fine|opinions|shares|sharedBefore/);
    }
    const again = r.core.shareAsk(PERSON, { id: replaced.ask.id, label: "Sam" });
    const guest = r.core.openShare(secretOf(again.url));
    if ("error" in guest) throw guest.error;
    r.core.giveOpinion(guest.actor, { text: "Fine" });
    expect(JSON.stringify(r.core.withdraw(agent, { id: replaced.ask.id }))).not.toMatch(/Sam|Fine/);
    // A view the person sent with the answer is the agent's to read.
    const third = r.ask({ thing: "b", choices: [{ label: "A" }] }, agent).ask;
    const link = r.core.shareAsk(PERSON, { id: third.id, label: "Sam" });
    const friend = r.core.openShare(secretOf(link.url));
    if ("error" in friend) throw friend.error;
    r.core.giveOpinion(friend.actor, { text: "Fine" });
    r.core.answer(PERSON, {
      id: third.id,
      verdict: { kind: "choice", choice: 0 },
      withViews: true,
    });
    const answered = r.core.getAsk(agent, { id: third.id }).ask;
    expect(answered.verdict?.views).toEqual([
      expect.objectContaining({ label: "Sam", text: "Fine" }),
    ]);
    expect(answered).not.toHaveProperty("opinions");
  });

  test("without answer, a plugin's answer reaches the agent whole, whatever its keys are called", () => {
    const r = rig();
    const agent: Actor = { scopes: ["ask", "watch"] };
    const stars = { id: "stars", name: "Stars", answers: true };
    r.core.putPlugin(PERSON, {
      manifest: { id: "review", name: "Review", version: "1.0.0", controls: [stars] },
      files: [],
    });
    r.core.setPluginEnabled(PERSON, { id: "review", enabled: true });
    const ask = r.ask({}, agent).ask;
    const value = { shares: 3, opinions: ["tight"], sharedBefore: ["x"], kept: true };
    r.core.answer(PERSON, {
      id: ask.id,
      verdict: { kind: "custom", control: "review/stars", value },
    });
    const answers = (read: unknown) =>
      JSON.stringify(read).match(/"value":\{[^}]*\}/g) ?? ["no answer"];
    const reads = [
      r.core.getAsk(agent, { id: ask.id }),
      r.core.listAsks(agent, undefined),
      r.core.events(agent, undefined),
      r.core.inbox(agent, { lane: "lane-a" }),
    ];
    for (const read of reads) {
      for (const each of answers(read)) expect(each).toBe(`"value":${JSON.stringify(value)}`);
    }
  });

  test("shared again under the same name, the ask shows and sends one view per friend: the newest", () => {
    const r = rig();
    const { ask, made, guest } = shared(r);
    r.core.giveOpinion(guest, { text: "First" });
    r.core.revokeShare(PERSON, { id: made.share.id });
    const fresh = r.core.openShare(
      secretOf(r.core.shareAsk(PERSON, { id: ask.id, label: "sam" }).url),
    );
    if ("error" in fresh) throw fresh.error;
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.opinions?.map((o) => o.text)).toEqual([
      "First",
    ]);
    r.advance(60);
    r.core.giveOpinion(fresh.actor, { text: "Second" });
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.opinions?.map((o) => o.text)).toEqual([
      "Second",
    ]);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "choice", choice: 0 }, withViews: true });
    expect(r.core.getAsk(PERSON, { id: ask.id }).ask.verdict?.views?.map((v) => v.text)).toEqual([
      "Second",
    ]);
  });

  test("a friend takes back their view: it is gone, and the ask stays where it was", () => {
    const r = rig();
    const { ask, made, guest } = shared(r);
    r.advance(60);
    r.core.giveOpinion(guest, { choice: 1 });
    const back = r.core.takeBackOpinion(guest, undefined);
    expect(back.opinion).toBeUndefined();
    const after = r.core.getAsk(PERSON, { id: ask.id });
    expect(after.ask.opinions).toBeUndefined();
    expect(after.ask.place).toBe("window");
    expect(after.history.at(-1)).toMatchObject({ type: "ask.opinion_removed" });
    // A page naming another link is refused, whatever its cookie holds.
    expect(refusal(() => r.core.takeBackOpinion(guest, { share: made.share.id + 1 })).code).toBe(
      "unauthorized",
    );
  });

  test("an ask replaced while shared names the friends to the person until shared again", () => {
    const r = rig();
    const { ask } = shared(r);
    const next = r.ask({ thing: "logo", choices: [{ label: "Keep" }, { label: "Redo" }] }).ask;
    expect(next.replaces).toBe(ask.id);
    expect(next.sharedBefore).toEqual(["Sam"]);
    r.core.shareAsk(PERSON, { id: next.id, label: "Sam" });
    expect(r.core.getAsk(PERSON, { id: next.id }).ask.sharedBefore).toBeUndefined();
  });
});

describe("sharing an fyi", () => {
  /** An fyi with a picture and a clip, shared with Sam; the friend's guest actor. */
  function sharedFyi(r: Rig) {
    const fyi = r.ask({
      kind: "fyi",
      question: "Built the title screen",
      files: [r.file("still.png", { blobMime: "image/png" }), clip(r, 4)],
    }).ask;
    const made = r.core.shareAsk(PERSON, { id: fyi.id, label: "Sam" });
    const opened = r.core.openShare(secretOf(made.url));
    if ("error" in opened) throw opened.error;
    return { fyi, made, guest: opened.actor, cookie: opened.secret };
  }

  test("the friend reads its line and files, and the fyi stays unseen where it was", () => {
    const r = rig();
    const { fyi, made, guest } = sharedFyi(r);
    expect(made.share.expiresAt).toBe(
      new Date(Date.parse(r.now()) + SHARE.days * 24 * 3600_000).toISOString(),
    );
    const view = r.core.sharedAsk(guest, undefined);
    expect(view).toMatchObject({ askId: fyi.id, question: "Built the title screen", fyi: true });
    expect(view.choices).toEqual([]);
    expect(view.files.map((file) => file.kind)).toEqual(["picture", "clip"]);
    const after = r.core.getAsk(PERSON, { id: fyi.id }).ask;
    expect(after.state).toBe("unseen");
    expect(after.queuedAt).toBe(fyi.queuedAt);
    expect(after.shares?.map((s) => s.label)).toEqual(["Sam"]);
  });

  test("there is nothing to answer: a view is refused in plain words", () => {
    const r = rig();
    const { fyi, guest } = sharedFyi(r);
    const given = refusal(() => r.core.giveOpinion(guest, { text: "Nice" }));
    expect(given.code).toBe("invalid");
    expect(given.message).toContain("nothing to answer");
    expect(refusal(() => r.core.takeBackOpinion(guest, undefined)).code).toBe("invalid");
    expect(r.core.getAsk(PERSON, { id: fyi.id }).ask.opinions).toBeUndefined();
  });

  test("its link outlives being seen, withdrawn and replaced, and ends when ended or out of days", () => {
    {
      const r = rig();
      const { fyi, guest } = sharedFyi(r);
      r.core.seeFyis(PERSON, undefined);
      expect(r.core.getAsk(PERSON, { id: fyi.id }).ask.state).toBe("seen");
      expect(r.core.sharedAsk(guest, undefined).askId).toBe(fyi.id);
      expect(r.core.getAsk(PERSON, { id: fyi.id }).ask.shares).toHaveLength(1);
    }
    {
      const r = rig();
      const { fyi, guest } = sharedFyi(r);
      r.core.withdraw(PERSON, { id: fyi.id });
      expect(r.core.sharedAsk(guest, undefined).since).toBe("withdrawn");
    }
    {
      const r = rig();
      const { fyi, guest } = sharedFyi(r);
      r.ask({ kind: "fyi", question: "Built it again", files: [], after: fyi.id });
      expect(r.core.sharedAsk(guest, undefined).since).toBe("replaced");
    }
    {
      const r = rig();
      const { made, guest, cookie } = sharedFyi(r);
      r.core.revokeShare(PERSON, { id: made.share.id });
      ends(r, guest, cookie, "turned it off");
    }
    {
      const r = rig();
      const { guest, cookie } = sharedFyi(r);
      r.advance(SHARE.days * 24 * 3600);
      ends(r, guest, cookie, "ran out");
    }
  });
});

describe("sending friends' views with an answer", () => {
  /** Shared with Sam, who picked Redo and wrote a line, and with Aris, who gave no view. */
  function viewed(r: Rig) {
    const { ask, guest } = shared(r);
    r.core.giveOpinion(guest, { choice: 1, text: "The old one read better" });
    const aris = r.core.shareAsk(PERSON, { id: ask.id, label: "Aris" });
    const opened = r.core.openShare(secretOf(aris.url));
    if ("error" in opened) throw opened.error;
    return { ask, sam: guest, aris: opened.actor };
  }

  test("ticked, the letter carries the views standing at the answer, beside an answer left as it is", () => {
    const r = rig();
    const { ask, sam } = viewed(r);
    r.advance(60);
    r.core.giveOpinion(sam, { choice: 0, text: "On second look, keep it" });
    const opinionAt = r.now();
    r.advance(60);
    r.core.answer(PERSON, {
      id: ask.id,
      verdict: { kind: "choice", choice: 1, text: "Redo it" },
      withViews: true,
    });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.choiceLabel).toBe("Redo");
    expect(letter!.verdict!.answer).toEqual({ kind: "choice", choice: 1, text: "Redo it" });
    expect(letter!.verdict!.views).toEqual([
      {
        label: "Sam",
        choice: 0,
        choiceLabel: "Keep",
        text: "On second look, keep it",
        at: opinionAt,
      },
    ]);
    // The record keeps what was sent.
    expect(r.core.getAsk(PERSON, { id: ask.id }).verdicts[0]!.views).toHaveLength(1);
  });

  test("unticked, or with no views, the answer goes as it always did", () => {
    const r = rig();
    const { ask } = viewed(r);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" } });
    const plain = r.ask({ thing: "plain", choices: [{ label: "A" }] }).ask;
    r.core.answer(PERSON, {
      id: plain.id,
      verdict: { kind: "choice", choice: 0 },
      withViews: true,
    });
    const letters = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letters).toHaveLength(2);
    for (const letter of letters) expect(letter.verdict).not.toHaveProperty("views");
  });

  test("every answer that writes a letter can carry them; not now sends nothing", () => {
    const r = rig();
    const { ask } = viewed(r);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "not_now" }, withViews: true });
    expect(r.core.inbox(PERSON, { lane: "lane-a" }).letters).toHaveLength(0);
    expect(r.core.getAsk(PERSON, { id: ask.id }).verdicts).toHaveLength(0);
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "text", text: "Hm" }, withViews: true });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.verdict!.answer).toEqual({ kind: "text", text: "Hm" });
    expect(letter!.verdict!.views).toEqual([
      {
        label: "Sam",
        choice: 1,
        choiceLabel: "Redo",
        text: "The old one read better",
        at: expect.any(String),
      },
    ]);
  });

  test("a view of none of these, or a line alone, is sent as given", () => {
    const r = rig();
    const { ask, sam, aris } = viewed(r);
    r.core.giveOpinion(sam, { choice: "none" });
    r.core.giveOpinion(aris, { text: "Ask me tomorrow" });
    r.core.answer(PERSON, { id: ask.id, verdict: { kind: "none" }, withViews: true });
    const [letter] = r.core.inbox(PERSON, { lane: "lane-a" }).letters;
    expect(letter!.verdict!.views).toEqual([
      { label: "Sam", choice: "none", at: r.now() },
      { label: "Aris", text: "Ask me tomorrow", at: r.now() },
    ]);
  });
});

describe("a link's secret", () => {
  test("opens however a chat app mangled it, and an older link's secret still opens as it was", () => {
    const r = rig();
    const { made } = shared(r);
    const secret = secretOf(made.url);
    for (const pasted of [secret.toUpperCase(), ` ${secret}.`, secret.replaceAll("-", "")]) {
      expect("actor" in r.core.openShare(pasted)).toBe(true);
    }
    // An older link: 32 base64url characters, case and all, never read as the new shape.
    const old = "Zk3_x-9QpLmN2vB8tR4wY6uE1oI7aS5d";
    expect(readShareSecret(old)).toBe(old);
    expect(readShareSecret("not a secret")).toBe("not a secret");
  });
});
