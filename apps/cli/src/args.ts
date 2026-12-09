// Argument parsing on node:util, with errors that say what to do next.
import { parseArgs } from "node:util";
import { Scope } from "@showby/protocol";
import { EXIT, Exit } from "./context.ts";

type Options = NonNullable<Parameters<typeof parseArgs>[0]>["options"];

export function parse<const O extends Options>(command: string, argv: string[], options: O) {
  try {
    return parseArgs({
      args: argv,
      options: { ...options, help: { type: "boolean", short: "h" } } as O & {
        help: { type: "boolean"; short: "h" };
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Exit(EXIT.error, `${message}\nRun "showby ${command} --help" to see its options.`);
  }
}

/** A positive whole number such as an ask id. */
export function id(command: string, value: string | undefined, what = "an ask id"): number {
  const n = Number(value);
  if (!value || !Number.isInteger(n) || n < 0) {
    throw new Exit(
      EXIT.error,
      `"showby ${command}" needs ${what}, such as "showby ${command} 12".`,
    );
  }
  return n;
}

/** Refuses a --scope that is not one. */
export function checkScopes(scopes: string[] = []): Scope[] {
  for (const scope of scopes) {
    if (!Scope.safeParse(scope).success) {
      throw new Exit(EXIT.error, `"${scope}" is not a scope. Use ${Scope.options.join(", ")}.`);
    }
  }
  return scopes as Scope[];
}

/** A schema's complaint in one line: "path: message; path: message". */
export function zodMessage(error: unknown): string {
  const issues = (error as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  if (!issues) return error instanceof Error ? error.message : String(error);
  return issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ");
}
