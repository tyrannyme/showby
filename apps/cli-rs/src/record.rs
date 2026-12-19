use crate::{
    Args, Exit, Result, Value, api::Client, ask, config, count, json, letters, list, output, pair,
    text,
};
use std::{
    collections::HashSet,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};
use unicode_normalization::UnicodeNormalization;
use ureq::Body;

pub fn state(a: &Value) -> String {
    let id = &a["id"];
    let state = text(&a["state"]);
    if a["kind"] == "fyi" {
        return match state {
            "unseen" => format!("fyi {id} is posted; the person has not seen it yet"),
            "seen" => format!("fyi {id} was seen by the person"),
            _ => format!("fyi {id} is {state}"),
        };
    }
    if state == "held" {
        return format!("ask {id} is held for a second look before the person sees it");
    }
    let quick = a["kind"] == "quick";
    let mut line = format!(
        "{} {id} is {state}",
        if quick { "quick ask" } else { "ask" }
    );
    let place = match text(&a["place"]) {
        "" => return line,
        "window" if quick => "on the person's quick page".into(),
        "window" => "in front of the person now".into(),
        "queued" => "waiting for room in the window".into(),
        "snoozed" => format!(
            "put back until {}{}",
            a["snoozedUntil"].as_str().unwrap_or("later"),
            match text(&a["snoozedBy"]) {
                "agent" => " by an agent",
                "person" => " by the person",
                _ => "",
            }
        ),
        "paused" => format!(
            "waiting while project {} is paused or another project has the focus",
            text(&a["project"])
        ),
        other => other.to_owned(),
    };
    line.push_str(&format!(", {place}"));
    line
}

pub fn labels(a: &Value) -> String {
    let list = list(&a["choices"])
        .iter()
        .map(|c| match text(&c["description"]) {
            "" => c["label"].to_string(),
            about => format!("{} ({about})", c["label"]),
        })
        .collect::<Vec<_>>()
        .join(", ");
    if a["multi"] == true {
        format!("{list}; the person may pick several")
    } else {
        list
    }
}

/// Every ask of the lane in one state, page by page.
fn all(client: &Client, at: &Value, state: &str) -> Result<Vec<Value>> {
    let mut query = at.clone();
    query["state"] = json!(state);
    query["limit"] = json!(200);
    let mut asks = vec![];
    loop {
        let page = client.post("listAsks", query.clone())?;
        asks.extend(list(&page["asks"]).iter().cloned());
        let Some(next) = page["next"].as_i64().filter(|&id| id != 0) else {
            return Ok(asks);
        };
        if query["before"].as_i64().is_some_and(|old| old <= next) {
            return Err(Exit::error("Showby repeated a page of asks."));
        }
        query["before"] = json!(next);
    }
}

fn status(args: &Args) -> Result {
    let at = config::location(args)?;
    let name = pair(&at);
    let client = Client::connect()?;
    // Only the asks that are still waiting, by state, so the lane's history is never read.
    let open = match all(&client, &at, "open") {
        // An ask-only token may read its answers but not list asks.
        Err(err) if err.kind == "forbidden" && err.message.contains("watch") => {
            let n = list(&client.post("inbox", at)?["letters"]).len();
            let unread = if n == 0 {
                String::new()
            } else {
                format!(
                    "\n{} for lane {name} not read yet; showby answers prints {}.",
                    count(n, "answer"),
                    if n == 1 { "it" } else { "them" }
                )
            };
            return Err(Exit::refused(format!(
                "This token may ask and read answers, but showby status also needs the \"watch\" scope to list asks.{unread}\nTo use showby status, ask for a token made with --scope ask --scope watch."
            )));
        }
        other => other?,
    };
    let held = all(&client, &at, "held")?;
    let unseen = all(&client, &at, "unseen")?.len();
    // Oldest first.
    let mut waiting = [open, held].concat();
    waiting.sort_by_key(|a| a["id"].as_i64().unwrap_or(0));
    let (session, lanes) = letters::reading(&client, &at);
    let fame = crate::fame::notice(&lanes, &session);
    if args.has("json") {
        let mut summary = at;
        summary["asks"] = Value::Array(waiting);
        summary["unseenFyis"] = json!(unseen);
        if !fame.is_empty() {
            summary["hallOfFame"] = crate::fame::wanted(&fame, &summary);
        }
        return output(&summary);
    }
    if waiting.is_empty() {
        println!("no unanswered asks in lane {name}");
    } else {
        println!(
            "lane {name} has {}:",
            count(waiting.len(), "unanswered ask")
        );
        for a in waiting {
            println!("  {}: {}", state(&a), text(&a["question"]));
        }
    }
    if unseen > 0 {
        println!("{} not seen by the person yet", count(unseen, "fyi"));
    }
    if !fame.is_empty() {
        println!("\n{}", crate::fame::notice_words(&fame, &at));
    }
    Ok(())
}

