// The hall of fame over HTTP: who puts an ask in, and who reads it and its files.
import { expect, test } from "bun:test";
import { createCore } from "@showby/core";
import { createClient } from "@showby/protocol";
import { createApp } from "../src/app.ts";
import { appFetch, memoryBlobs, ORIGIN, PERSON_TOKEN, sha256Hex } from "./fake.ts";
import { memorySql } from "./sqlite.ts";

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1, 8, 6, 0, 0, 0,
]);

test("an agent of any project reads a hall ask and its files; only the person puts one in", async () => {
  const core = createCore({ sql: memorySql(), now: () => new Date() });
  core.migrate();
  const app = createApp({
    core,
    blobs: memoryBlobs().blobs,
    host: "cloudflare",
    version: "test",
    open: false,
    personToken: PERSON_TOKEN,
  });
  const fetch = appFetch(app);
  const person = createClient({ baseUrl: ORIGIN, token: PERSON_TOKEN, fetch });
  const token = async (project: string) =>
    (await person.createToken({ name: project, scopes: ["ask"], project })).secret;
  const maker = createClient({ baseUrl: ORIGIN, token: await token("game"), fetch });
  const outsiderToken = await token("other");
  const outsider = createClient({ baseUrl: ORIGIN, token: outsiderToken, fetch });

  const sha = await sha256Hex(PNG);
  await maker.putBlob(sha, PNG);
  const { ask } = await maker.ask({
    project: "game",
    lane: "art",
    question: "Which world?",
    files: [{ name: "world.png", blob: sha }],
    choices: [{ label: "Islands", file: 0 }],
  });
  await person.answer({ id: ask.id, verdict: { kind: "choice", choice: 0 } });

  const file = () =>
    app.fetch(
      new Request(ORIGIN + new URL(outsider.fileUrl(ask.id, 0)).pathname, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      }),
    );
  expect((await file()).status).toBe(403);
  expect((await maker.putInHall({ id: ask.id }).catch((e) => e)).code).toBe("forbidden");

  await person.putInHall({ id: ask.id, why: "One look and I knew." });
  const { entries } = await outsider.hall();
  expect(entries.map((each) => [each.ask.id, each.why])).toEqual([
    [ask.id, "One look and I knew."],
  ]);
  const served = await file();
  expect(served.status).toBe(200);
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(PNG);

  // The maker writes how; another project's agent cannot.
  const how = { id: ask.id, project: "game", lane: "art", how: "One picture, one choice." };
  expect((await outsider.writeHow(how).catch((e) => e)).code).toBe("forbidden");
  expect((await maker.writeHow(how)).how).toBe("One picture, one choice.");

  await person.takeOutOfHall({ id: ask.id });
  expect((await file()).status).toBe(403);
});
