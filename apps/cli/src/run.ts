// The command table, help text, and the one place errors become exit codes.
import { EXIT, Exit, line, type Context } from "./context.ts";
import { describeError, exitCodeFor, isShowbyError } from "./session.ts";
import { ask } from "./commands/ask.ts";
import { answers, wait } from "./commands/letters.ts";
import { held, release, returnAsk, show, status, withdraw } from "./commands/asks.ts";
import { plugin, theme, token } from "./commands/admin.ts";
import { login, open, serve, VERSION, waker } from "./commands/local.ts";

interface Command {
  usage: string;
  about: string;
  /** Extra lines under the usage. */
  details?: string;
  run(argv: string[], ctx: Context): Promise<number>;
}

const COMMANDS: Record<string, Command> = {
  serve: {
    usage: "showby serve [--port 4747] [--host 127.0.0.1] [--remote] [--data DIR]",
    about: "run Showby on this machine, with a waker in the same process",
    details:
      "--remote requires a token on every request; the person's token comes from SHOWBY_PERSON_TOKEN.\n--data defaults to the data folder in the state directory.",
    run: serve,
  },
  ask: {
    usage:
      'showby ask "<question>" <file>... [--lane L] [--thing T] [--after ID]\n           [--choice LABEL]... [--options] [--label LABEL]... [--note TEXT]\n           [--wake COMMAND] [--wait] [--json]',
    about: "show the person files and ask one question about them",
    details: [
      "--thing T        names what this is about; asking again with the same thing replaces the earlier ask",
      "--after ID       replace that exact earlier ask",
      "--options        make each file a choice, labelled A, B, C… or by --label in order",
      "--label LABEL    a label per file, in order",
      "--choice LABEL   add a named choice not tied to a file (repeatable)",
      "--note TEXT      what the take is for",
      "--wake COMMAND   run COMMAND on this machine when the answer arrives; it is never sent to the server",
      "--wait           then wait for the answer, like: showby wait --ask <id>",
      "Exits 2 when refused, such as when the lane already has its limit of asks.",
    ].join("\n"),
    run: ask,
  },
  answers: {
    usage: "showby answers [--lane L] [--peek] [--json]",
    about: "print undelivered answers, then mark them delivered",
    details: "--peek prints them without marking them delivered, so they come back next time.",
    run: answers,
  },
  wait: {
    usage: "showby wait [--ask ID] [--lane L] [--timeout SECONDS] [--json]",
    about: "wait for an answer, then print it and mark it delivered",
    details:
      "Exits 3 if nothing arrives within --timeout. Without --timeout it waits as long as it takes.",
    run: wait,
  },
  withdraw: { usage: "showby withdraw <id>", about: "take an unanswered ask back", run: withdraw },
  status: {
    usage: "showby status [--lane L] [--json]",
    about: "list the lane's unanswered asks and where they stand",
    run: status,
  },
  show: { usage: "showby show <id> [--json]", about: "show one ask and its history", run: show },
  held: { usage: "showby held [--json]", about: "list asks held for a second look", run: held },
  release: {
    usage: "showby release <id> [--question TEXT]",
    about: "release a held ask into the queue, optionally rewording its question",
    run: release,
  },
  return: {
    usage: "showby return <id> --reason TEXT",
    about: "send a held ask back to its lane with a reason",
    run: returnAsk,
  },
  waker: {
    usage: "showby waker [--once]",
    about: "run stored wake commands when their answers arrive",
    details: "--once checks every stored wake once and exits.",
    run: waker,
  },
  login: {
    usage: "showby login <url> [--token T]",
    about: "remember a remote Showby and its token",
    run: login,
  },
  token: {
    usage:
      "showby token new <name> --scope S... [--lane PATTERN] [--json]\nshowby token list [--json]\nshowby token revoke <id>",
    about: "make, list and revoke tokens",
    details:
      "Scopes: ask, review, answer, watch, admin. --lane limits asking to lanes matching PATTERN (* matches anything).",
    run: token,
  },
  plugin: {
    usage:
      "showby plugin add <dir>\nshowby plugin list [--json]\nshowby plugin enable <id>\nshowby plugin disable <id>\nshowby plugin remove <id>",
    about: "install and manage plugins",
    details: "add reads <dir>/showby.json and uploads every other file in the folder.",
    run: plugin,
  },
  theme: {
    usage:
      "showby theme add <file> [--scheme light|dark]\nshowby theme list [--json]\nshowby theme use <id>",
    about: "add and choose themes",
    details:
      "add takes a JSON theme, or a CSS file of custom properties under :root (its name gives the id; --scheme is required).",
    run: theme,
  },
  open: { usage: "showby open", about: "open the page in a browser", run: open },
};

function programHelp(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  const rows = Object.entries(COMMANDS).map(
    ([name, command]) => `  ${name.padEnd(width)}  ${command.about}`,
  );
  return [
    `showby ${VERSION}: one queue where agents show a person what they made and ask about it.`,
    "",
    "Usage: showby <command> [options]",
    "",
    "Commands:",
    ...rows,
    "",
    'Run "showby <command> --help" for a command\'s options.',
    "",
    "The server comes from SHOWBY_URL, then the saved login, then http://127.0.0.1:4747.",
    "The token comes from SHOWBY_TOKEN, then the saved login.",
    "The lane comes from --lane, then SHOWBY_LANE, then <repository folder>/<branch>, then the folder's name.",
    "State lives in SHOWBY_HOME, or the platform's data directory.",
    "Exit codes: 0 done, 1 error, 2 refused, 3 timed out.",
  ].join("\n");
}

function commandHelp(name: string, command: Command): string {
  const parts = [`${command.about}.`, "", `Usage: ${command.usage}`];
  if (command.details) parts.push("", command.details);
  return parts.join("\n");
}

/** Runs one command line. Returns the exit code; never exits the process. */
export async function run(argv: string[], ctx: Context): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h" || name === "help") {
    const topic = name === "help" ? rest[0] : undefined;
    const command = topic ? COMMANDS[topic] : undefined;
    line(ctx.stdout, command && topic ? commandHelp(topic, command) : programHelp());
    return name ? EXIT.done : EXIT.error;
  }
  if (name === "--version" || name === "-v") {
    line(ctx.stdout, VERSION);
    return EXIT.done;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    line(ctx.stderr, `"${name}" is not a showby command. Run "showby --help" to see them.`);
    return EXIT.error;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    line(ctx.stdout, commandHelp(name, command));
    return EXIT.done;
  }
  try {
    return await command.run(rest, ctx);
  } catch (error) {
    if (error instanceof Exit) {
      line(ctx.stderr, error.message);
      return error.code;
    }
    if (isShowbyError(error)) {
      line(ctx.stderr, describeError(error));
      return exitCodeFor(error);
    }
    line(
      ctx.stderr,
      `showby ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return EXIT.error;
  }
}