fn prefix(file: &Value) -> String {
    let label = text(&file["label"]);
    if label.is_empty() {
        String::new()
    } else {
        format!("{label}: ")
    }
}

fn show(detail: &Value) {
    let a = &detail["ask"];
    let title = if a["kind"] == "fyi" {
        "line"
    } else {
        "question"
    };
    println!(
        "{}\n  lane: {}\n  {title}: {}",
        state(a),
        pair(a),
        text(&a["question"])
    );
    for key in ["thing", "note"] {
        if !text(&a[key]).is_empty() {
            println!("  {key}: {}", text(&a[key]));
        }
    }
    if !list(&a["choices"]).is_empty() {
        println!("  choices: {}", labels(a));
    }
    for f in list(&a["files"]) {
        // The length, never the price: a clip's price adds a few seconds for looking at it.
        let length = f["duration"].as_f64().map_or(String::new(), |d| {
            let s = crate::args::to_fixed(d, 3);
            format!(", {} s", s.trim_end_matches('0').trim_end_matches('.'))
        });
        println!(
            "  file {}: {}{} ({}{length})",
            f["index"],
            prefix(f),
            text(&f["name"]),
            text(&f["kind"]),
        );
    }
    for (key, label) in [("replaces", "replaces"), ("replacedBy", "replaced by")] {
        if !a[key].is_null() {
            println!("  {label}: ask {}", a[key]);
        }
    }
    if let Some(reason) = a["returnReason"].as_str() {
        println!("  returned: {reason}");
    }
    if let Some(answer) = a["verdict"].get("answer") {
        let picked = letters::pick_labels(&a["choices"], &answer["picks"]);
        let label = if answer["kind"] == "picks" {
            &picked
        } else {
            &a["choices"][answer["choice"].as_u64().unwrap_or(0) as usize]["label"]
        };
        // A line written beside a choice is part of the answer: on the same line, so it is never missed.
        let kind = answer["kind"].as_str().unwrap_or("");
        let line = match answer["text"].as_str() {
            Some(t) if !t.is_empty() && kind != "text" && kind != "not_now" => {
                format!(", and wrote: {}", answer["text"])
            }
            _ => String::new(),
        };
        println!("  verdict: {}{line}", letters::verdict(answer, label));
        for (index, file) in letters::attached_files(answer).iter().enumerate() {
            println!("  attached {index}: {}", letters::attached(file));
        }
        for line in letters::view_lines(&a["verdict"]["views"]) {
            println!("{line}");
        }
    }
    let takes = list(&detail["takes"]);
    if takes.len() > 1 {
        println!(
            "  takes: {}",
            takes
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join(" → ")
        );
    }
    println!("  history:");
    for entry in list(&detail["history"]) {
        println!(
            "    {}  {}",
            text(&entry["at"]),
            history_words(&entry["type"], &entry["data"])
        );
    }
    let attached = !letters::attached_files(&a["verdict"]["answer"]).is_empty();
    if !list(&a["files"]).is_empty() || attached {
        let what = if attached {
            "files sent and attached"
        } else {
            "files sent"
        };
        println!("  to open the exact {what}: showby files {}", a["id"]);
    }
}

