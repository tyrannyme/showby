use crate::{
    Args, Exit, Result, Value, api::Client, args::numeric, config, count, json, list, output, pair,
    record, text, wake,
};
use std::{
    io::{self, Write},
    thread,
    time::{Duration, Instant},
};

/// Labels as an agent reads them: `"Islands", "Rivers"`.
pub fn quoted(labels: &Value) -> String {
    list(labels)
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

/// The labels of the picks, in the order of the choices.
pub fn pick_labels(choices: &Value, picks: &Value) -> Value {
    list(picks)
        .iter()
        .map(|pick| {
            let n = pick.as_u64().unwrap_or(0);
            match choices[n as usize]["label"].as_str() {
                Some(label) => json!(label),
                None => json!(format!("choice {}", n + 1)),
            }
        })
        .collect()
}

/// The verdict in words; `label` is the chosen label, or for several picks, their labels.
pub fn verdict(answer: &Value, label: &Value) -> String {
    match text(&answer["kind"]) {
        "picks" if label.is_array() => format!("chose {}", quoted(label)),
        "picks" => format!("chose {}", quoted(&pick_labels(&Value::Null, &answer["picks"]))),
        "choice" => {
            let fallback = json!(format!(
                "choice {}",
                answer["choice"].as_u64().unwrap_or(0) + 1
            ));
            format!("chose {}", if label.is_null() { &fallback } else { label })
        }
        "none" => "none of these".into(),
        "text" if text(&answer["text"]).is_empty() => format!(
            "answered with {} and no words",
            count(list(&answer["files"]).len(), "file")
        ),
        "text" => format!("answered in words: {}", answer["text"]),
        "custom" => format!(
            "answered with {}: {}",
            text(&answer["control"]),
            answer["value"]
        ),
        "not_now" => "not now".into(),
        _ => "answered".into(),
    }
}

fn summary(letter: &Value) -> String {
    if letter["kind"] == "return" {
        format!(
            "returned by the reviewer: {}",
            letter["reason"].as_str().unwrap_or("no reason given")
        )
    } else {
        let picked = &letter["pickLabels"];
        let label = if picked.is_array() { picked } else { &letter["choiceLabel"] };
        verdict(&letter["verdict"]["answer"], label)
    }
}

/// The files attached to an answer; a "not now" has none.
pub fn attached_files(answer: &Value) -> &[Value] {
    if answer["kind"] == "not_now" {
        &[]
    } else {
        list(&answer["files"])
    }
}

/// A friend's view the person sent with their answer, on a line of its own that starts "friend",
/// so it is never read as the answer: `friend Aris picked "Not yet": "Too dark"`.
fn view_words(view: &Value) -> String {
    let label = text(&view["label"]);
    let pick = match &view["choice"] {
        _ if view["picks"].is_array() => {
            let named = &view["pickLabels"];
            let named = if named.is_array() {
                named.clone()
            } else {
                pick_labels(&Value::Null, &view["picks"])
            };
            format!(" picked {}", quoted(&named))
        }
        Value::Null => String::new(),
        Value::String(s) if s == "none" => " picked none of these".into(),
        choice => {
            let fallback = json!(format!("choice {}", choice.as_f64().unwrap_or(0.) + 1.));
            let name = if view["choiceLabel"].is_null() {
                &fallback
            } else {
                &view["choiceLabel"]
            };
            format!(" picked {name}")
        }
    };
    let words = text(&view["text"]);
    if words.is_empty() {
        return format!("friend {label}{pick}");
    }
    let pick = if pick.is_empty() {
        " said".into()
    } else {
        pick
    };
    format!("friend {label}{pick}: {}", view["text"])
}

/// The views sent with an answer, under a line that says whose they are.
pub fn view_lines(views: &Value) -> Vec<String> {
    let views = list(views);
    if views.is_empty() {
        return vec![];
    }
    let head = "  friends' views the person sent with their answer (not their answer):";
    std::iter::once(head.to_string())
        .chain(views.iter().map(|v| format!("  {}", view_words(v))))
        .collect()
}

/// The person's remarks on choices, one line each naming the choice: input on that choice, picked
/// or not, never the answer: `remark on "Ring": "too thin"`. The label is the letter's, or else
/// the choice's in `choices`.
pub fn remark_lines(remarks: &Value, choices: &Value) -> Vec<String> {
    list(remarks)
        .iter()
        .map(|r| {
            let n = r["choice"].as_u64().unwrap_or(0);
            let label = match r["label"].as_str().or(choices[n as usize]["label"].as_str()) {
                Some(label) => json!(label),
                None => json!(format!("choice {}", n + 1)),
            };
            format!("  remark on {label}: {}", r["text"])
        })
        .collect()
}

/// A file attached to an answer: its name, kind and size.
pub fn attached(file: &Value) -> String {
    let mut facts = vec![];
    if !text(&file["kind"]).is_empty() {
        facts.push(text(&file["kind"]).to_string());
    }
    if let Some(size) = file["size"].as_u64() {
        facts.push(size_words(size));
    }
    format!("{} ({})", text(&file["name"]), facts.join(", "))
}

pub fn size_words(size: u64) -> String {
    if size < 1024 {
        format!("{size} B")
    } else if size < 1024 * 1024 {
        format!("{} KB", (size as f64 / 1024.0).round())
    } else {
        format!("{:.1} MB", size as f64 / 1024.0 / 1024.0)
    }
}

/// The letter, with each file attached to its answer: where it was saved, or how to save it.
fn show(letter: &Value, saved: &[Value]) -> String {
    let mut lines = vec![format!("ask {}: {}", letter["askId"], summary(letter))];
    let answer = &letter["verdict"]["answer"];
    if !matches!(text(&answer["kind"]), "text" | "not_now") && !text(&answer["text"]).is_empty() {
        lines.push(format!("  note: {}", text(&answer["text"])));
    }
    let files = attached_files(answer);
    let mut unsaved = false;
    for (index, file) in files.iter().enumerate() {
        let kept = saved.iter().find(|s| s["index"] == index);
        match kept.map(|s| text(&s["path"])).filter(|p| !p.is_empty()) {
            Some(path) => lines.push(format!("  attached: {path}")),
            None => {
                unsaved = true;
                let why = kept
                    .map(|s| text(&s["problem"]))
                    .filter(|p| !p.is_empty())
                    .map_or(String::new(), |p| format!("; not saved: {p}"));
                lines.push(format!("  attached: {}{why}", attached(file)));
            }
        }
    }
    if unsaved {
        lines.push(format!(
            "  to save the attached files: showby files {}",
            letter["askId"]
        ));
    }
    lines.extend(remark_lines(&letter["remarks"], &Value::Null));
    lines.extend(view_lines(&letter["verdict"]["views"]));
    lines.push(format!("  question: {}", text(&letter["question"])));
    if !text(&letter["thing"]).is_empty() {
        lines.push(format!("  thing: {}", text(&letter["thing"])));
    }
    lines.push(format!(
        "  lane: {}\n  at: {}",
        pair(letter),
        text(&letter["at"])
    ));
    lines.join("\n")
}

/// "ask 7, ask 8", each ask once.
fn ask_names(letters: &[Value]) -> String {
    let mut names: Vec<String> = vec![];
    for letter in letters {
        let name = format!("ask {}", letter["askId"]);
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names.join(", ")
}

/// Prints the letters. `by` gives the client that read each, since a lane may be read with its
/// ask's own token.
fn print(by: &[&Client], args: &Args, letters: &[Value], mut extra: Value) -> Result {
    // Each file attached to an answer is saved first, so the agent reads it from disk.
    let saved: Vec<Vec<Value>> = letters
        .iter()
        .zip(by)
        .map(|(l, client)| {
            record::save_attachments(
                client,
                l["askId"].as_i64().unwrap_or(0),
                &l["verdict"],
                None,
            )
        })
        .collect();
    if args.has("json") {
        let mut letters = letters.to_vec();
        for (letter, kept) in letters.iter_mut().zip(&saved) {
            letter["summary"] = json!(summary(letter));
            if !kept.is_empty() {
                letter["attachments"] = json!(kept);
            }
        }
        extra["letters"] = Value::Array(letters);
        return output(&extra);
    }
    let mut blocks: Vec<String> = letters.iter().zip(&saved).map(|(l, s)| show(l, s)).collect();
    if blocks.len() > 1 {
        let head = format!("{}: {}", count(letters.len(), "answer"), ask_names(letters));
        blocks.insert(0, head);
    }
    if !blocks.is_empty() {
        writeln!(io::stdout().lock(), "{}", blocks.join("\n\n"))?;
    }
    Ok(())
}

/// Ends the output, then acks the letters. The last line names every ask, as the first does for
/// several, so output cut short by `head` or `tail` still says what else there was to read.
fn finish(by: &[&Client], args: &Args, letters: &[Value]) -> Result {
    if !args.has("json") && !letters.is_empty() {
        let names = ask_names(letters);
        let last = if args.has("peek") {
            format!("Still unread: {names}.")
        } else {
            format!("Marked read: {names}. showby show <id> prints one again.")
        };
        writeln!(io::stdout().lock(), "\n{last}")?;
    }
    // A failed write must leave letters in the inbox.
    io::stdout().flush()?;
    if args.has("peek") {
        return Ok(());
    }
    // One ack per client, in the order each first read a letter.
    let mut done: Vec<&Option<String>> = vec![];
    for client in by {
        if done.contains(&&client.token) {
            continue;
        }
        done.push(&client.token);
        let mine: Vec<&Value> = letters
            .iter()
            .zip(by)
            .filter(|(_, c)| c.token == client.token)
            .map(|(l, _)| &l["id"])
            .collect();
        client.post("ack", json!({"ids":mine}))?;
    }
    Ok(())
}

/// The asks held now for this session's second look, by the patterns it holds on this machine.
fn held_for(client: &Client, session: &str) -> Option<Vec<Value>> {
    let patterns = wake::held_by(&client.url, session);
    if patterns.is_empty() {
        return None;
    }
    match client.empty("held") {
        Ok(asks) => Some(
            list(&asks["asks"])
                .iter()
                .filter(|ask| patterns.iter().any(|p| wake::matches(p, &pair(ask))))
                .cloned()
                .collect(),
        ),
        Err(e) => {
            let said = e.server_message.clone().unwrap_or(e.message);
            eprintln!(
                "Could not list the asks held for your second look: {said} showby held lists them with a token that has the \"review\" scope."
            );
            None
        }
    }
}

fn find(client: &Client, id: i64) -> Result<Option<Value>> {
    let ask = match client.follow(id, |_| false) {
        Err(e) if e.kind == "forbidden" => return Ok(None),
        Err(e) if e.kind == "not_found" => {
            return Err(Exit::refused(format!(
                "There is no ask {id} on this Showby. Check the id with showby status, or wait for the lane's next answer with showby wait."
            )));
        }
        other => other?,
    };
    let n = &ask["id"];
    if n != id {
        eprintln!("Ask {id} was replaced by ask {n}, so this waits for ask {n}.");
    }
    if ask["kind"] == "fyi" {
        return Err(Exit::refused(format!(
            "Fyi {n} has nothing to answer, so nothing comes back from it. To get an answer, ask with showby ask."
        )));
    }
    if ask["state"] == "withdrawn" {
        return Err(Exit::refused(format!(
            "Ask {n} was withdrawn, so it will never be answered. Ask again with showby ask if it still matters."
        )));
    }
    Ok(Some(ask))
}

/// Where an agent reads: outside a session, the lane given. In one, that lane and every lane the
/// session reads answers in, each with the token its ask was made with, if that was its own.
pub fn reading(client: &Client, at: &Value) -> (Option<String>, Vec<(Value, Client)>) {
    let session = wake::session().map(|s| s.id);
    let mut lanes = vec![(json!({"project":at["project"],"lane":at["lane"]}), client.clone())];
    for each in session
        .as_deref()
        .map_or(vec![], |me| wake::reader_lanes(&client.url, me))
    {
        let token = each["token"].as_str().map(String::from);
        let own = token.is_some() && token != client.token;
        let place = json!({"project":each["project"],"lane":each["lane"]});
        if !own && lanes.iter().any(|(l, _)| *l == place) {
            continue;
        }
        let reader = if own {
            Client::new(client.url.clone(), token)
        } else {
            client.clone()
        };
        lanes.push((place, reader));
    }
    (session, lanes)
}

/// The session that reads an ask's answer, if one is known and the agent is in a session. In the
/// lane given, an ask whose reader is not known is read as before; elsewhere, only the session's own.
pub fn owner_of(session: &Option<String>, url: &str, id: i64) -> Option<String> {
    session.as_ref().and_then(|_| wake::reader_of(url, id))
}

pub fn read(cmd: &str, args: &Args) -> Result {
    if cmd == "answers" {
        let at = config::location(args)?;
        let client = Client::connect()?;
        let (session, lanes) = reading(&client, &at);
        let (mut mine, mut by, mut left): (Vec<Value>, Vec<&Client>, Vec<Value>) =
            (vec![], vec![], vec![]);
        let mut earlier: Vec<Value> = vec![];
        for (i, (place, reader)) in lanes.iter().enumerate() {
            let inbox = reader.post("inbox", place.clone()).and_then(|mut response| {
                let read = response.get_mut("read").map(Value::take).unwrap_or_default();
                Ok((letters(response)?, read))
            });
            let (found, read) = match inbox {
                Ok(inbox) => inbox,
                Err(e) if i > 0 => {
                    let said = e.server_message.clone().unwrap_or(e.message);
                    eprintln!("Could not read lane {}: {said}", pair(place));
                    continue;
                }
                Err(e) => return Err(e),
            };
            for letter in found {
                if mine.iter().any(|l| l["id"] == letter["id"]) {
                    continue;
                }
                let id = letter["askId"].as_i64().unwrap_or(0);
                let owner = owner_of(&session, &client.url, id);
                // Another session's answer is left for it.
                if owner == session || (i == 0 && owner.is_none()) {
                    mine.push(letter);
                    by.push(reader);
                } else if let Some(owner) = owner.filter(|_| i == 0) {
                    left.push(json!({"askId": letter["askId"], "session": owner}));
                }
            }
            for each in list(&read) {
                let owner = owner_of(&session, &client.url, each["askId"].as_i64().unwrap_or(0));
                if (owner == session || (i == 0 && owner.is_none()))
                    && !earlier.iter().any(|e| e["askId"] == each["askId"])
                {
                    earlier.push(json!({"askId": each["askId"], "readAt": each["readAt"]}));
                }
            }
        }
        // Taken before the held asks are read, so one held while they are read rings again.
        let looking = config::date(config::now());
        let held = session.as_deref().and_then(|me| held_for(&client, me));
        let mut extra = if left.is_empty() {
            json!({})
        } else {
            json!({"leftFor": left})
        };
        if let Some(held) = &held {
            extra["held"] = json!(held);
        }
        if mine.is_empty() && !earlier.is_empty() {
            extra["read"] = json!(earlier);
        }
        // Said every time until the maker writes how it made the ask.
        let fame = crate::fame::notice(&lanes, &session);
        if !fame.is_empty() {
            extra["hallOfFame"] = crate::fame::wanted(&fame, &at);
        }
        print(&by, args, &mine, extra)?;
        if mine.is_empty() && !args.has("json") {
            let places: Vec<String> = lanes.iter().map(|(l, _)| pair(l)).collect();
            let places = places.join(", ");
            if earlier.is_empty() {
                println!("no answers yet in {places}");
            } else {
                let each: Vec<String> = earlier
                    .iter()
                    .map(|e| format!("ask {} at {}", e["askId"], text(&e["readAt"])))
                    .collect();
                println!(
                    "no unread answers in {places}\nRead in the last day: {}. If you have not seen one, showby show <id> prints it again.",
                    each.join(", ")
                );
            }
        }
        if let Some(held) = held.as_ref().filter(|h| !h.is_empty() && !args.has("json")) {
            let gap = if !mine.is_empty() { "\n" } else { "" };
            println!(
                "{gap}{} held for your second look:",
                count(held.len(), "ask")
            );
            for ask in held {
                let id = &ask["id"];
                println!(
                    "{}\n         showby release {id}, or showby return {id} --reason \"<why>\"",
                    crate::record::row(ask)
                );
            }
        }
        if !args.has("json") && !left.is_empty() {
            if let [one] = left.as_slice() {
                println!(
                    "Left 1 answer unread: ask {} is read by another session, {}.",
                    one["askId"],
                    crate::wake::session_name(text(&one["session"]))
                );
            } else {
                let each: Vec<String> = left
                    .iter()
                    .map(|l| {
                        format!(
                            "ask {} for {}",
                            l["askId"],
                            crate::wake::session_name(text(&l["session"]))
                        )
                    })
                    .collect();
                println!(
                    "Left {} unread, each read by another session: {}.",
                    count(left.len(), "answer"),
                    each.join(", ")
                );
            }
        }
        if !fame.is_empty() && !args.has("json") {
            println!("\n{}", crate::fame::notice_words(&fame, &at));
        }
        finish(&by, args, &mine)?;
        // Listed, the held asks its doorbell covered are read; later ones ring it again.
        if let Some(me) = &session
            && held.is_some()
            && !args.has("peek")
        {
            wake::set_looked(&client.url, me, &looking)?;
        }
        return Ok(());
    }
    let id = args.optional_id("ask", "an ask id")?;
    let timeout = args
        .get("timeout")
        .map(|s| {
            numeric(s).filter(|&n| n >= 0.0).ok_or_else(|| {
                Exit::error(format!(
                    "--timeout takes a number of seconds, such as 600; got \"{s}\"."
                ))
            })
        })
        .transpose()?;
    let client = Client::connect()?;
    let current = if let Some(id) = id {
        find(&client, id)?
    } else {
        None
    };
    let mut at = match &current {
        Some(ask) => where_ask(ask),
        None => config::location(args)?,
    };
    if current.is_none()
        && let Some(id) = id
    {
        at["ask"] = json!(id);
    }
    wait(&client, args, at, current, timeout, json!({}))
}

pub fn letters(mut response: Value) -> Result<Vec<Value>> {
    match response.get_mut("letters").map(Value::take) {
        Some(Value::Array(letters))
            if letters
                .iter()
                .all(|l| l["id"].is_i64() && l["askId"].is_i64()) =>
        {
            Ok(letters)
        }
        _ => Err(Exit::error("Showby returned an invalid inbox.")),
    }
}

fn where_ask(ask: &Value) -> Value {
    json!({"project":ask["project"],"lane":ask["lane"],"ask":ask["id"]})
}

pub fn after_submit(client: &Client, args: &Args, extra: Value) -> Result {
    let ask = extra["ask"].clone();
    wait(client, args, where_ask(&ask), Some(ask), None, extra)
}

fn settled(ask: &Value) -> bool {
    matches!(text(&ask["state"]), "answered" | "returned")
}

fn wait(
    client: &Client,
    args: &Args,
    mut at: Value,
    mut current: Option<Value>,
    timeout: Option<f64>,
    extra: Value,
) -> Result {
    let start = Instant::now();
    let remaining =
        || timeout.unwrap_or(f64::INFINITY) - start.elapsed().as_millis() as f64 / 1000.;
    loop {
        let poll = Instant::now();
        let finished = current.as_ref().is_some_and(settled);
        let seconds = if finished {
            0.
        } else {
            remaining().clamp(0., 55.)
        };
        let mut query = at.clone();
        query["wait"] = if seconds.fract() == 0. {
            json!(seconds as u64)
        } else {
            json!(seconds)
        };
        let found = letters(client.post("inbox", query)?)?;
        if !found.is_empty() {
            let by = vec![client; found.len()];
            print(&by, args, &found, extra)?;
            return finish(&by, args, &found);
        }
        if let Some(ask) = current {
            let id = ask["id"]
                .as_i64()
                .ok_or_else(|| Exit::error("Showby returned an invalid ask."))?;
            if finished {
                return Err(Exit::refused(format!(
                    "Ask {id} was {} and its answer was already read, so there is nothing to wait for. showby show {id} prints it.",
                    text(&ask["state"])
                )));
            }
            current = find(client, id)?;
            if let Some(next) = &current
                && (next["id"] != id || settled(next))
            {
                at = where_ask(next);
                continue;
            }
        }
        if remaining() <= 0. {
            break;
        }
        if poll.elapsed() < Duration::from_millis(100) {
            thread::sleep(Duration::from_secs_f64(remaining().clamp(0., 0.5)));
        }
    }
    print(&[], args, &[], extra)?;
    let what = if at["ask"].is_number() {
        format!("ask {}", at["ask"])
    } else {
        format!("lane {}", pair(&at))
    };
    let n = timeout.unwrap_or(0.);
    let plural = if n == 1. { "" } else { "s" };
    Err(Exit::new(
        3,
        format!(
            "No answer for {what} within {n} second{plural}. Run the same command to keep waiting."
        ),
    ))
}
