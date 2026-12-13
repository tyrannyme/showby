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
      tokens: true,
    });
  } catch (error) {
    const unknown =
      (error as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
        ? unknownOption(argv, options)
        : undefined;
    if (unknown !== undefined) throw new Exit(EXIT.error, unknownMessage(command, unknown));
    const message = error instanceof Error ? error.message : String(error);
    throw new Exit(EXIT.error, `${message}\nRun "showby ${command} --help" to see its options.`);
  }
}

/** The first argument that starts with "-" and names no option. */
function unknownOption(argv: string[], options: Options): string | undefined {
  const known = options ?? {};
  const shorts = new Set(["h", ...Object.values(known).map((o) => o.short)]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") return undefined;
    if (!arg.startsWith("-") || arg === "-") continue;
    if (arg.startsWith("--")) {
      const [name = "", value] = arg.slice(2).split("=", 2);
      const option = name === "help" ? { type: "boolean" } : known[name];
      if (!option) return arg;
      if (option.type === "string" && value === undefined) i++;
    } else if (
      !arg
        .slice(1)
        .split("")
        .every((letter) => shorts.has(letter))
    ) {
      return arg;
    }
  }
  return undefined;
}

function unknownMessage(command: string, arg: string): string {
  const quoted = JSON.stringify(arg);
  const rest = command === "ask" || command === "fyi" ? " <files…>" : "";
  if (/^--?[A-Za-z][\w-]*(=.*)?$/.test(arg)) {
    return [
      `${quoted} is not an option of showby ${command}. Run "showby ${command} --help" to see its options.`,
      `If it is meant as text, put it after --, as in: showby ${command} -- ${quoted}${rest}`,
    ].join("\n");
  }
  const what = command === "ask" ? "A question" : command === "fyi" ? "A line" : "Text";
  return `${what} that starts with "-" reads as an option. Put it after --, with any options before the --, as in: showby ${command} -- ${quoted}${rest}`;
}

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