/// Sharing in the record, in words that name no friend and show no view.
fn history_words(kind: &Value, data: &Value) -> String {
    let until = data["until"]
        .as_str()
        .map_or(String::new(), |until| format!(" until {until}"));
    let by = text(&data["by"]);
    String::from(match text(kind) {
        "ask.snoozed" if by == "agent" => return format!("put back by an agent{until}"),
        "ask.snoozed" => return format!("put back by the person{until}"),
        "ask.unsnoozed" if by == "agent" => "brought back by an agent",
        "ask.unsnoozed" if by == "person" => "brought back by the person",
        "ask.unsnoozed" => "came back by itself",
        "ask.shared" => "the person asked a friend for their view",
        "ask.unshared" => "a friend's link ended",
        "ask.opinion" => "a friend gave their view",
        "ask.opinion_removed" => "a friend took back their view",
        "hall.changed" => match text(&data["change"]) {
            "in" => "put in the hall of fame",
            "why" => "why it is a model changed",
            "out" => "taken out of the hall of fame",
            "how" => "how it was made, written by its lane",
            "how cleared" => "how it was made, cleared",
            _ => "hall of fame changed",
        },
        other => other,
    })
}

fn names(files: &[&str]) -> Vec<String> {
    let mut safe: Vec<String> = files
        .iter()
        .map(|name| {
            let s = name.replace(['/', '\\'], "_");
            if s.is_empty() {
                "file".into()
            } else if s.starts_with('.') {
                format!("_{}", s.trim_start_matches('.'))
            } else {
                s
            }
        })
        .collect();
    let key = |s: &str| s.nfc().collect::<String>().to_lowercase();
    let mut used = HashSet::new();
    let mut duplicates = HashSet::new();
    for name in &safe {
        if !used.insert(key(name)) {
            duplicates.insert(key(name));
        }
    }
    for (index, name) in safe.iter_mut().enumerate() {
        if duplicates.contains(&key(name)) {
            while used.contains(&key(name)) {
                *name = format!("{index}-{name}");
            }
            used.insert(key(name));
        }
    }
    safe
}

fn same_bytes(path: &Path, blob: &Value) -> bool {
    File::open(path)
        .ok()
        .and_then(|mut file| ask::sha256(&mut file).ok())
        .is_some_and(|sha| sha == *blob)
}

/// Saves files exactly as they were sent into `dir`, under their names, and says where. A file
/// already there with the same bytes is kept; a different one is never replaced without `force`.
pub fn save_exact(
    dir: &Path,
    files: &[&Value],
    read: impl Fn(usize) -> Result<Body>,
    force: bool,
    from: &str,
) -> Result<Vec<PathBuf>> {
    let names = names(&files.iter().map(|f| text(&f["name"])).collect::<Vec<_>>());
    let mut paths = vec![];
    let mut jobs = vec![];
    for (i, f) in files.iter().enumerate() {
        let path = dir.join(&names[i]);
        if path.parent() != Some(dir) {
            return Err(Exit::error("Showby returned an invalid file name."));
        }
        if !force && path.exists() {
            if !same_bytes(&path, &f["blob"]) {
                return Err(Exit::refused(format!(
                    "{} already exists and differs from {from}, so nothing was saved. Choose an empty folder with --out, or add --force to replace it.",
                    path.display()
                )));
            }
        } else {
            jobs.push((i, path.clone(), &f["blob"]));
        }
        paths.push(path);
    }
    fs::create_dir_all(dir)?;
    for (i, path, blob) in jobs {
        let mut body = read(i)?;
        let mut out = if force {
            File::create(&path)?
        } else {
            match File::create_new(&path) {
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                    if same_bytes(&path, blob) {
                        continue;
                    }
                    return Err(Exit::refused(format!(
                        "{} appeared during the download and was left untouched. Choose an empty folder with --out, or add --force to replace it.",
                        path.display()
                    )));
                }
                other => other?,
            }
        };
        io::copy(&mut body.as_reader(), &mut out)?;
    }
    Ok(paths)
}

