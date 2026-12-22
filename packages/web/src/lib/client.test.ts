import { expect, spyOn, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { client } from "./client.ts";
import {
  followQueries,
  keys,
  queryClient,
  queueForBadge,
  readAgain,
  refreshAnswered,
} from "./data.ts";

function livePage() {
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
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    hasFocus: () => true,
  });
  install("document", page);
  install("addEventListener", () => {});
  install("removeEventListener", () => {});
  const wake = (seq: number, more = {}) =>
    sockets
      .at(-1)!
      .dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ seq, ...more }) }));
  return {
    events,
    wake,
    visibility(state: "visible" | "hidden") {
      page.visibilityState = state;
      page.dispatchEvent(new Event("visibilitychange"));
    },
    async arrive(id: number) {
      events.mockResolvedValueOnce({
        events: [{ seq: id, at: "2026-12-01", type: "ask.created", askId: id }],
        next: id,
      });
      wake(id);
      await Bun.sleep(0);
    },
    close() {
      queryClient.clear();
      events.mockRestore();
      for (const [name, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

test("a sequence refreshes devices without watch and a failed event read falls back to a refresh", async () => {
  const { events, wake, close } = livePage();
  try {
    for (const scope of ["watch", "answer", "review"] as const) {
      events.mockClear();
      const off = followQueries([scope]);
      try {
        for (const seq of [10, 11]) {
          for (const key of [keys.queue, keys.held, keys.badge]) queryClient.setQueryData(key, seq);
          wake(seq);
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
    close();
  }
});

const queueWith = (...ids: number[]) => ({
  window: ids.map((id) => ({ id })),
});

test("a hidden arrival outlives a delayed queue response and refreshes on a quick return", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  const old = Promise.withResolvers<ReturnType<typeof queueWith>>();
  queryClient.setQueryData(keys.queue, queueWith(1));
  let reads = 0;
  const queue = new QueryObserver(queryClient, {
    queryKey: keys.queue,
    queryFn: async () => (++reads === 1 ? old.promise : queueWith(1, 2, 3)),
  });
  const stop = queue.subscribe(() => {});
  const badge = new QueryObserver(queryClient, { queryKey: keys.badge, queryFn: async () => 3 });
  try {
    await page.arrive(2);
    expect(reads).toBe(1);
    page.visibility("hidden");
    const stopBadge = badge.subscribe(() => {});
    await page.arrive(3);
    expect(queryClient.getQueryData(keys.badge)).toBe(3);
    old.resolve(queueWith(1, 2));
    await Bun.sleep(0);
    expect(reads).toBe(1);
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(1));
    expect(queryClient.getQueryState(keys.queue)?.isInvalidated).toBe(true);
    stopBadge();
    page.visibility("visible");
    await Bun.sleep(0);
    expect(reads).toBe(2);
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(1, 2, 3));
  } finally {
    stop();
    badge.destroy();
    off();
    page.close();
  }
});

test("arrivals during the first empty queue read get one follow-up after it settles", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  const first = Promise.withResolvers<ReturnType<typeof queueWith>>();
  let reads = 0;
  const queue = new QueryObserver(queryClient, {
    queryKey: keys.queue,
    queryFn: async () => (++reads === 1 ? first.promise : queueWith(1, 2)),
  });
  const stop = queue.subscribe(() => {});
  try {
    await page.arrive(1);
    await page.arrive(2);
    expect(reads).toBe(1);
    first.resolve(queueWith());
    await Bun.sleep(0);
    expect(reads).toBe(2);
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(1, 2));
  } finally {
    stop();
    off();
    page.close();
  }
});

test("a hidden arrival during the first badge read refreshes only the badge", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  queryClient.setQueryData(keys.queue, queueWith(1));
  page.visibility("hidden");
  const first = Promise.withResolvers<number>();
  let reads = 0;
  const badge = new QueryObserver(queryClient, {
    queryKey: keys.badge,
    queryFn: async () => (++reads === 1 ? first.promise : 2),
  });
  const stop = badge.subscribe(() => {});
  try {
    await page.arrive(2);
    expect(reads).toBe(1);
    first.resolve(1);
    await Bun.sleep(0);
    expect(reads).toBe(2);
    expect(queryClient.getQueryData(keys.badge)).toBe(2);
    expect(queryClient.getQueryState(keys.queue)?.isInvalidated).toBe(true);
  } finally {
    stop();
    off();
    page.close();
  }
});

test("a badge read left behind on return cannot restore a count from before an answer", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  queryClient.setQueryData(keys.queue, queueWith(1, 2));
  const queue = new QueryObserver(queryClient, {
    queryKey: keys.queue,
    queryFn: async () => queueWith(2),
  });
  const stop = queue.subscribe(() => {});
  const old = Promise.withResolvers<number>();
  const options = { queryKey: keys.badge, queryFn: () => old.promise };
  const badge = new QueryObserver(queryClient, { ...options, enabled: false });
  const stopBadge = badge.subscribe(() => {});
  try {
    page.visibility("hidden");
    badge.setOptions({ ...options, enabled: true });
    expect(queryClient.isFetching({ queryKey: keys.badge })).toBe(1);
    page.visibility("visible");
    badge.setOptions({ ...options, enabled: false });
    expect(queryClient.isFetching({ queryKey: keys.badge })).toBe(0);
    await refreshAnswered(1);
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(2));
    old.resolve(2);
    await Bun.sleep(0);
    expect(queryClient.getQueryData(keys.badge)).toBeUndefined();
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(2));
  } finally {
    stopBadge();
    stop();
    off();
    page.close();
  }
});

