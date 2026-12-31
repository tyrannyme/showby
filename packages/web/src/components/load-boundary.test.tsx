import { expect, test } from "bun:test";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { lazyView, LoadBoundary } from "./load-boundary.tsx";

test("a failed import can be mounted again and a successful import is shared", async () => {
  const missing = new Error("Chunk unavailable");
  let attempts = 0;
  const View = lazyView(async () => {
    if (++attempts === 1) throw missing;
    return { default: ({ name }: { name: string }) => <p>{name}</p> };
  });
  const errors: unknown[] = [];
  const mount = async (name: string) => {
    const stream = await renderToReadableStream(<View name={name} />, {
      onError(error) {
        errors.push(error);
      },
    });
    await stream.allReady;
    return new Response(stream).text();
  };
  await mount("first");
  expect(errors).toEqual([missing]);
  expect(await mount("second")).toContain("<p>second</p>");
  expect(await mount("third")).toContain("<p>third</p>");
  expect(attempts).toBe(2);
});

test("a warmed screen renders synchronously on its first visit", async () => {
  let reads = 0;
  const View = lazyView(
    async () => {
      reads++;
      return { default: () => <p>Ready</p> };
    },
    <p>Waiting</p>,
  );
  await Promise.all([View.preload(), View.preload()]);
  expect(renderToStaticMarkup(<View />)).toBe("<p>Ready</p>");
  expect(reads).toBe(1);
});

test("a viewer failure offers recovery inside the file, and a route offers the same actions", () => {
  for (const file of ["take.html", undefined]) {
    const boundary = new LoadBoundary({ file, children: <p>Loaded</p> });
    boundary.state = {
      ...boundary.state,
      ...LoadBoundary.getDerivedStateFromError(new Error("Chunk unavailable")),
    };
    const fallback = renderToStaticMarkup(boundary.render());
    expect(fallback).toContain(file ? "Could not show take.html." : "This screen stopped working");
    expect(fallback).toContain("Try again");
    expect(fallback).toContain("Reload Showby");
    expect(fallback).not.toContain("Loaded");
  }
});

test("a route's failure clears when the address changes, and stays while it does not", () => {
  const failed = { error: new Error("Broke"), reset: "/settings" };
  expect(
    LoadBoundary.getDerivedStateFromProps({ reset: "/settings", children: null }, failed),
  ).toBe(null);
  expect(LoadBoundary.getDerivedStateFromProps({ reset: "/", children: null }, failed)).toEqual({
    error: null,
    reset: "/",
  });
  const boundary = new LoadBoundary({ reset: "/", children: <p>Loaded</p> });
  boundary.state = { ...boundary.state, ...LoadBoundary.getDerivedStateFromError(failed.error) };
  boundary.state = {
    ...boundary.state,
    ...LoadBoundary.getDerivedStateFromProps({ reset: "/quick", children: null }, boundary.state),
  };
  expect(renderToStaticMarkup(boundary.render())).toBe("<p>Loaded</p>");
});
