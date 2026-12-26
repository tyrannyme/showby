import { expect, spyOn, test } from "bun:test";
import { openPage, openPageKnown, progressIn } from "./page-open.ts";

test("a page that cannot be opened says why, and is asked for again", async () => {
  const url = "/api/files/90/0";
  const asked = spyOn(globalThis, "fetch");
  asked.mockResolvedValueOnce(
    Response.json({ error: { message: "This link has ended." } }, { status: 401 }),
  );
  await expect(openPage(url)).rejects.toThrow("This link has ended.");
  asked.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(openPage(url)).rejects.toThrow("could not be reached");
  expect(openPageKnown(url)).toBeUndefined();
  asked.mockResolvedValueOnce(Response.json({ url: "/api/pages/t/a.html", runs: false }));
  expect(await openPage(url)).toEqual({ url: "/api/pages/t/a.html", runs: false });
  expect(await openPage(url)).toBe(openPageKnown(url)!);
  expect(asked).toHaveBeenCalledTimes(3);
  asked.mockRestore();
});

test("only a page's word about its loading is heard, and never more than whole", () => {
  const said = { state: "loading", painted: true, unit: "bytes", done: 9, total: 5 };
  expect(progressIn({ showbyPage: said })).toEqual({ ...said, done: 5 } as never);
  for (const other of [null, "hi", {}, { showbyPage: { state: "done" } }, { showbyPage: 1 }])
    expect(progressIn(other)).toBeNull();
});
