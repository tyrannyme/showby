import { describe, expect, test } from "bun:test";
import { OPERATIONS, SERVER_OPERATIONS, TOKEN_PREFIX, type Actor } from "@showby/protocol";
import { type CoreOperationName, PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

describe("who may do what", () => {
  test("every operation that needs a scope refuses an actor without it, and an ask token can only ask", () => {
    {
      const r = rig();
      const nobody: Actor = { scopes: [] };
      for (const [name, op] of Object.entries(OPERATIONS)) {
        if (SERVER_OPERATIONS.includes(name as never)) continue; // the server answers these
        const call = r.core[name as CoreOperationName] as (a: Actor, i: unknown) => unknown;
        if (op.scope === null) {
          // It may refuse the input, but never for want of a scope.
          try {
            expect(call(nobody, undefined)).toBeDefined();
          } catch (error) {
            expect((error as { code?: string }).code).not.toBe("forbidden");
          }
          continue;
        }
        expect(refusal(() => call(nobody, undefined)).code).toBe("forbidden");
      }
    }
    {
      const r = rig();
      const agent: Actor = { scopes: ["ask"] };
      const ask = r.ask({}, agent).ask;
      expect(
        refusal(() => r.core.answer(agent, { id: ask.id, verdict: { kind: "none" } })).code,
      ).toBe("forbidden");
      expect(refusal(() => r.core.queue(agent, undefined)).code).toBe("forbidden");
      expect(refusal(() => r.core.release(agent, { id: ask.id })).code).toBe("forbidden");
      expect(refusal(() => r.core.getAsk(agent, { id: ask.id })).code).toBe("forbidden");
      expect(refusal(() => r.core.createToken(agent, { name: "x", scopes: ["admin"] })).code).toBe(
        "forbidden",
      );
    }
  });

  test("a token with a lane pattern may only ask, withdraw, read and ack within it, and learns nothing outside", () => {
    {
      const r = rig();
      const agent: Actor = { scopes: ["ask"], lane: "game/*" };
      const mine = r.ask({ lane: "game/walk" }, agent).ask;
      expect(refusal(() => r.ask({ lane: "web/main" }, agent)).code).toBe("forbidden");

      const theirs = r.ask({ lane: "web/main" }).ask;
      expect(refusal(() => r.core.withdraw(agent, { id: theirs.id })).code).toBe("not_found");
      expect(refusal(() => r.core.inbox(agent, { lane: "web/main" })).code).toBe("forbidden");

      r.core.answer(PERSON, { id: theirs.id, verdict: { kind: "none" } });
      r.core.answer(PERSON, { id: mine.id, verdict: { kind: "none" } });
      const theirLetter = r.core.inbox(PERSON, { lane: "web/main" }).letters[0]!;
      const myLetter = r.core.inbox(agent, { lane: "game/walk" }).letters[0]!;
      expect(r.core.ack(agent, { ids: [theirLetter.id] }).acked).toBe(0);
      expect(r.core.inbox(PERSON, { lane: "web/main" }).letters).toHaveLength(1);
      expect(r.core.ack(agent, { ids: [myLetter.id] }).acked).toBe(1);

      const again = r.ask({ lane: "game/run" }, agent).ask;
      expect(r.core.withdraw(agent, { id: again.id }).state).toBe("withdrawn");
    }
    {
      const r = rig();
      const agent: Actor = { scopes: ["ask"], project: "game" };
      const theirs = r.ask({ project: "secret", lane: "plan" }).ask;
      const missing = theirs.id + 100;

      // Withdrawing theirs reads exactly like withdrawing an ask that does not exist.
      const hidden = refusal(() => r.core.withdraw(agent, { id: theirs.id }));
      const absent = refusal(() => r.core.withdraw(agent, { id: missing }));
      expect(hidden.code).toBe("not_found");
      expect({ ...hidden, message: hidden.message.replace(String(theirs.id), "N") }).toEqual({
        ...absent,
        message: absent.message.replace(String(missing), "N"),
      });
      expect(JSON.stringify(hidden)).not.toContain("secret");

      // Acking their letter acks nothing and leaves it for them.
      r.core.answer(PERSON, { id: theirs.id, verdict: { kind: "none" } });
      const letter = r.core.inbox(PERSON, { project: "secret", lane: "plan" }).letters[0]!;
      expect(r.core.ack(agent, { ids: [letter.id, missing] })).toEqual({ acked: 0 });
      expect(r.core.inbox(PERSON, { project: "secret", lane: "plan" }).letters).toHaveLength(1);

      // --after naming their ask warns as if there were no such ask.
      const result = r.ask({ project: "game", lane: "walk", thing: "t", after: theirs.id }, agent);
      expect(result.replaced).toEqual([]);
      expect(result.warnings.join(" ")).not.toContain("secret");
      expect(result.warnings).toContain(
        `There is no ask ${theirs.id}, so --after replaced nothing.`,
      );

      // Another lane the token may use is named only by its own id, never its lane.
      const other = r.ask({ project: "game", lane: "run", thing: "u" }, agent).ask;
      const moved = r.ask({ project: "game", lane: "walk", thing: "v", after: other.id }, agent);
      expect(moved.warnings.join(" ")).not.toContain("run");
      expect(moved.warnings.join(" ")).toContain("another lane");
    }
  });

  test("a token's * matches a lane with a line break in it", () => {
    const r = rig();
    const agent: Actor = { scopes: ["ask"], project: "game", lane: "art*" };
    expect(r.ask({ project: "game", lane: "art\nsneaky" }, agent).ask.state).toBe("open");
    expect(refusal(() => r.ask({ project: "game", lane: "x\nart" }, agent)).code).toBe("forbidden");
  });

  test("input is checked against the schema, and me reports the actor", () => {
    {
      const r = rig();
      const error = refusal(() =>
        r.core.answer(PERSON, { id: 1, verdict: { kind: "maybe" } } as never),
      );
      expect(error.code).toBe("invalid");
      expect(error.message).toContain("verdict");
    }
    {
      const r = rig();
      expect(r.core.me({ scopes: ["ask"], lane: "a/*" }, undefined)).toMatchObject({
        scopes: ["ask"],
        lane: "a/*",
      });
    }
  });
});

describe("tokens", () => {
  test("a token secret is shown once, unique, stored hashed, and authenticates to its scopes", () => {
    {
      const r = rig();
      const { token, secret } = r.core.createToken(PERSON, {
        name: "agent",
        scopes: ["ask", "ask"],
        lane: "game/*",
      });
      expect(secret.startsWith(TOKEN_PREFIX)).toBe(true);
      expect(secret).toMatch(/^sby_[A-Za-z0-9_-]{43}$/);
      expect(token).toMatchObject({ name: "agent", scopes: ["ask"], lane: "game/*" });
      expect(token.lastUsedAt).toBeUndefined();

      const stored = r.sql.all<{ secret_hash: string }>("SELECT secret_hash FROM tokens");
      expect(stored[0]!.secret_hash).not.toContain(secret);
      expect(JSON.stringify(stored)).not.toContain(secret.slice(4));

      r.advance(30);
      expect(r.core.authenticate(secret)).toEqual({
        scopes: ["ask"],
        lane: "game/*",
        tokenId: token.id,
      });
      expect(r.core.listTokens(PERSON, undefined).tokens[0]!.lastUsedAt).toBe(r.now());
      expect(r.core.authenticate(`${secret}x`)).toBeNull();
      expect(r.core.authenticate("nonsense")).toBeNull();
    }
    {
      const r = rig();
      const a = r.core.createToken(PERSON, { name: "a", scopes: ["ask"] });
      const b = r.core.createToken(PERSON, { name: "b", scopes: ["answer"] });
      expect(a.secret).not.toBe(b.secret);
      expect(r.core.authenticate(b.secret)?.scopes).toEqual(["answer"]);
    }
  });

  test("a token's last use is written at most once a minute", () => {
    const r = rig();
    const { secret } = r.core.createToken(PERSON, { name: "agent", scopes: ["ask"] });
    const writes: string[] = [];
    const run = r.sql.run.bind(r.sql);
    r.sql.run = (query, ...params) => {
      if (query.startsWith("UPDATE tokens SET last_used_at")) writes.push(String(params[0]));
      run(query, ...params);
    };
    r.core.authenticate(secret);
    const first = r.now();
    r.advance(30);
    r.core.authenticate(secret);
    expect(writes).toEqual([first]);
    expect(r.core.listTokens(PERSON, undefined).tokens[0]!.lastUsedAt).toBe(first);
    r.advance(30);
    r.core.authenticate(secret);
    expect(writes).toEqual([first, r.now()]);
    expect(r.core.listTokens(PERSON, undefined).tokens[0]!.lastUsedAt).toBe(r.now());
  });

  test("a revoked token no longer authenticates", () => {
    const r = rig();
    const { token, secret } = r.core.createToken(PERSON, { name: "x", scopes: ["watch"] });
    expect(r.core.revokeToken(PERSON, { id: token.id })).toMatchObject({ revoked: true });
    expect(r.core.revokeToken(PERSON, { id: token.id })).toMatchObject({ revoked: false });
    expect(r.core.authenticate(secret)).toBeNull();
    expect(r.core.listTokens(PERSON, undefined).tokens).toEqual([]);
  });
});