test("events that come with the wake need no request, unless some before them were missed", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  const event = (seq: number) => ({ seq, at: "2026-12-01", type: "ask.created", askId: seq });
  const stale = () => queryClient.getQueryState(keys.queue)?.isInvalidated;
  try {
    await page.arrive(1);
    queryClient.setQueryData(keys.queue, queueWith());
    page.events.mockClear();
    page.wake(3, { after: 1, events: [event(2), event(3)] });
    await Bun.sleep(0);
    expect(stale()).toBe(true);
    expect(page.events).not.toHaveBeenCalled();

    page.events.mockResolvedValueOnce({ events: [event(4), event(5)] as never, next: 5 });
    page.wake(5, { after: 4, events: [event(5)] });
    await Bun.sleep(0);
    expect(page.events).toHaveBeenCalledWith({ after: 3, limit: 500 });
  } finally {
    off();
    page.close();
  }
});

test("a hidden tab shows what it read for its badge as soon as it is back, then reads again", async () => {
  const page = livePage();
  const off = followQueries(["watch", "answer"]);
  const pictures: string[] = [];
  const globals = globalThis as { Image?: unknown };
  const image = globals.Image;
  globals.Image = class {
    set src(path: string) {
      pictures.push(path);
    }
  };
  const asks = [{ id: 2, files: [{ kind: "picture" }, { kind: "clip" }] }];
  const read = spyOn(client, "queue").mockResolvedValue({ window: asks } as never);
  queryClient.setQueryData(keys.queue, queueWith(), { updatedAt: Date.now() - 1000 });
  const again = Promise.withResolvers<ReturnType<typeof queueWith>>();
  const queue = new QueryObserver(queryClient, {
    queryKey: keys.queue,
    staleTime: Infinity,
    queryFn: () => again.promise,
  });
  const stop = queue.subscribe(() => {});
  try {
    page.visibility("hidden");
    await page.arrive(2);
    await queueForBadge();
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith());
    expect(pictures).toEqual(["/api/files/2/0"]);
    page.visibility("visible");
    expect(queryClient.getQueryData<unknown>(keys.queue)).toEqual({ window: asks });
    expect(queryClient.isFetching({ queryKey: keys.queue })).toBe(1);
    again.resolve(queueWith(2, 3));
    await Bun.sleep(0);
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith(2, 3));
  } finally {
    stop();
    off();
    read.mockRestore();
    globals.Image = image;
    page.close();
  }
});

test("a stale queue counts as read again only from the server, not after a failure or data set by hand", async () => {
  const gate = () => Promise.withResolvers<ReturnType<typeof queueWith>>();
  const reads: ReturnType<typeof gate>[] = [];
  queryClient.setQueryData(keys.queue, queueWith(1, 2));
  const queue = new QueryObserver(queryClient, {
    queryKey: keys.queue,
    staleTime: Infinity,
    retry: false,
    queryFn: () => {
      const read = gate();
      reads.push(read);
      return read.promise;
    },
  });
  const stop = queue.subscribe(() => {});
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: keys.queue });
  try {
    let caughtUp = false;
    invalidate();
    const read = readAgain(keys.queue).then(() => (caughtUp = true));
    reads[0]!.reject(new Error("offline"));
    await Bun.sleep(0);
    expect(caughtUp).toBe(false);
    // Another answer takes its own ask out, then reads the queue.
    queryClient.setQueryData(keys.queue, queueWith(1));
    invalidate();
    await Bun.sleep(0);
    expect(caughtUp).toBe(false);
    reads[1]!.resolve(queueWith());
    await read;
    expect(queryClient.getQueryData(keys.queue)).toEqual(queueWith());
  } finally {
    stop();
    queryClient.clear();
  }
});
