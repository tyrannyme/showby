// Default wakes: a command an ask from a project, or one lane, carries without --wake when it is
// made outside a session Showby can wake by itself. They live on this machine, in
// default-wakes.json, like every wake command.
use crate::{Args, Exit, Result, Value, config, js_trim, json, output, pair, text};
use std::path::PathBuf;

fn file() -> PathBuf {
    config::home().join("default-wakes.json")
}

/// "<project>" or "<project>/<lane>" → command.
fn read() -> Value {
    config::load(&file()).unwrap_or_else(|| json!({}))
}

/// The wake an ask carries when it names none: SHOWBY_WAKE, then the session it was made in,
/// then its lane's default, then its project's. Returns the command, where it came from, and
/// whether it is the session's own doorbell.
pub fn default_for(
    at: &Value,
    session: Option<&super::Session>,
) -> Option<(String, String, bool)> {
    if let Some(command) = config::var("SHOWBY_WAKE") {
        return Some((command, "SHOWBY_WAKE".into(), false));
    }
    if let Some(session) = session
        && let Some(wake) = &session.wake
    {
        return Some((wake.clone(), format!("this {}", session.name), true));
    }
    let defaults = read();
    for key in [pair(at), text(&at["project"]).to_owned()] {
        let command = text(&defaults[&key]);
        if !command.is_empty() {
            return Some((command.into(), format!("the default for {key}"), false));
        }
    }
    None
}

const OUTSIDE: &str = "A default applies only to asks made outside a T3 Code thread (a script, a terminal); an ask made in one wakes that thread.";

pub fn run(args: &Args) -> Result {
    let mut defaults = read();
    let words = &args.words;
    let action = words.first().map(String::as_str);
    let Some(action) = action else {
        if args.has("json") {
            return output(&defaults);
        }
        let mut keys: Vec<&String> = defaults
            .as_object()
            .map(|o| o.keys().collect())
            .unwrap_or_default();
        keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        if keys.is_empty() {
            println!("no default wakes; set one with: showby wake set \"<command>\"");
        }
        let any = !keys.is_empty();
        for key in keys {
            println!("{key}: {}", text(&defaults[key]));
        }
        if any {
            println!("{OUTSIDE}");
        }
        return Ok(());
    };
    // Only --lane names a lane: a default for the checkout's branch would rarely be meant.
    let project = config::project(args)?;
    let lane = js_trim(args.get("lane").unwrap_or_default());
    let key = if lane.is_empty() {
        project.clone()
    } else {
        format!("{project}/{lane}")
    };
    let scope = if key == project {
        format!("asks from project {project}")
    } else {
        format!("asks from lane {key}")
    };
    let command = words.get(1);
    if !defaults.is_object() {
        defaults = json!({});
    }
    let map = defaults.as_object_mut().unwrap();
    if action == "set"
        && let Some(command) = command.filter(|c| !js_trim(c).is_empty())
        && words.len() == 2
    {
        map.insert(key, json!(command));
        config::save(&file(), &defaults)?;
        println!(
            "{scope} now wake: {command}\n  --wake on an ask still wins, and --no-wake asks without one.\n  {OUTSIDE}"
        );
        if thread_send(command) {
            println!(
                "This wakes one T3 Code thread. An ask made in a T3 Code thread wakes that thread instead, so asks from other threads no longer use this default, and nothing needs to pass their answers on."
            );
        }
        return Ok(());
    }
    if action == "clear" && command.is_none() {
        if map.shift_remove(&key).is_none() {
            println!("{key} has no default wake");
            return Ok(());
        }
        config::save(&file(), &defaults)?;
        println!("{scope} have no default wake now. An ask made in a T3 Code thread still wakes that thread, and --wake names a wake for any ask.");
        return Ok(());
    }
    Err(Exit::error(
        r#"showby wake takes set "<command>" or clear, such as: showby wake set "./after-review.sh" --project my-game"#,
    ))
}

/// Whether the command says `thread send` as words, as the reference's /\bthread send\b/ finds.
fn thread_send(command: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    command.match_indices("thread send").any(|(i, m)| {
        !word(command[..i].chars().next_back()) && !word(command[i + m.len()..].chars().next())
    })
}
