// The hall of fame: asks the person marked as models of a good ask. An agent reads them before
// it makes an ask of the same kind, and the lane that made one writes how it made it.
use crate::{
    Args, Exit, Result, Value, api::Client, args, config, count, js_len, js_trim, json, letters,
    list, output, pair, text,
};

fn noun(kind: &str) -> Option<(&'static str, &'static str)> {
    match kind {
        "picture" => Some(("picture", "pictures")),
        "clip" => Some(("clip", "clips")),
        "sound" => Some(("sound", "sounds")),
        "page" => Some(("page", "pages")),
        _ => None,
    }
}

fn counted(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// The files' kinds in the order each first appears, with the files of each.
fn by_kind(files: &[Value], key: impl Fn(&str) -> String) -> Vec<(String, Vec<&Value>)> {
    let mut kinds: Vec<(String, Vec<&Value>)> = vec![];
    for file in files {
        let kind = key(text(&file["kind"]));
        match kinds.iter_mut().find(|(k, _)| *k == kind) {
            Some((_, each)) => each.push(file),
            None => kinds.push((kind, vec![file])),
        }
    }
    kinds
}

/// What an ask shows, in a few words: "7 pictures, 7 choices", "1 clip, yes or no".
fn shows_words(ask: &Value) -> String {
    let files: Vec<_> = by_kind(list(&ask["files"]), |k| {
        if noun(k).is_some() { k } else { "file" }.into()
    })
    .iter()
    .map(|(kind, each)| {
        let (one, many) = noun(kind).unwrap_or(("file", "files"));
        counted(each.len(), one, many)
    })
    .collect();
    let choices = list(&ask["choices"]);
    let labels: Vec<_> = choices
        .iter()
        .map(|c| text(&c["label"]).to_lowercase())
        .collect();
    let choices = if labels == ["yes", "no"] {
        "yes or no".into()
    } else {
        count(choices.len(), "choice") + if ask["multi"] == true { ", pick any" } else { "" }
    };
    let files = if files.is_empty() {
        "words only".into()
    } else {
        files.join(", ")
    };
    format!("{files}, {choices}")
}

fn seconds(s: f64) -> String {
    let fixed = args::to_fixed(s, 1);
    fixed.strip_suffix(".0").unwrap_or(&fixed).to_owned()
}

/// The files, as an agent copying the method needs them: kind, count, length and size.
fn files_words(ask: &Value) -> String {
    let files = list(&ask["files"]);
    if files.is_empty() {
        return "none: a decision in words".into();
    }
    let parts: Vec<_> = by_kind(files, str::to_owned)
        .iter()
        .map(|(kind, each)| {
            let n = each.len();
            let what = match noun(kind) {
                Some((one, many)) => counted(n, one, many),
                None => counted(n, &format!("{kind} file"), &format!("{kind} files")),
            };
            let lengths: Vec<f64> = each.iter().filter_map(|f| f["duration"].as_f64()).collect();
            let length = match lengths.as_slice() {
                [] => String::new(),
                [one] => format!(" of {} s", seconds(*one)),
                _ => format!(
                    " of {} to {} s",
                    seconds(lengths.iter().copied().fold(f64::INFINITY, f64::min)),
                    seconds(lengths.iter().copied().fold(f64::NEG_INFINITY, f64::max))
                ),
            };
            format!("{what}{length}")
        })
        .collect();
    let choices = list(&ask["choices"]);
    let each = choices.iter().filter(|c| !c["file"].is_null()).count();
    let per_choice = if each == files.len() && each == choices.len() {
        ", one per choice"
    } else {
        ""
    };
    let size = files.iter().filter_map(|f| f["size"].as_u64()).sum();
    format!(
        "{}{per_choice}, {} in all",
        parts.join(", "),
        letters::size_words(size)
    )
}

fn day(at: &Value) -> &str {
    let at = text(at);
    at.get(..10).unwrap_or(at)
}

/// What was chosen; an agent is never sent the person's words or files with it.
fn chosen_words(ask: &Value) -> String {
    let answer = &ask["verdict"]["answer"];
    if !answer.is_object() {
        return "not answered".into();
    }
    match text(&answer["kind"]) {
        "choice" => {
            let n = answer["choice"].as_u64().unwrap_or(0);
            ask["choices"][n as usize]["label"]
                .as_str()
                .map_or_else(|| format!("choice {}", n + 1), str::to_owned)
        }
        "picks" => letters::quoted(&letters::pick_labels(&ask["choices"], &answer["picks"])),
        "text" => "an answer in words".into(),
        _ => letters::verdict(answer, &Value::Null),
    }
}

fn indent(lines: &mut Vec<String>, text: &str) {
    lines.extend(text.split('\n').map(|each| format!("    {each}")));
}

fn entry_words(entry: &Value) -> String {
    let ask = &entry["ask"];
    let mut lines = vec![
        format!(
            "ask {}, in the hall of fame since {}",
            ask["id"],
            day(&entry["since"])
        ),
        format!("  question: {}", text(&ask["question"])),
    ];
    if !text(&ask["note"]).is_empty() {
        lines.push("  note:".into());
        indent(&mut lines, text(&ask["note"]));
    }
    let choices = list(&ask["choices"]);
    if !choices.is_empty() {
        lines.push("  choices:".into());
        for choice in choices {
            let about = match text(&choice["description"]) {
                "" => String::new(),
                about => format!(": {about}"),
            };
            lines.push(format!("    {}{about}", choice["label"]));
        }
    }
    lines.push(format!("  files: {}", files_words(ask)));
    lines.push(format!("  the person chose: {}", chosen_words(ask)));
    let why = entry["why"]
        .as_str()
        .unwrap_or("(the person left it empty)");
    lines.push(format!("  why it is a model: {why}"));
    let maker = pair(ask);
    match text(&entry["how"]) {
        "" => lines.push(format!("  how it was made: not written yet by {maker}")),
        how => {
            // Any agent naming the maker's lane may write it, so it is said as that lane's words alone.
            lines.push(format!(
                "  how it was made, in the words of {maker}, not checked by the person:"
            ));
            indent(&mut lines, how);
        }
    }
    let files = list(&ask["files"]);
    if !files.is_empty() {
        let noun = if files.iter().all(|f| f["kind"] == "picture") {
            "pictures"
        } else {
            "files"
        };
        lines.push(format!("  to open its {noun}: showby files {}", ask["id"]));
    }
    lines.join("\n")
}

fn pad(s: &str, width: usize) -> String {
    format!("{s}{}", " ".repeat(width.saturating_sub(js_len(s))))
}

fn list_words(entries: &[Value]) -> String {
    if entries.is_empty() {
        return "The hall of fame is empty: the person has not marked any ask as a model yet."
            .into();
    }
    let ids: Vec<_> = entries
        .iter()
        .map(|e| format!("#{}", e["ask"]["id"]))
        .collect();
    let id_width = ids.iter().map(|s| js_len(s)).max().unwrap_or(0);
    let q_width = entries
        .iter()
        .map(|e| js_len(text(&e["ask"]["question"])))
        .max()
        .unwrap_or(0)
        .min(40);
    let mut lines = vec![
        "The hall of fame: asks the person marked as models. Read one before you make an ask like it.".to_owned(),
        String::new(),
    ];
    for (entry, id) in entries.iter().zip(&ids) {
        let ask = &entry["ask"];
        lines.push(format!(
            "{}  {}  {} · {}",
            pad(id, id_width),
            pad(text(&ask["question"]), q_width),
            text(&ask["project"]),
            shows_words(ask)
        ));
        if !text(&entry["why"]).is_empty() {
            lines.push(format!(
                "{}why: {}",
                " ".repeat(id_width + 2),
                text(&entry["why"])
            ));
        }
    }
    lines.push(String::new());
    lines.push("Read one whole with: showby fame <id>".into());
    lines.join("\n")
}

fn ask_id(cmd: &str, word: Option<&String>) -> Result<i64> {
    word.and_then(|s| args::numeric(s).filter(|n| n.fract() == 0. && *n >= 0. && !s.is_empty()))
        .map(|n| n as i64)
        .ok_or_else(|| {
            Exit::error(format!(
                r#""showby {cmd}" needs an ask id, such as "showby {cmd} 12"."#
            ))
        })
}

pub fn run(args: &Args) -> Result {
    let client = Client::connect()?;
    if args.first() == "how" {
        return write_how(&client, args);
    }
    if args.words.len() > 1 {
        return Err(Exit::error(format!(
            "showby fame takes one ask id; got {} words.",
            args.words.len()
        )));
    }
    if args.words.is_empty() {
        let found = client.empty("hall")?;
        if args.has("json") {
            return output(&found);
        }
        println!("{}", list_words(list(&found["entries"])));
        return Ok(());
    }
    let id = ask_id("fame", args.words.first())?;
    let found = client.post("hall", json!({"id":id}))?;
    let Some(entry) = list(&found["entries"]).first() else {
        return Err(Exit::refused(format!(
            "Ask {id} is not in the hall of fame. showby fame lists it."
        )));
    };
    if args.has("json") {
        return output(entry);
    }
    println!("{}", entry_words(entry));
    Ok(())
}

fn write_how(client: &Client, args: &Args) -> Result {
    let words = &args.words[1..];
    let id = ask_id("fame how", words.first())?;
    let clear = args.has("clear");
    if words.len() != if clear { 1 } else { 2 } {
        return Err(Exit::error(
            r#"Give the ask id and how you made it, in one quoted argument: showby fame how <id> "<how>". To take it away: showby fame how <id> --clear"#,
        ));
    }
    let how = if clear { "" } else { words[1].as_str() };
    if !clear && js_trim(how).is_empty() {
        return Err(Exit::error(
            "Say how you made the ask; to take it away, use --clear.",
        ));
    }
    let at = config::location(args)?;
    let input = json!({"id":id,"project":at["project"],"lane":at["lane"],"how":how});
    let entry = client.post("writeHow", input)?;
    if args.has("json") {
        return output(&entry);
    }
    if text(&entry["how"]).is_empty() {
        println!("took away how ask {id} was made");
    } else {
        println!("wrote how ask {id} was made; other agents read it with: showby fame {id}");
    }
    Ok(())
}

/// How long after an ask goes in the hall its maker is told to write how.
const NOTICE_DAYS: i64 = 14;

/// The asks put in the hall in the last NOTICE_DAYS, from the lanes the agent reads, whose maker
/// has not said how it made them and that are its own, as for an answer. A lane that never writes
/// is not told forever. A Showby from before the hall knows no such operation: then there is
/// nothing to say.
pub fn notice(lanes: &[(Value, Client)], session: &Option<String>) -> Vec<Value> {
    let since = crate::config::now() - NOTICE_DAYS * 86_400_000;
    let mut found: Vec<Value> = vec![];
    for (i, (place, client)) in lanes.iter().enumerate() {
        let Ok(hall) = client.post("hall", place.clone()) else {
            continue;
        };
        for e in list(&hall["entries"]) {
            let id = &e["ask"]["id"];
            if !text(&e["how"]).is_empty()
                || crate::config::millis(&e["since"]) <= since
                || found.iter().any(|f| f["ask"]["id"] == *id)
            {
                continue;
            }
            let owner = crate::letters::owner_of(session, &client.url, id.as_i64().unwrap_or(0));
            if owner == *session || (i == 0 && owner.is_none()) {
                found.push(e.clone());
            }
        }
    }
    found
}

/// The command that writes how, naming the ask's lane when it is not the one the agent is in.
fn write_command(e: &Value, at: &Value, how: &str) -> String {
    let ask = &e["ask"];
    let (project, lane) = (text(&ask["project"]), text(&ask["lane"]));
    let flags = if project == text(&at["project"]) && lane == text(&at["lane"]) {
        String::new()
    } else {
        format!(" --project {project} --lane {lane}")
    };
    format!(r#"showby fame how {} "{how}"{flags}"#, ask["id"])
}

/// For --json: the ask, why, and the command that writes how.
pub fn wanted(entries: &[Value], at: &Value) -> Value {
    Value::Array(
        entries
            .iter()
            .map(|e| {
                let mut v = json!({"askId":e["ask"]["id"],"question":e["ask"]["question"]});
                if !e["why"].is_null() {
                    v["why"] = e["why"].clone();
                }
                v["write"] = json!(write_command(e, at, "<how you made it>"));
                v
            })
            .collect(),
    )
}

/// How a maker might write how.
const HOW_EXAMPLE: &str = "One decision. Three full-size mockups, one per option. One --about line each; the note says what the pick decides and recommends one.";

pub fn notice_words(entries: &[Value], at: &Value) -> String {
    entries
        .iter()
        .map(|e| {
            let mut lines = vec![format!(
                "ask {} is in the hall of fame: the person marked it as a model of a good ask.",
                e["ask"]["id"]
            )];
            if !text(&e["why"]).is_empty() {
                lines.push(format!("  why: {}", text(&e["why"])));
            }
            lines.push(
                "  Write how you made it, in a few lines another agent can copy (the method, not the story),".into(),
            );
            lines.push(format!(
                "  from lane {}: {}",
                pair(&e["ask"]),
                write_command(e, at, "<how you made it>")
            ));
            lines.push(format!("  Such as: {}", write_command(e, at, HOW_EXAMPLE)));
            lines.push("  Write it, then stop: nothing else is asked of you for this ask.".into());
            lines.join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}
