import { expect, test } from "bun:test";
import { keptSlot, settingsPart } from "./kept.ts";

test("each main page keeps its own slot, and every part of settings shares one", () => {
  expect(keptSlot("/")).toBe("/");
  expect(keptSlot("/quick")).toBe("/quick");
  expect(keptSlot("/record")).toBe("/record");
  expect(keptSlot("/hall")).toBe("/hall");
  expect(keptSlot("/settings")).toBe("/settings");
  expect(keptSlot("/settings/devices")).toBe("/settings");
  expect(settingsPart("/settings/devices")).toBe("devices");
  expect(settingsPart("/settings")).toBe(undefined);
  expect(settingsPart("/settings/")).toBe(undefined);
});

test("an ask in the record, a plugin page and unknown addresses are not kept", () => {
  for (const path of ["/record/12", "/p/notes", "/settings/a/b", "/nowhere", "/quick/"]) {
    expect(keptSlot(path)).toBe(null);
  }
});
