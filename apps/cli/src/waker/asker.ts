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

/**
 * The T3 Code thread a wake command sends to, when it names exactly one: `t3 thread send <id> …`,
 * as Showby builds it or an agent writes it, with the id bare or quoted. An id still holding a
 * variable, such as `$T3CODE_THREAD_ID`, is not known for certain, so it names none.
 */
export function threadOf(command: string): string | undefined {
  // A single-quoted id may hold '\'' for a quote, as Showby quotes one for sh.
  const sends = command.matchAll(
    /\bthread\s+send\s+(?:'((?:[^']|'\\'')*)'|"([^"]*)"|([^\s'";&|]+))/g,
  );
  const ids = new Set(
    [...sends].map((m) => (m[1]?.replaceAll("'\\''", "'") ?? m[2] ?? m[3] ?? "").trim()),
  );
  const [id] = ids;
  return ids.size === 1 && id && !/[$%`]/.test(id) ? id : undefined;
}

/** A word for `sh -c`, or for `cmd /c` on Windows. */
function quote(word: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return `"${word}"`;
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** What a woken thread is told, once while it has anything unread; `showby answers` there prints
 * its answers whole and the asks held for its second look. */
const WAKE_WORDS = "Showby has something for you. Run showby answers and do what it says.";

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
    return { id: `t3:${thread}`, name: `T3 Code thread (${thread})`, ...(wake ? { wake } : {}) };
  }
  const claude = env.CLAUDE_CODE_SESSION_ID?.trim();
  if (claude) return { id: `claude-code:${claude}`, name: `Claude Code session (${claude})` };
  const codex = env.CODEX_THREAD_ID?.trim();
  if (codex) return { id: `codex:${codex}`, name: `Codex thread (${codex})` };
  return undefined;
}