fn files(client: &Client, args: &Args, a: &Value) -> Result {
    let id = a["id"]
        .as_i64()
        .ok_or_else(|| Exit::error("Showby returned an invalid ask."))?;
    let files = list(&a["files"]);
    let attached = !letters::attached_files(&a["verdict"]["answer"]).is_empty();
    if files.is_empty() && !attached {
        return Err(Exit::refused(format!(
            "Ask {id} has no files; its words are all there is."
        )));
    }
    let dir = args
        .get("out")
        .filter(|s| !s.is_empty())
        .map(config::absolute)
        .unwrap_or_else(|| config::home().join("files").join(id.to_string()));
    let each: Vec<_> = files.iter().collect();
    let paths = save_exact(
        &dir,
        &each,
        |i| {
            let index = files[i]["index"].as_u64().unwrap_or(u64::MAX) as usize;
            client.download(id, index)
        },
        args.has("force"),
        &format!("the file ask {id} sent"),
    )?;
    let saved: Vec<_> = files
        .iter()
        .zip(paths)
        .map(|(f, path)| json!({"index":f["index"],"path":path,"blob":f["blob"],"kind":f["kind"]}))
        .collect();
    let answer = save_attachments(client, id, &a["verdict"], Some(dir.join("answer")));
    let all_saved = answer.iter().all(|f| !text(&f["path"]).is_empty());
    if args.has("json") {
        let mut v = json!({"ask":id,"dir":dir,"files":saved});
        if attached {
            v["attachments"] = json!(answer);
        }
        output(&v)?;
    } else {
        if !saved.is_empty() {
            println!("saved {} of ask {id} as sent:", count(saved.len(), "file"));
            for (f, s) in files.iter().zip(saved) {
                println!("  {}{}", prefix(f), text(&s["path"]));
            }
        }
        if attached {
            println!(
                "saved {} attached to the answer:",
                count(answer.len(), "file")
            );
            for f in &answer {
                match text(&f["path"]) {
                    "" => println!("  {}, not saved: {}", text(&f["name"]), text(&f["problem"])),
                    path => println!("  {path}"),
                }
            }
        }
    }
    if all_saved {
        Ok(())
    } else {
        Err(Exit::error(""))
    }
}

/// Saves the files the person attached to an answer, by default under the state folder beside
/// the ask's own files. A file already there with the same bytes is kept. Each that cannot be
/// saved says why, and the rest are still saved.
pub fn save_attachments(
    client: &Client,
    ask: i64,
    verdict: &Value,
    dir: Option<std::path::PathBuf>,
) -> Vec<Value> {
    let files = letters::attached_files(&verdict["answer"]);
    let Some(verdict_id) = verdict["id"].as_i64().filter(|_| !files.is_empty()) else {
        return vec![];
    };
    let dir = dir.unwrap_or_else(|| {
        config::home()
            .join("files")
            .join(ask.to_string())
            .join("answer")
    });
    let names = names(&files.iter().map(|f| text(&f["name"])).collect::<Vec<_>>());
    files
        .iter()
        .enumerate()
        .map(|(index, file)| {
            let mut facts = json!({"index":index,"name":file["name"]});
            for key in ["kind", "size"] {
                if !file[key].is_null() {
                    facts[key] = file[key].clone();
                }
            }
            let path = dir.join(&names[index]);
            let done = if same_bytes(&path, &file["blob"]) {
                Ok(())
            } else {
                fs::create_dir_all(&dir)
                    .map_err(|e| e.to_string())
                    .and_then(|()| {
                        client
                            .download_answer(verdict_id, index)
                            .map_err(|e| e.server_message.unwrap_or(e.message))
                    })
                    .and_then(|mut body| {
                        let mut out = File::create(&path).map_err(|e| e.to_string())?;
                        io::copy(&mut body.as_reader(), &mut out).map_err(|e| e.to_string())?;
                        Ok(())
                    })
            };
            match done {
                Ok(()) => facts["path"] = json!(path),
                Err(problem) => facts["problem"] = json!(problem),
            }
            facts
        })
        .collect()
}

