// The session an agent asks from, read from the environment its tool gives each command.
// Its answers go back to it alone: its wake, its batch and what `showby answers` prints there.
use crate::{config, js_trim};

pub struct Session {
    /// Names the session on this machine, such as "t3:<thread>".
    pub id: String,
    /// Says it in words, for the ask's `wake:` line.
    pub name: String,
    /// The wake that reaches it, when Showby can build one from the environment alone.
    pub wake: Option<String>,
}

fn var(name: &str) -> Option<String> {
    config::var(name)
        .map(|v| js_trim(&v).to_owned())
        .filter(|v| !v.is_empty())
}

const SPACE: &str = " \t\n\r\x0c\x0b";
/// Outside quotes, these make a command more than one plain call.
const SPECIAL: &str = "'\"`;&|<>()$\\";

/// The words of a command that is one plain call: each bare, in single quotes (with '\'' for a
/// quote, as Showby writes one for sh) or in double quotes. None for anything else: two commands,
/// a pipe, a redirect, a variable outside quotes.
fn plain_words(command: &str) -> Option<Vec<String>> {
    let mut words = vec![];
    let mut rest = command;
    let space = |r: &str| r.starts_with(|c| SPACE.contains(c));
    loop {
        rest = rest.trim_start_matches(|c| SPACE.contains(c));
        if rest.is_empty() {
            return Some(words);
        }
        let mut word = String::new();
        if let Some(mut r) = rest.strip_prefix('\'') {
            loop {
                let end = r.find('\'')?;
                word.push_str(&r[..end]);
                match r[end..].strip_prefix("'\\''") {
                    Some(more) => {
                        word.push('\'');
                        r = more;
                    }
                    None => {
                        rest = &r[end + 1..];
                        break;
                    }
                }
            }
        } else if let Some(r) = rest.strip_prefix('"') {
            let end = r.find('"')?;
            word.push_str(&r[..end]);
            rest = &r[end + 1..];
        } else {
            let end = rest.find(|c| SPACE.contains(c)).unwrap_or(rest.len());
            if rest[..end].contains(|c| SPECIAL.contains(c)) {
                return None;
            }
            word.push_str(&rest[..end]);
            rest = &rest[end..];
        }
        if !rest.is_empty() && !space(rest) {
            return None;
        }
        words.push(word);
    }
}

/// The T3 Code thread a wake rings, when the whole wake is one `<t3> thread send <id> <message>`,
/// as Showby builds it or an agent writes it. A wake that does anything else names none, and runs
/// as any command. Nor does an id that is a flag, or still holds a variable such as
/// $T3CODE_THREAD_ID.
pub fn thread_of(command: &str) -> Option<String> {
    doorbell_of(command).map(|(_, thread)| thread)
}

/// The T3 Code CLI a doorbell runs and the thread it sends to.
pub fn doorbell_of(command: &str) -> Option<(String, String)> {
    let words = plain_words(command)?;
    if words.len() < 5 || words[1] != "thread" || words[2] != "send" {
        return None;
    }
    let id = js_trim(&words[3]);
    (!id.is_empty() && !id.starts_with('-') && !id.contains(['$', '%', '`']))
        .then(|| (words[0].clone(), id.to_owned()))
}

/// The command that asks T3 Code, without changing anything, whether a thread waits on a
/// question: a message sent to it now would be taken as the answer. Run with the same CLI as the
/// doorbell.
pub fn question_check(cli: &str, thread: &str) -> String {
    format!(
        "{} thread show {} --json --messages 0",
        quote(cli),
        quote(thread)
    )
}

/// What `thread show --json` says: true while the thread waits on a question, false when it does
/// not, None when the output says neither.
pub fn question_open(output: &str) -> Option<bool> {
    let shown: serde_json::Value = serde_json::from_str(output).ok()?;
    shown["thread"]["pendingRequestCount"]
        .as_u64()
        .map(|count| count > 0)
}

/// A word for `sh -c`, or for `cmd /c` on Windows.
fn quote(word: &str) -> String {
    if cfg!(windows) {
        format!("\"{word}\"")
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

/// What a woken thread is told, once while it has anything unread; `showby answers` there prints
/// its answers whole and the asks held for its second look.
const WAKE_WORDS: &str = "Showby has something for you. Run showby answers and do what it says.";

const KINDS: [(&str, &str); 3] = [
    ("t3:", "T3 Code thread"),
    ("claude-code:", "Claude Code session"),
    ("codex:", "Codex thread"),
];

/// A session's key in words, with the id its tool gives, such as "T3 Code thread (<id>)".
pub fn session_name(id: &str) -> String {
    KINDS
        .iter()
        .find_map(|(prefix, kind)| {
            id.strip_prefix(prefix)
                .map(|rest| format!("{kind} ({rest})"))
        })
        .unwrap_or_else(|| id.to_owned())
}

/// A T3 Code thread is woken by sending it WAKE_WORDS. Claude Code and Codex are only known as askers: waking them
/// needs a permission mode only the person can choose, so their recipes keep `--wake`.
pub fn session() -> Option<Session> {
    if let Some(thread) = var("T3CODE_THREAD_ID") {
        let wake = var("T3CODE_CLI_PATH").map(|cli| {
            format!(
                "{} thread send {} {}",
                quote(&cli),
                quote(&thread),
                quote(WAKE_WORDS)
            )
        });
        let id = format!("t3:{thread}");
        return Some(Session {
            name: session_name(&id),
            id,
            wake,
        });
    }
    let id = var("CLAUDE_CODE_SESSION_ID")
        .map(|id| format!("claude-code:{id}"))
        .or_else(|| var("CODEX_THREAD_ID").map(|id| format!("codex:{id}")))?;
    Some(Session {
        name: session_name(&id),
        id,
        wake: None,
    })
}
