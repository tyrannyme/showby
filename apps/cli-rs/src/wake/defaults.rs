// Default wakes: a command every ask from a project, or one lane, carries without --wake. They
// live on this machine, in default-wakes.json, like every wake command.
use crate::{Args, Exit, Result, Value, config, js_trim, json, output, pair, text};
use std::path::PathBuf;

fn file() -> PathBuf {
    config::home().join("default-wakes.json")
}

/// "<project>" or "<project>/<lane>" → command.
fn read() -> Value {
    config::load(&file()).unwrap_or_else(|| json!({}))
}

/// The wake an ask carries when it names none: SHOWBY_WAKE, then its lane's default, then its
/// project's. Returns the command and where it came from.
pub fn default_for(at: &Value) -> Option<(String, String)> {
    if let Some(command) = config::var("SHOWBY_WAKE") {
        return Some((command, "SHOWBY_WAKE".into()));
    }
    let defaults = read();
    for key in [pair(at), text(&at["project"]).to_owned()] {
        let command = text(&defaults[&key]);
        if !command.is_empty() {
            return Some((command.into(), format!("the default for {key}")));
        }
    }
    None
}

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
        for key in keys {
            println!("{key}: {}", text(&defaults[key]));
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
        format!("every ask from project {project}")
    } else {
        format!("every ask from lane {key}")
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
            "{scope} now wakes: {command}\n  --wake on an ask still wins, and --no-wake asks without one."
        );
        return Ok(());
    }
    if action == "clear" && command.is_none() {
        if map.shift_remove(&key).is_none() {
            println!("{key} has no default wake");
            return Ok(());
        }
        config::save(&file(), &defaults)?;
        println!("{scope} no longer wakes anything unless it asks with --wake");
        return Ok(());
    }
    Err(Exit::error(
        r#"showby wake takes set "<command>" or clear, such as: showby wake set "./after-review.sh" --project my-game"#,
    ))
}
