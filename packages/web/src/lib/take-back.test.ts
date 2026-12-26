import { afterEach, expect, spyOn, test } from "bun:test";
import { type Ask, ShowbyError } from "@showby/protocol";
import { client } from "./client.ts";
import { lastAnswer, LAST_MS, rememberAnswer, takeBackLast } from "./take-back.ts";

const answered = (id: number, verdict: number) =>
  ({ id, kind: "ask", state: "answered", verdict: { id: verdict } }) as Ask;
const open = (id: number) => ({ id, kind: "ask", state: "open", place: "window" }) as Ask;

let spy: ReturnType<typeof spyOn> | undefined;
afterEach(() => spy?.mockRestore());

test("one press takes back the last answer; a second, at once or after, takes back nothing", async () => {
  const calls: unknown[] = [];
  spy = spyOn(client, "takeBack").mockImplementation(async (input) => {
    calls.push(input);
    return { ask: open(input.id), told: false };
  });
  rememberAnswer(answered(11, 1));
  rememberAnswer(answered(12, 2));
  const [first, second] = await Promise.all([takeBackLast(), takeBackLast()]);
  expect(first).toEqual({ href: "/?ask=12" });
  expect(second).toEqual({});
  expect(await takeBackLast()).toEqual({});
  expect(calls).toEqual([{ id: 12, verdict: 2 }]);
});

test("the button goes after an hour or a refusal, and stays when Showby is out of reach", async () => {
  rememberAnswer(answered(12, 2));
  expect(lastAnswer(Date.now() + LAST_MS)).toBeUndefined();
  let error: Error = new Error("offline");
  spy = spyOn(client, "takeBack").mockImplementation(async () => {
    throw error;
  });
  await takeBackLast();
  expect(lastAnswer()?.id).toBe(12);
  error = new ShowbyError("superseded", "Ask 12 has a newer version.");
  await takeBackLast();
  expect(lastAnswer()).toBeUndefined();
});
