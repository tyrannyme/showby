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

/// The T3 Code thread a wake command sends to, when it names exactly one: `t3 thread send <id> …`,
/// as Showby builds it or an agent writes it, with the id bare or quoted. An id still holding a
/// variable, such as `$T3CODE_THREAD_ID`, is not known for certain, so it names none.
pub fn thread_of(command: &str) -> Option<String> {
    let mut ids: Vec<String> = vec![];
    let mut at = 0;
    // Where "thread send" stands as two words, the id starts after the whitespace that follows.
    while let Some(found) = command[at..].find("thread") {
        let start = at + found;
        at = start + "thread".len();
        let before = command[..start].chars().next_back();
        if before.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
            continue;
        }
        let rest = &command[at..];
        let Some(after) = rest
            .strip_prefix(char::is_whitespace)
            .map(str::trim_start)
            .and_then(|r| r.strip_prefix("send"))
        else {
            continue;
        };
        if !after.starts_with(char::is_whitespace) {
            continue;
        }
        let after = after.trim_start();
        let id = match after.chars().next() {
            // A single-quoted id may hold '\'' for a quote, as Showby quotes one for sh.
            Some('\'') => single_quoted(&after[1..]),
            Some('"') => after[1..]
                .split('"')
                .next()
                .filter(|_| after[1..].contains('"'))
                .map(String::from),
            Some(_) => after
                .split(|c: char| c.is_whitespace() || "'\";&|".contains(c))
                .next()
                .filter(|id| !id.is_empty())
                .map(String::from),
            None => None,
        };
        let Some(id) = id else { continue };
        let id = js_trim(&id).to_owned();
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    match ids.as_slice() {
        [id] if !id.is_empty() && !id.contains(['$', '%', '`']) => Some(id.clone()),
        _ => None,
    }
}

/// The text up to the closing quote, with each '\'' read as a quote; none if it never closes.
fn single_quoted(text: &str) -> Option<String> {
    let mut word = String::new();
    let mut rest = text;
    loop {
        let end = rest.find('\'')?;
        word.push_str(&rest[..end]);
        match rest[end..].strip_prefix("'\\''") {
            Some(more) => {
                word.push('\'');
                rest = more;
            }
            None => return Some(word),
        }
    }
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
        return Some(Session {
            id: format!("t3:{thread}"),
            name: format!("T3 Code thread ({thread})"),
            wake,
        });
    }
    if let Some(id) = var("CLAUDE_CODE_SESSION_ID") {
        return Some(Session {
            id: format!("claude-code:{id}"),
            name: format!("Claude Code session ({id})"),
            wake: None,
        });
    }
    var("CODEX_THREAD_ID").map(|id| Session {
        id: format!("codex:{id}"),
        name: format!("Codex thread ({id})"),
        wake: None,
    })
}
