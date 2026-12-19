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
