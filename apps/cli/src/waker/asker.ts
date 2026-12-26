// The session an agent asks from, read from the environment its tool gives each command.
// Its answers go back to it alone: its wake, its batch and what `showby answers` prints there.

export interface Session {
  /** Names the session on this machine, such as "t3:<thread>". */
  id: string;
  /** Says it in words, for the ask's `wake:` line. */
  name: string;
  /** The wake that reaches it, when Showby can build one from the environment alone. */
  wake?: string;
}

const SPACE = " \t\n\r\f\v";
/** Outside quotes, these make a command more than one plain call. */
const SPECIAL = "'\"`;&|<>()$\\";

/**
 * The words of a command that is one plain call: each bare, in single quotes (with '\'' for a
 * quote, as Showby writes one for sh) or in double quotes. Undefined for anything else: two
 * commands, a pipe, a redirect, a variable outside quotes.
 */
function plainWords(command: string): string[] | undefined {
  const words: string[] = [];
  let i = 0;
  const space = (at: number) => at < command.length && SPACE.includes(command[at]!);
  for (;;) {
    while (space(i)) i++;
    if (i >= command.length) return words;
    let word = "";
    if (command[i] === "'") {
      for (;;) {
        const end = command.indexOf("'", i + 1);
        if (end < 0) return undefined;
        word += command.slice(i + 1, end);
        if (!command.startsWith("'\\''", end)) {
          i = end + 1;
          break;
        }
        word += "'";
        i = end + 3;
      }
    } else if (command[i] === '"') {
      const end = command.indexOf('"', i + 1);
      if (end < 0) return undefined;
      word = command.slice(i + 1, end);
      i = end + 1;
    } else {
      const start = i;
      for (; i < command.length && !space(i); i++)
        if (SPECIAL.includes(command[i]!)) return undefined;
      word = command.slice(start, i);
    }
    if (i < command.length && !space(i)) return undefined;
    words.push(word);
  }
}

/**
 * The T3 Code thread a wake rings, when the whole wake is one `<t3> thread send <id> <message>`, as
 * Showby builds it or an agent writes it. A wake that does anything else names none, and runs as
 * any command. Nor does an id that is a flag, or still holds a variable such as $T3CODE_THREAD_ID.
 */
export function threadOf(command: string): string | undefined {
  return doorbellOf(command)?.thread;
}

/** The T3 Code CLI a doorbell runs and the thread it sends to. */
export function doorbellOf(command: string): { cli: string; thread: string } | undefined {
  const words = plainWords(command);
  if (!words || words.length < 5 || words[1] !== "thread" || words[2] !== "send") return undefined;
  const id = words[3]!.trim();
  return id && !id.startsWith("-") && !/[$%`]/.test(id)
    ? { cli: words[0]!, thread: id }
    : undefined;
}

/**
 * The command that asks T3 Code, without changing anything, whether a thread waits on a question:
 * a message sent to it now would be taken as the answer. Run with the same CLI as the doorbell.
 */
export function questionCheck(
  bell: { cli: string; thread: string },
  platform: NodeJS.Platform = process.platform,
): string {
  return `${quote(bell.cli, platform)} thread show ${quote(bell.thread, platform)} --json --messages 0`;
}

/**
 * What `thread show --json` says: true while the thread waits on a question, false when it does
 * not, undefined when the output says neither.
 */
export function questionOpen(output: string): boolean | undefined {
  try {
    const count = (JSON.parse(output) as { thread?: { pendingRequestCount?: unknown } }).thread
      ?.pendingRequestCount;
    return Number.isInteger(count) && (count as number) >= 0 ? (count as number) > 0 : undefined;
  } catch {
    return undefined;
  }
}

/** A word for `sh -c`, or for `cmd /c` on Windows. */
function quote(word: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return `"${word}"`;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** The doorbell for an answer taken back: its thread is told so in the message itself, since it may
 * be acting on the answer. */
export function takenBackBell(
  bell: { cli: string; thread: string },
  asks: number[],
  platform: NodeJS.Platform = process.platform,
): string {
  const which = `ask${asks.length === 1 ? "" : "s"} ${asks.join(", ")}`;
  const words = `The person took back their answer to Showby ${which}. Stop acting on it now. Run showby answers and do what it says.`;
  return `${quote(bell.cli, platform)} thread send ${quote(bell.thread, platform)} ${quote(words, platform)}`;
}

/** What a woken thread is told, once while it has anything unread; `showby answers` there prints
 * its answers whole and the asks held for its second look. */
const WAKE_WORDS = "Showby has something for you. Run showby answers and do what it says.";

const KINDS: [prefix: string, kind: string][] = [
  ["t3:", "T3 Code thread"],
  ["claude-code:", "Claude Code session"],
  ["codex:", "Codex thread"],
];

/** A session's key in words, with the id its tool gives, such as "T3 Code thread (<id>)". */
export function sessionName(id: string): string {
  const kind = KINDS.find(([prefix]) => id.startsWith(prefix));
  return kind ? `${kind[1]} (${id.slice(kind[0].length)})` : id;
}

/**
 * A T3 Code thread is woken by sending it WAKE_WORDS. Claude Code and Codex are only known as
 * askers: waking them needs a permission mode only the person can choose, so their recipes keep
 * `--wake`.
 */
export function askingSession(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): Session | undefined {
  const thread = env.T3CODE_THREAD_ID?.trim();
  if (thread) {
    const cli = env.T3CODE_CLI_PATH?.trim();
    const wake = cli
      ? `${quote(cli, platform)} thread send ${quote(thread, platform)} ${quote(WAKE_WORDS, platform)}`
      : undefined;
    const id = `t3:${thread}`;
    return { id, name: sessionName(id), ...(wake ? { wake } : {}) };
  }
  const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
  const codex = env.CODEX_THREAD_ID?.trim();
  const id = claude ? `claude-code:${claude}` : codex ? `codex:${codex}` : undefined;
  return id ? { id, name: sessionName(id) } : undefined;
}
