// An answer in the words the page shows it with.
import type { Ask, Verdict } from "@showby/protocol";
import { choiceKey, choiceName, pickWords } from "./keys.ts";

export function verdictText(ask: Pick<Ask, "choices" | "files">, verdict: Verdict): string {
  const answer = verdict.answer;
  const line = "text" in answer && answer.text ? ` “${answer.text}”` : "";
  const files = answer.kind !== "not_now" && answer.files ? answer.files.length : 0;
  if (answer.kind === "text" && !answer.text) return files === 1 ? "A file" : `${files} files`;
  if (answer.kind === "choice")
    return `${choiceKey(answer.choice)}: ${choiceName(ask, answer.choice) || "?"}${line}`;
  if (answer.kind === "picks") return `${pickWords(ask, answer.picks)}${line}`;
  if (answer.kind === "none") return `None of these${line}`;
  if (answer.kind === "text") return `“${answer.text}”`;
  if (answer.kind === "custom") return `${answer.control}: ${JSON.stringify(answer.value)}${line}`;
  return "Not now";
}
