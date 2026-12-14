import { describe, expect, test } from "bun:test";
import { linkParts } from "./links";

describe("linkParts", () => {
  test("plain words stay one piece", () => {
    expect(linkParts("Nothing to open here.")).toEqual(["Nothing to open here."]);
  });

  test("a bare address becomes a link, without the sentence's last stop", () => {
    expect(linkParts("Open http://192.168.1.126:8765/ on the phone.")).toEqual([
      "Open ",
      { text: "http://192.168.1.126:8765/", href: "http://192.168.1.126:8765/" },
      " on the phone.",
    ]);
    expect(linkParts("See https://example.com/a?b=1.")).toEqual([
      "See ",
      { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
      ".",
    ]);
    expect(linkParts("(https://example.com)")).toEqual([
      "(",
      { text: "https://example.com", href: "https://example.com" },
      ")",
    ]);
  });

  test("a Markdown link shows its words", () => {
    expect(linkParts("Read [the build](https://ci.example/run/4) first")).toEqual([
      "Read ",
      { text: "the build", href: "https://ci.example/run/4" },
      " first",
    ]);
  });

  test("only http and https open", () => {
    expect(linkParts("[x](javascript:alert(1)) file:///etc/passwd")).toEqual([
      "[x](javascript:alert(1)) file:///etc/passwd",
    ]);
    expect(linkParts("<b>https://a.example</b>")).toEqual([
      "<b>",
      { text: "https://a.example", href: "https://a.example" },
      "</b>",
    ]);
  });
});
