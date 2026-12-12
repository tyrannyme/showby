import { expect, spyOn, test } from "bun:test";
import { client } from "./client.ts";
import { followQueries, keys, queryClient } from "./data.ts";

test("a sequence refreshes devices without watch and a failed event read falls back to a refresh", async () => {
  const original = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  };
  const sockets: EventTarget[] = [];
  class Socket extends EventTarget {
    constructor() {
      super();
      sockets.push(this);
    }
    close() {}
  }
  const events = spyOn(client, "events").mockRejectedValue(new Error("Unable to read events"));
  install("WebSocket", Socket);
  install("location", { href: "http://localhost/" });
  install(
    "document",
    Object.assign(new EventTarget(), { visibilityState: "visible", hasFocus: () => true }),
  );
  install("addEventListener", () => {});
  install("removeEventListener", () => {});
  try {
    for (const scope of ["watch", "answer", "review"] as const) {
      events.mockClear();
      const off = followQueries([scope]);
      try {
        for (const seq of [10, 11]) {
          for (const key of [keys.queue, keys.held, keys.badge]) queryClient.setQueryData(key, seq);
          sockets
            .at(-1)!
            .dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ seq }) }));
          await Bun.sleep(0);
          expect(queryClient.getQueryState(keys.queue)?.isInvalidated).toBe(scope !== "review");
          expect(queryClient.getQueryState(keys.held)?.isInvalidated).toBe(scope !== "answer");
          expect(queryClient.getQueryState(keys.badge)?.isInvalidated).toBe(true);
        }
        expect(events).toHaveBeenCalledTimes(scope === "watch" ? 2 : 0);
      } finally {
        off();
      }
    }
    events.mockClear();
    events.mockResolvedValue({ events: [], next: 2 });
    const off = followQueries(["watch"]);
    try {
      const wake = (seq: number) =>
        sockets
          .at(-1)!
          .dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ seq }) }));
      wake(0);
      expect(events).not.toHaveBeenCalled();
      wake(1);
      wake(2);
      await Bun.sleep(0);
      wake(2);
      expect(events).toHaveBeenCalledTimes(1);
      expect(events).toHaveBeenCalledWith({ after: 0, limit: 500 });
    } finally {
      off();
    }
  } finally {
    queryClient.clear();
    events.mockRestore();
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