fn held(args: &Args) -> Result {
    let client = Client::connect()?;
    let asks = client.empty("held")?;
    let settings = client.empty("getSettings").unwrap_or_default();
    let patterns = &settings["heldLanes"];
    let wakes = crate::wake::holds_for(&client.url);
    if args.has("json") {
        let mut v = json!({});
        if patterns.is_array() {
            v["heldLanes"] = patterns.clone();
        }
        v["holdWakes"] = json!(wakes);
        v["asks"] = asks["asks"].clone();
        return output(&v);
    }
    if let Some(lanes) = patterns.as_array() {
        if lanes.is_empty() {
            println!("no lanes are held; hold a project's lanes with: showby hold \"intern/*\"");
        } else {
            println!(
                "held lanes: {}",
                lanes.iter().map(text).collect::<Vec<_>>().join(", ")
            );
        }
    }
    for hold in &wakes {
        println!(
            "  \"{}\" wakes: {}",
            text(&hold["pattern"]),
            text(&hold["command"])
        );
    }
    if list(&asks["asks"]).is_empty() {
        println!("nothing is waiting for a second look");
    }
    for ask in list(&asks["asks"]) {
        println!("{}", row(ask));
    }
    Ok(())
}

/// One ask on a line: id, state and place, lane and question.
pub fn row(ask: &Value) -> String {
    let place = ask["place"]
        .as_str()
        .map_or(String::new(), |p| format!(" {p}"));
    let kind = if ask["kind"] == "fyi" { "fyi " } else { "" };
    format!(
        "{:>5}  {kind}{}{place}  {}  {}",
        ask["id"].to_string(),
        text(&ask["state"]),
        pair(ask),
        text(&ask["question"])
    )
}

pub fn run(cmd: &str, args: &Args) -> Result {
    match cmd {
        "status" => return status(args),
        "held" => return held(args),
        _ => (),
    }
    let id = args.id(cmd)?;
    let mut input = json!({"id":id});
    if let Some(q) = args.get("question") {
        input["question"] = json!(q);
    }
    if cmd == "return" {
        let Some(reason) = args.get("reason").filter(|v| !v.trim().is_empty()) else {
            return Err(Exit::error(
                r#"showby return needs --reason, such as: showby return 12 --reason "Too dark""#,
            ));
        };
        input["reason"] = json!(reason);
    }
    let client = Client::connect()?;
    let result = match client.post(
        if matches!(cmd, "show" | "files") {
            "getAsk"
        } else {
            cmd
        },
        input,
    ) {
        // A token that may not read the record may still open the files of an ask in the hall.
        Err(err) if cmd == "files" && err.kind == "forbidden" => {
            let found = client.post("hall", json!({"id":id})).unwrap_or_default();
            match list(&found["entries"]).first() {
                Some(entry) => json!({"ask":entry["ask"]}),
                None => return Err(err),
            }
        }
        other => other?,
    };
    match cmd {
        "show" if args.has("json") => return output(&result),
        "show" => show(&result),
        "files" => return files(&client, args, &result["ask"]),
        "release" => println!("released: {}", state(&result)),
        "return" => println!("returned ask {} to lane {}", result["id"], pair(&result)),
        "withdraw" => println!(
            "withdrew {} {} from lane {}",
            if result["kind"] == "fyi" {
                "fyi"
            } else {
                "ask"
            },
            result["id"],
            pair(&result)
        ),
        _ => unreachable!(),
    }
    Ok(())
}
