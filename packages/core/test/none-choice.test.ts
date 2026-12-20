// A choice that only says "None of these" is refused: every ordinary ask already gives that answer.
import { describe, expect, test } from "bun:test";
import { PERSON } from "../src/index.ts";
import { refusal, rig } from "./helpers.ts";

const sounds = [{ label: "Ring" }, { label: "Thud" }];
const refused = [
  "none",
  "none of these",
  "none of them",
  "none of the above",
  "neither",
  "neither of these",
  "neither of them",
];

describe("a choice that says none of these", () => {
  test("is refused on an ask that takes one choice and on one that takes several", () => {
    const r = rig();
    for (const word of refused) {
      for (const label of [
        word,
        `  ${word.toUpperCase()}.  `,
        `${word[0]!.toUpperCase()}${word.slice(1)}!`,
      ]) {
        for (const multi of [false, true]) {
          const error = refusal(() =>
            r.ask({ files: [], choices: [...sounds, { label }], multi: multi || undefined }),
          );
          expect(error.code).toBe("invalid");
          expect(error.message).toBe(
            `Choice "${label.trim()}" is an answer Showby already gives: the person can always press "None of these". Leave it out. If it means something else, say so in its label, as in "No border".`,
          );
        }
      }
    }
  });

  test("near labels pass", () => {
    const r = rig();
    const near = ["No border", "None yet, keep looking", "Nothing", "Neither colour works for me"];
    near.forEach((label, i) => {
      const made = r.ask({ thing: `t${i}`, files: [], choices: [...sounds, { label }] }).ask;
      expect(made.choices.at(-1)!.label).toBe(label);
    });
  });

  test("a quick ask is left alone", () => {
    const r = rig();
    const ask = r.ask({
      kind: "quick",
      files: [],
      choices: [{ label: "Keep" }, { label: "None" }],
    });
    expect(ask.ask.state).toBe("open");
  });

  test("a replacement by thing is refused the same way and the earlier ask stays open", () => {
    const r = rig();
    const first = r.ask({ thing: "sound", files: [], choices: sounds }).ask;
    const error = refusal(() =>
      r.ask({ thing: "sound", files: [], choices: [...sounds, { label: "None" }], multi: true }),
    );
    expect(error.code).toBe("invalid");
    const still = r.core.getAsk(PERSON, { id: first.id }).ask;
    expect(still.state).toBe("open");
    expect(still.replacedBy).toBeUndefined();
    expect(still.choices).toEqual(sounds);
  });
});
