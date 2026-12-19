// showby map: read and edit a shared canvas. The same requests and words as map.ts.
use crate::{
    Args, Exit, Result, Value, api::Client, args::number, args::numeric, ask, config, count, js,
    json, list, output, record, schema, text,
};
use std::{fs, io::Read};

const USAGE: &str = r#"showby map list [--deleted] [--json]
showby map show <map> [--json]
showby map files <map> [<id>...] [--out DIR] [--force]
showby map add <map> "<words>" [--frame F] [--near ID | --below ID] [--link ID]...
showby map add <map> --file <picture or clip> ["<caption>"] [--width W] [and the flags above]
showby map edit <map> <id> "<words>" | edit <map> <frame id> ["<title>"] [--color C]
showby map edit <map> <picture id> ["<caption>"] [--width W] [--file <file>]
showby map move <map> <id> (--near ID | --below ID | --frame F | --out | --at X,Y)
showby map link <map> <from id> <to id>
showby map unlink <map> <id> <id> | unlink <map> <link id>
showby map frame <map> "<title>" [<id>...] [--at X,Y] [--color C]
showby map remove <map> <id>...
showby map restore <map> <id>...
showby map apply <map> <file.json | ->
showby map rename <map> <new name>
showby map delete <map> | undelete <map>"#;

const COMMANDS: [&str; 14] = [
    "show", "files", "add", "edit", "move", "link", "unlink", "frame", "remove", "restore",
    "apply", "rename", "delete", "undelete",
];

fn usage(sub: &str) -> String {
    let line = USAGE
        .lines()
        .find(|l| l.starts_with(&format!("showby map {sub}")))
        .unwrap_or(USAGE.lines().next().unwrap());
    format!(r#"Run "showby map --help" to see how; such as: {line}"#)
}

/// JavaScript's trim: Unicode spaces and the byte order mark, not NEL.
fn trim(s: &str) -> &str {
    crate::js_trim(s)
}

fn round(v: &Value) -> i64 {
    (v.as_f64().unwrap_or(0.) + 0.5).floor() as i64
}

fn ref_of(value: &str, what: &str) -> Result<Value> {
    let s = trim(value);
    let digits = s.strip_prefix('#').unwrap_or(s);
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(number(digits.parse().unwrap_or(f64::MAX)));
    }
    if what == "a frame" && !s.is_empty() {
        return Ok(json!(s));
    }
    Err(Exit::error(format!(
        r#""{value}" is not {what}'s id. Ids are numbers, as showby map show prints them, such as 7 or #7."#
    )))
}

fn at(value: &str, edit: &mut Value) -> Result {
    let parts: Vec<_> = value.split(',').map(numeric).collect();
    let [Some(x), Some(y)] = parts[..] else {
        return Err(Exit::error(format!(
            r#"--at takes a place as X,Y in map units, such as --at 400,120; got "{value}"."#
        )));
    };
    edit["x"] = json!((x + 0.5).floor() as i64);
    edit["y"] = json!((y + 0.5).floor() as i64);
    Ok(())
}

fn width(value: Option<&str>, edit: &mut Value) -> Result {
    let Some(value) = value else {
        return Ok(());
    };
    match numeric(value) {
        Some(w) if w > 0. => {
            edit["w"] = number(w);
            Ok(())
        }
        _ => Err(Exit::error(format!(
            r#"--width takes a width in map units, such as --width 416; got "{value}"."#
        ))),
    }
}

/// 1 to 60 characters with no "/" and no "*", as the protocol's MapName reads it.
fn map_name(name: &str) -> bool {
    let name = trim(name);
    let n = name.encode_utf16().count();
    (1..=60).contains(&n) && !name.contains(['/', '*'])
}

/// JavaScript's encodeURIComponent.
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => (b as char).to_string(),
            b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Where the map is on the person's page, to hand them.
fn address(server: &str, project: &str, map: &str) -> String {
    format!(
        "{}/maps/{}/{}",
        server.strip_suffix('/').unwrap_or(server),
        encode(project),
        encode(map)
    )
}

fn reads() -> Value {
    config::load(&config::home().join("map-reads.json"))
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

// Without somewhere to keep it, edits are not checked against a read; they still work.
fn remember(key: &str, rev: &Value) {
    let mut all = reads();
    all[key] = rev.clone();
    let _ = config::save(&config::home().join("map-reads.json"), &all);
}

fn place(v: &Value) -> String {
    let [x, y, w, h] = ["x", "y", "w", "h"].map(|k| round(&v[k]));
    format!("at {x},{y}, {w}×{h}")
}

fn by(who: &Value) -> &str {
    match text(who) {
        "person" => "you",
        s => s,
    }
}

fn alive(items: &Value) -> Vec<&Value> {
    list(items)
        .iter()
        .filter(|i| i["removed"] != true)
        .collect()
}

fn live_links<'a>(map: &'a Value, notes: &[&Value]) -> Vec<&'a Value> {
    let has = |id: &Value| notes.iter().any(|n| n["id"] == *id);
    alive(&map["links"])
        .into_iter()
        .filter(|l| has(&l["from"]) && has(&l["to"]))
        .collect()
}

/// Reading order: top to bottom, then left to right within 40 units. A stable insertion sort,
/// which never trips on a comparison that is not a total order.
fn reading(items: &mut [&Value]) {
    let after = |a: &Value, b: &Value| {
        let f = |v: &Value, k| v[k].as_f64().unwrap_or(0.);
        let dy = f(a, "y") - f(b, "y");
        (if dy.abs() < 40. {
            f(a, "x") - f(b, "x")
        } else {
            dy
        }) > 0.
    };
    for i in 1..items.len() {
        let mut j = i;
        while j > 0 && after(items[j - 1], items[j]) {
            items.swap(j - 1, j);
            j -= 1;
        }
    }
}

/// Where a note is, in words: "right of #7", from the nearest note in the same frame.
fn beside(note: &Value, others: &[&Value]) -> Option<String> {
    let f = |v: &Value, k| v[k].as_f64().unwrap_or(0.);
    let cx = |n: &Value| f(n, "x") + f(n, "w") / 2.;
    let cy = |n: &Value| f(n, "y") + f(n, "h") / 2.;
    let far = |o: &Value| (cx(o) - cx(note)).hypot(cy(o) - cy(note));
    let near = others
        .iter()
        .filter(|o| o["id"] != note["id"] && o["frame"] == note["frame"])
        .min_by(|a, b| far(a).total_cmp(&far(b)))?;
    let (dx, dy) = (cx(note) - cx(near), cy(note) - cy(near));
    let side = if dx.abs() > dy.abs() {
        if dx > 0. { "right of" } else { "left of" }
    } else if dy > 0. {
        "below"
    } else {
        "above"
    };
    let gap = (dx.abs() - (f(note, "w") + f(near, "w")) / 2.)
        .max(dy.abs() - (f(note, "h") + f(near, "h")) / 2.);
    let far = if gap > 200. { "far " } else { "" };
    Some(format!("{far}{side} #{}", near["id"]))
}

fn note_lines(note: &Value, map: &Value, all: &[&Value], removed: bool) -> Vec<String> {
    let frames = alive(&map["frames"]);
    // Arrows out of the note, then into it.
    let links = live_links(map, all);
    let arrows = |from: &str, to: &str, arrow: &str| {
        links
            .iter()
            .filter(|l| l[from] == note["id"])
            .map(|l| format!("{arrow} #{}", l[to]))
            .collect::<Vec<_>>()
    };
    let mut linked = arrows("from", "to", "→");
    linked.extend(arrows("to", "from", "←"));
    let file = &note["file"];
    let head: Vec<String> = if file.is_object() {
        let length = match file["duration"].as_f64() {
            Some(d) if d != 0. => format!(" ({} s)", round(&file["duration"])),
            _ => String::new(),
        };
        let caption = match text(&note["caption"]) {
            "" => String::new(),
            c => format!(": {c}"),
        };
        vec![format!(
            "{} {}{length}{caption}",
            text(&file["kind"]),
            text(&file["name"])
        )]
    } else {
        text(&note["text"]).split('\n').map(String::from).collect()
    };
    let changed = &note["changed"]["by"];
    let mut meta = vec![if removed {
        format!("removed by {}", by(changed))
    } else {
        format!("by {}", by(&note["added"]["by"]))
    }];
    if !removed && *changed != note["added"]["by"] {
        meta.push(format!("changed by {}", by(changed)));
    }
    if removed && !note["frame"].is_null() {
        let frame = frames.iter().find(|f| f["id"] == note["frame"]);
        meta.push(format!(
            "was in {}",
            js(frame.map_or(&Value::Null, |f| &f["title"]))
        ));
    }
    if !removed {
        meta.extend(beside(note, all));
    }
    if !linked.is_empty() {
        meta.push(format!("linked {}", linked.join(", ")));
    }
    meta.push(place(note));
    let mut out = vec![format!("  {:<5}{}", format!("#{}", note["id"]), head[0])];
    out.extend(head[1..].iter().map(|l| format!("       {l}")));
    out.push(format!("       {}", meta.join(" · ")));
    out
}

/// A frame's colour after its title, if it has one.
fn colour(frame: &Value) -> String {
    match text(&frame["color"]) {
        "" => String::new(),
        c => format!(", {c}"),
    }
}

fn print_map(map: &Value) -> Vec<String> {
    let all = alive(&map["notes"]);
    let mut frames = alive(&map["frames"]);
    let name = format!("{}/{}", text(&map["project"]), text(&map["name"]));
    let mut out = vec![
        format!(
            "{name}: {}, {}, {}",
            count(all.len(), "note"),
            count(frames.len(), "frame"),
            count(live_links(map, &all).len(), "link")
        ),
        r#""you" is the person. Notes are listed in reading order within each frame."#.into(),
    ];
    let notes_in = |frame: &Value| {
        let mut inside: Vec<_> = all
            .iter()
            .copied()
            .filter(|n| n["frame"] == *frame)
            .collect();
        reading(&mut inside);
        inside
    };
    reading(&mut frames);
    for frame in &frames {
        let inside = notes_in(&frame["id"]);
        out.push(String::new());
        out.push(format!(
            r#"Frame #{} "{}"{}, {} · {}"#,
            frame["id"],
            text(&frame["title"]),
            colour(frame),
            count(inside.len(), "note"),
            place(frame)
        ));
        for note in inside {
            out.extend(note_lines(note, map, &all, false));
        }
    }
    let loose = notes_in(&Value::Null);
    if !loose.is_empty() {
        out.extend(["".into(), "In no frame".into()]);
        for note in loose {
            out.extend(note_lines(note, map, &all, false));
        }
    }
    let gone = |key| list(&map[key]).iter().filter(|i| i["removed"] == true);
    if gone("notes").chain(gone("frames")).next().is_some() {
        out.push(String::new());
        out.push(format!(
            "Removed (bring back with: showby map restore {name} <id>)"
        ));
        for f in gone("frames") {
            out.push(format!(
                "{:<7}frame \"{}\"",
                format!("  #{}", f["id"]),
                text(&f["title"])
            ));
        }
        for note in gone("notes") {
            out.extend(note_lines(note, map, &all, true));
        }
    }
    if all.is_empty() && frames.is_empty() {
        out.extend(["".into(), "Nothing on it yet.".into()]);
    }
    if all.iter().any(|n| n["file"].is_object()) {
        out.push(String::new());
        out.push(format!(
            "To open its pictures and clips, save them: showby map files {name} [<id>...]"
        ));
    }
    let warnings = crowded(map);
    if !warnings.is_empty() {
        out.push(String::new());
        out.extend(warnings);
    }
    out
}

/// Frames or notes that overlap, which a placed note never makes but --at may.
fn crowded(map: &Value) -> Vec<String> {
    let f = |v: &Value, k| v[k].as_f64().unwrap_or(0.);
    let meet = |a: &Value, b: &Value| {
        f(a, "x") < f(b, "x") + f(b, "w")
            && f(b, "x") < f(a, "x") + f(a, "w")
            && f(a, "y") < f(b, "y") + f(b, "h")
            && f(b, "y") < f(a, "y") + f(a, "h")
    };
    let mut out = vec![];
    for (what, key) in [("Frames", "frames"), ("Notes", "notes")] {
        let items = alive(&map[key]);
        for (i, a) in items.iter().enumerate() {
            for b in items[i + 1..].iter().filter(|b| meet(a, b)) {
                out.push(format!("{what} #{} and #{} overlap.", a["id"], b["id"]));
            }
        }
    }
    if !out.is_empty() {
        out.push(format!(
            "Move one of each pair: showby map move {}/{} <id> --at X,Y (show prints each one's place and size).",
            text(&map["project"]),
            text(&map["name"])
        ));
    }
    out
}

fn describe(edit: &Value, id: &Value, map: &Value, refs: &[(String, Value)]) -> String {
    let find = |key| list(&map[key]).iter().find(|i| i["id"] == *id);
    let reference = |r: &Value| match r.as_str() {
        Some(s) => match refs.iter().rev().find(|(k, _)| k == s) {
            Some((_, n)) => format!("#{n}"),
            None => format!("#{}", s.strip_prefix('#').unwrap_or(s)),
        },
        None => format!("#{r}"),
    };
    let note = find("notes");
    let frame = find("frames");
    let title = |f: &Value| {
        let frame = list(&map["frames"]).iter().find(|i| i["id"] == *f);
        js(frame.map_or(&Value::Null, |f| &f["title"]))
    };
    let mut at = vec![match note {
        Some(n) if !n["frame"].is_null() => format!(r#"in "{}""#, title(&n["frame"])),
        _ => "in no frame".into(),
    }];
    if let Some(n) = note {
        at.extend(beside(n, &alive(&map["notes"])));
        at.push(place(n));
    }
    let at = at.join(", ");
    let name = format!("{}/{}", text(&map["project"]), text(&map["name"]));
    match text(&edit["op"]) {
        "add" => {
            let links: Vec<_> = list(&edit["link"]).iter().map(reference).collect();
            let linked = if links.is_empty() {
                String::new()
            } else {
                format!(", linked → {}", links.join(", "))
            };
            format!("added note #{id} {at}{linked}")
        }
        "edit" if let Some(frame) = frame => {
            let mut parts = vec![];
            if edit.get("title").is_some() {
                parts.push(format!(r#"renamed frame #{id} to "{}""#, title(id)));
            }
            if edit.get("color").is_some() {
                parts.push(format!("made frame #{id} {}", js(&frame["color"])));
            }
            parts.join("; ")
        }
        "edit" => {
            let mut parts = vec![];
            if edit["file"].is_object() {
                parts.push(format!("gave #{id} a new file"));
            }
            match edit.get("caption").map(text) {
                Some("") => parts.push(format!("took #{id}'s caption away")),
                Some(c) => parts.push(format!(r#"captioned #{id} "{c}""#)),
                None => {}
            }
            if edit.get("w").is_some() {
                let w = js(note.map_or(&Value::Null, |n| &n["w"]));
                parts.push(format!("made #{id} {w} wide, now {at}"));
            }
            if parts.is_empty() {
                format!("changed note #{id}")
            } else {
                parts.join("; ")
            }
        }
        "move" if frame.is_some() => format!("moved frame #{id} with its notes"),
        "move" => format!("moved note #{id}, now {at}"),
        "link" => {
            let link = find("links").unwrap_or(&Value::Null);
            format!(
                "linked #{} → #{} (link #{id})",
                js(&link["from"]),
                js(&link["to"])
            )
        }
        "unlink" => format!("removed link #{id}"),
        "frame" => format!(
            r#"made frame #{id} "{}"{}, around {}"#,
            title(id),
            frame.map_or(String::new(), colour),
            count(
                list(&map["notes"])
                    .iter()
                    .filter(|n| n["frame"] == *id)
                    .count(),
                "note"
            )
        ),
        "remove" => format!("removed #{id}; bring it back with: showby map restore {name} {id}"),
        _ => format!("brought back #{id}"),
    }
}

/// Pictures and clips go up as an ask's files do; anything else is refused.
fn upload(client: &Client, name: &str) -> Result<Value> {
    let paths = [ask::check_file(name)?];
    let probes = ask::check_takes(&paths, false)?;
    let base = paths[0].file_name().unwrap_or_default().to_string_lossy();
    let kind = probes[0]
        .mime
        .as_deref()
        .unwrap_or_default()
        .split('/')
        .next();
    if kind != Some("image") && kind != Some("video") {
        return Err(Exit::refused(format!(
            "{base} is not a picture or a clip, which is all a map shows. Show it in an ask (showby ask), or put its words in a note."
        )));
    }
    ask::warn_bitrates(&paths, &probes);
    let (input, _) = ask::upload_takes(client, &paths, &probes, &[])?.remove(0);
    let mut file = json!({"name": input["name"], "blob": input["blob"]});
    if !input["poster"].is_null() {
        file["poster"] = input["poster"].clone();
    }
    if let Some((w, h)) = probes[0].size {
        file["width"] = crate::args::number(w);
        file["height"] = crate::args::number(h);
    }
    Ok(file)
}

fn one_of(args: &Args, sub: &str, names: &[&str]) -> Result {
    let flag = |n: &&str| format!("--{n}");
    let given: Vec<_> = names.iter().filter(|n| args.has(n)).map(flag).collect();
    if given.len() > 1 {
        return Err(Exit::error(format!(
            "showby map {sub} takes one of {}, not {}.",
            names.iter().map(flag).collect::<Vec<_>>().join(", "),
            given.join(" and ")
        )));
    }
    Ok(())
}

fn kind(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

/// One field of an edit, read as the protocol's schema reads it: trimmed, or a complaint.
fn field(shape: &str, v: Option<&Value>) -> std::result::Result<Value, String> {
    let expected = |t: &str| format!("Invalid input: expected {t}, received {}", kind(v));
    let string = |min: usize, max: usize| match v {
        Some(Value::String(s)) => {
            let s = trim(s);
            let n = s.chars().count();
            if n < min {
                Err(format!(
                    "Too small: expected string to have >={min} characters"
                ))
            } else if n > max {
                Err(format!(
                    "Too big: expected string to have <={max} characters"
                ))
            } else {
                Ok(json!(s))
            }
        }
        _ => Err(expected("string")),
    };
    let int = |min: f64, max: f64| match v.and_then(Value::as_f64) {
        None => Err(expected("number")),
        Some(n) if n.fract() != 0. => Err(expected("int")),
        Some(n) if n > 9007199254740991. => {
            Err("Too big: expected int to be <=9007199254740991".into())
        }
        Some(n) if n <= min => Err(format!("Too small: expected number to be >{min}")),
        Some(n) if n > max => Err(format!("Too big: expected number to be <={max}")),
        Some(_) => Ok(v.unwrap().clone()),
    };
    match shape {
        "ref" => string(1, 40),
        "caption" => string(0, 140),
        "color" => match v {
            Some(Value::String(s)) => {
                let s = trim(s).to_lowercase();
                if s.encode_utf16().count() > 40 {
                    Err("Too big: expected string to have <=40 characters".into())
                } else {
                    Ok(json!(s))
                }
            }
            _ => Err(expected("string")),
        },
        "w" => match v.and_then(Value::as_f64) {
            None => Err(expected("number")),
            Some(n) if n <= 0. => Err("Too small: expected number to be >0".into()),
            Some(n) if n > 1e5 => Err("Too big: expected number to be <=100000".into()),
            Some(_) => Ok(v.unwrap().clone()),
        },
        "text" => string(1, 4000),
        "title" => string(1, 80),
        "x" | "y" => match v.and_then(Value::as_f64) {
            None => Err(expected("number")),
            Some(n) if n < -1e6 => Err("Too small: expected number to be >=-1000000".into()),
            Some(n) if n > 1e6 => Err("Too big: expected number to be <=1000000".into()),
            Some(_) => Ok(v.unwrap().clone()),
        },
        "id?" if v == Some(&Value::Null) => Ok(Value::Null),
        "id" | "id?" => match v {
            Some(Value::String(_)) => string(1, 80),
            Some(Value::Number(_)) => int(0., f64::INFINITY).map_err(|e| {
                if e.contains("received") {
                    "Invalid input".into()
                } else {
                    e
                }
            }),
            _ => Err("Invalid input".into()),
        },
        "sha" => match v {
            Some(Value::String(s))
                if s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) =>
            {
                Ok(json!(s))
            }
            Some(Value::String(_)) => {
                Err("Invalid string: must match pattern /^[0-9a-f]{64}$/".into())
            }
            _ => Err(expected("string")),
        },
        "pixels" => int(0., 100000.),
        "name" => string(1, 200),
        "array" => Err(expected("array")),
        _ => Err(expected("object")),
    }
}

/// An edit as the protocol's MapEdit reads it: its fields in the schema's order, unknown ones
/// dropped, strings trimmed, or every complaint as "path: message; path: message".
fn check_edit(input: &Value) -> std::result::Result<Value, String> {
    let Value::Object(edit) = input else {
        return Err(format!(
            "(top): Invalid input: expected object, received {}",
            kind(Some(input))
        ));
    };
    let fields: &[&str] = match edit.get("op").and_then(Value::as_str).unwrap_or_default() {
        "add" => &[
            "ref", "text", "file?", "caption", "w", "frame", "near", "below", "link 20", "x", "y",
        ],
        "edit" => &["id!", "text", "title", "color", "file?", "caption", "w"],
        "move" => &["id!", "x", "y", "near", "below", "frame?"],
        "link" => &["ref", "from!", "to!"],
        "unlink" => &["id", "from", "to"],
        "frame" => &["ref", "title!", "color", "notes 2000", "x", "y"],
        "remove" | "restore" => &["id!"],
        _ => return Err("op: Invalid discriminator value. Expected 'add' | 'edit' | 'move' | 'link' | 'unlink' | 'frame' | 'remove' | 'restore'".into()),
    };
    let mut out = json!({"op": edit["op"]});
    let mut errors = vec![];
    let mut check = |path: &str, r: std::result::Result<Value, String>| {
        r.unwrap_or_else(|e| {
            errors.push(format!("{path}: {e}"));
            Value::Null
        })
    };
    for spec in fields {
        let (key, max) = spec.split_once(' ').unwrap_or((spec, ""));
        let key = key.trim_end_matches(['!', '?']);
        let v = edit.get(key);
        if v.is_none() && !spec.ends_with('!') {
            continue;
        }
        let shape = match key {
            "ref" | "x" | "y" | "text" | "title" | "caption" | "w" | "color" => key,
            "frame" if spec.ends_with('?') => "id?",
            _ => "id",
        };
        out[key] = match v {
            Some(Value::Object(file)) if key == "file" => {
                let mut clean = json!({});
                for (k, shape, required) in [
                    ("name", "name", true),
                    ("blob", "sha", true),
                    ("poster", "sha", false),
                    ("width", "pixels", false),
                    ("height", "pixels", false),
                ] {
                    if required || file.contains_key(k) {
                        clean[k] = check(&format!("file.{k}"), field(shape, file.get(k)));
                    }
                }
                clean
            }
            _ if key == "file" => check(key, field("object", v)),
            Some(Value::Array(items)) if !max.is_empty() => {
                if items.len() > max.parse().unwrap() {
                    let big = format!("Too big: expected array to have <={max} items");
                    check(key, Err(big))
                } else {
                    let read = |(i, item)| check(&format!("{key}.{i}"), field("id", Some(item)));
                    Value::Array(items.iter().enumerate().map(read).collect())
                }
            }
            _ if !max.is_empty() => check(key, field("array", v)),
            _ => check(key, field(shape, v)),
        };
    }
    if errors.is_empty() {
        Ok(out)
    } else {
        Err(errors.join("; "))
    }
}

pub fn run(argv: &[String]) -> Result {
    let sub = argv.first().map_or("", String::as_str);
    let mut args = Args::parse(
        format!("map {sub}").trim(),
        argv.get(1..).unwrap_or_default(),
    )?;
    if sub == "list" {
        let project = if args.get("project").is_some_and(|s| !s.is_empty()) {
            Some(config::location(&args)?["project"].take())
        } else {
            None
        };
        let client = Client::connect()?;
        let input = |deleted: bool| {
            let mut input = json!({});
            if let Some(p) = &project {
                input["project"] = p.clone();
            }
            if deleted {
                input["deleted"] = json!(true);
            }
            input
        };
        let deleted = args.has("deleted");
        let response = client.post("listMaps", input(deleted))?;
        let maps = list(&response["maps"]);
        if args.has("json") {
            return output(&json!({"maps": maps}));
        }
        let within = project
            .as_ref()
            .map_or(String::new(), |p| format!(" in {}", text(p)));
        if deleted {
            if maps.is_empty() {
                println!("No deleted maps{within}.");
            }
            for m in maps {
                let named = format!("{}/{}", text(&m["project"]), text(&m["name"]));
                println!(
                    "{named}: {}; deleted by {} at {}; bring it back with: showby map undelete {named}",
                    count(m["notes"].as_u64().unwrap_or(0) as usize, "note"),
                    by(&m["deleted"]["by"]),
                    js(&m["deleted"]["at"])
                );
            }
            return Ok(());
        }
        if maps.is_empty() {
            let gone = list(&client.post("listMaps", input(true))?["maps"]).len();
            if gone > 0 {
                println!(
                    "No maps{within}, but {}; list them with: showby map list --deleted",
                    count(gone, "deleted one")
                );
            } else {
                println!(
                    r#"No maps{within} yet. The first edit that names one makes it, such as: showby map add plan "First note""#
                );
            }
        }
        for m in maps {
            let n = |k: &str| m[k].as_u64().unwrap_or(0) as usize;
            println!(
                "{}/{}: {}, {}, {}; last changed by {} at {}",
                text(&m["project"]),
                text(&m["name"]),
                count(n("notes"), "note"),
                count(n("frames"), "frame"),
                count(n("links"), "link"),
                by(&m["changedBy"]),
                js(&m["changedAt"])
            );
        }
        return Ok(());
    }
    if !COMMANDS.contains(&sub) {
        let what = if sub.is_empty() {
            "showby map needs a command".into()
        } else {
            format!(r#""{sub}" is not a map command"#)
        };
        return Err(Exit::error(format!(
            r#"{what}. The commands are list, {}. Run "showby map --help"."#,
            COMMANDS.join(", ")
        )));
    }
    let words = args.words.clone();
    let name = words.first().map_or("", String::as_str);
    let words = words.get(1..).unwrap_or_default();
    if name.is_empty() {
        return Err(Exit::error(format!(
            "showby map {sub} needs a map's name. {}",
            usage(sub)
        )));
    }
    let map = match name.find('/') {
        Some(i) if i > 0 => {
            args.set("project", &name[..i]);
            &name[i + 1..]
        }
        _ => name,
    };
    let at_place = config::location(&args)?;
    if !map_name(map) {
        return Err(Exit::error(format!(
            r#""{map}" is not a map name: 1 to 60 characters with no "/" or "*"."#
        )));
    }
    let map = trim(map);
    let (project, lane) = (text(&at_place["project"]), text(&at_place["lane"]));
    let place = json!({"project": project, "map": map});
    let client = Client::connect()?;
    let key = format!("{} {project}/{map} {lane}", client.url);
    let by_id = |id: &Value| format!("{} map {id} {lane}", client.url);
    let url = |map: &Value| address(&client.url, project, text(map));

    if sub == "rename" {
        if words.len() != 1 || !map_name(&words[0]) {
            return Err(Exit::error(format!(
                r#"showby map rename needs one new name: 1 to 60 characters with no "/" or "*". {}"#,
                usage(sub)
            )));
        }
        let mut input = place;
        input["lane"] = json!(lane);
        input["to"] = json!(trim(&words[0]));
        let mut renamed = client.post("renameMap", input)?;
        let at = url(&renamed["name"]);
        if args.has("json") {
            renamed["url"] = json!(at);
            return output(&renamed);
        }
        println!(
            "Renamed {project}/{map} to {}/{}; the old name still finds it.\nat {at}",
            text(&renamed["project"]),
            text(&renamed["name"])
        );
        return Ok(());
    }

    if sub == "files" {
        let view = client.post("getMap", place)?;
        let named = format!("{}/{}", text(&view["project"]), text(&view["name"]));
        let notes = list(&view["notes"]);
        let media: Vec<&Value> = if words.is_empty() {
            notes
                .iter()
                .filter(|n| n["file"].is_object() && n["removed"] != true)
                .collect()
        } else {
            let mut media = vec![];
            for word in words {
                let id = ref_of(word, "a picture's")?;
                match notes.iter().find(|n| n["id"] == id) {
                    Some(note) if note["file"].is_object() => media.push(note),
                    _ => {
                        return Err(Exit::refused(format!(
                            "#{id} on {named} is not a picture or clip. Read the map to see what is there: showby map show {named}"
                        )));
                    }
                }
            }
            media
        };
        if media.is_empty() {
            return Err(Exit::refused(format!(
                "{named} has no pictures or clips; its notes' words are all there is (showby map show {named})."
            )));
        }
        let map_id = view["id"].as_i64().unwrap_or_default();
        let dir = match args.get("out") {
            Some(out) => config::absolute(out),
            None => config::home().join("files").join(format!("map-{map_id}")),
        };
        let files: Vec<&Value> = media.iter().map(|n| &n["file"]).collect();
        let paths = record::save_exact(
            &dir,
            &files,
            |i| client.download_map(map_id, media[i]["id"].as_i64().unwrap_or_default()),
            args.has("force"),
            &format!("the file on {named}"),
        )?;
        let saved: Vec<Value> = media
            .iter()
            .zip(paths)
            .map(|(n, path)| {
                let f = &n["file"];
                let mut one = json!({"id": n["id"], "path": path, "name": f["name"], "kind": f["kind"], "blob": f["blob"]});
                if !text(&n["caption"]).is_empty() {
                    one["caption"] = n["caption"].clone();
                }
                one
            })
            .collect();
        if args.has("json") {
            return output(&json!({"map": named, "dir": dir, "files": saved}));
        }
        println!(
            "saved {} of map {named} as they are:",
            count(saved.len(), "file")
        );
        for file in &saved {
            println!("  #{}: {}", file["id"], text(&file["path"]));
        }
        return Ok(());
    }

    if sub == "delete" || sub == "undelete" {
        let deleting = sub == "delete";
        let mut input = place;
        input["lane"] = json!(lane);
        let summary = client.post(if deleting { "deleteMap" } else { "undeleteMap" }, input)?;
        if args.has("json") {
            return output(&summary);
        }
        let named = format!("{project}/{map}");
        if deleting {
            println!(
                "Deleted {named}, losing nothing; bring it back with: showby map undelete {named}"
            );
        } else {
            println!(
                "Brought back {named} with its {}; delete it again with: showby map delete {named}",
                count(summary["notes"].as_u64().unwrap_or(0) as usize, "note")
            );
        }
        return Ok(());
    }

    if sub == "show" {
        let mut view = client.post("getMap", place).map_err(|e| {
            if e.kind == "not_found" && !args.has("json") {
                Exit::refused(format!(
                    r#"There is no map {project}/{map} yet. Its first edit makes it, such as: showby map add {project}/{map} "First note""#
                ))
            } else {
                e
            }
        })?;
        remember(&key, &view["rev"]);
        remember(&by_id(&view["id"]), &view["rev"]);
        let at = url(&view["name"]);
        if args.has("json") {
            view["url"] = json!(at);
            return output(&view);
        }
        if text(&view["name"]) != map {
            println!("{map} is now called {}.", text(&view["name"]));
        }
        println!("{}\n\nOn the page: {at}", print_map(&view).join("\n"));
        return Ok(());
    }

    let need = |n: usize, what: &str| {
        if words.len() < n {
            return Err(Exit::error(format!(
                "showby map {sub} needs {what}. {}",
                usage(sub)
            )));
        }
        Ok(())
    };
    let flag = |k: &str, what: &str| args.get(k).map(|v| ref_of(v, what)).transpose();
    let mut edits = vec![];
    match sub {
        "add" => {
            one_of(&args, sub, &["near", "below", "at"])?;
            if words.len() > 1 {
                return Err(Exit::error(format!(
                    r#"Put the note's words in one pair of quotes: showby map add {name} "{}""#,
                    words.join(" ")
                )));
            }
            if words.is_empty() && args.get("file").is_none() {
                return Err(Exit::error(format!(
                    "showby map add needs the note's words, or --file. {}",
                    usage(sub)
                )));
            }
            if args.has("width") && args.get("file").is_none() {
                return Err(Exit::error(
                    "Only a picture or clip has a width; a note of words is 196.",
                ));
            }
            let file = args.get("file").map(|f| upload(&client, f)).transpose()?;
            let mut edit = json!({"op": "add"});
            // With a file, the words are its caption.
            if let Some(words) = words.first() {
                edit[if file.is_some() { "caption" } else { "text" }] = json!(words);
            }
            if let Some(file) = file {
                edit["file"] = file;
                width(args.get("width"), &mut edit)?;
            }
            for (k, what) in [
                ("frame", "a frame"),
                ("near", "a note"),
                ("below", "a note"),
            ] {
                if let Some(r) = flag(k, what)? {
                    edit[k] = r;
                }
            }
            if args.has("link") {
                let links = args.all("link").iter().map(|l| ref_of(l, "a note"));
                edit["link"] = Value::Array(links.collect::<Result<_>>()?);
            }
            if let Some(v) = args.get("at") {
                at(v, &mut edit)?;
            }
            edits.push(edit);
        }
        "edit" => {
            need(1, "the id of what to change")?;
            let id = ref_of(&words[0], "a note")?;
            if words.len() > 2 {
                return Err(Exit::error(format!(
                    r#"Put the new words in one pair of quotes: showby map edit {name} {} "{}""#,
                    words[0],
                    words[1..].join(" ")
                )));
            }
            let words = words.get(1);
            let media = args.has("file") || args.has("width");
            let view = if media {
                None
            } else {
                Some(client.post("getMap", place.clone())?)
            };
            let is_frame = view
                .as_ref()
                .is_some_and(|v| list(&v["frames"]).iter().any(|f| f["id"] == id));
            if view.is_some() && !(args.has("color") && is_frame) {
                need(2, "the new words, in quotes")?;
            }
            let file = args.get("file").map(|f| upload(&client, f)).transpose()?;
            let has = |key: &str, test: &dyn Fn(&Value) -> bool| {
                view.as_ref()
                    .is_some_and(|v| list(&v[key]).iter().any(|i| i["id"] == id && test(i)))
            };
            let mut edit = json!({"op": "edit", "id": id});
            if media || has("notes", &|n| n["file"].is_object()) {
                if let Some(words) = words {
                    edit["caption"] = json!(words);
                }
                if let Some(file) = file {
                    edit["file"] = file;
                }
                width(args.get("width"), &mut edit)?;
            } else if is_frame {
                if let Some(words) = words {
                    edit["title"] = json!(words);
                }
                if let Some(c) = args.get("color") {
                    edit["color"] = json!(c);
                }
            } else {
                edit["text"] = json!(words);
            }
            edits.push(edit);
        }
        "move" => {
            need(1, "the id of what to move")?;
            one_of(&args, sub, &["near", "below", "frame", "out", "at"])?;
            let id = ref_of(&words[0], "a note")?;
            if !["near", "below", "frame", "out", "at"]
                .iter()
                .any(|k| args.has(k))
            {
                return Err(Exit::error(format!(
                    "Say where #{id} goes: --near ID, --below ID, --frame F, --out or --at X,Y. {}",
                    usage(sub)
                )));
            }
            let mut edit = json!({"op": "move", "id": id});
            for (k, what) in [
                ("near", "a note"),
                ("below", "a note"),
                ("frame", "a frame"),
            ] {
                if let Some(r) = flag(k, what)? {
                    edit[k] = r;
                }
            }
            if args.has("out") {
                edit["frame"] = Value::Null;
            }
            if let Some(v) = args.get("at") {
                at(v, &mut edit)?;
            }
            edits.push(edit);
        }
        "link" => {
            need(2, "two notes' ids")?;
            let from = ref_of(&words[0], "a note")?;
            edits.push(json!({"op": "link", "from": from, "to": ref_of(&words[1], "a note")?}));
        }
        "unlink" => {
            need(1, "a link's id, or two notes' ids")?;
            edits.push(if words.len() == 1 {
                json!({"op": "unlink", "id": ref_of(&words[0], "a link")?})
            } else {
                let from = ref_of(&words[0], "a note")?;
                json!({"op": "unlink", "from": from, "to": ref_of(&words[1], "a note")?})
            });
        }
        "frame" => {
            need(1, "the frame's title, in quotes")?;
            let mut edit = json!({"op": "frame", "title": words[0]});
            if words.len() > 1 {
                let notes = words[1..].iter().map(|i| ref_of(i, "a note"));
                edit["notes"] = Value::Array(notes.collect::<Result<_>>()?);
            }
            if let Some(v) = args.get("at") {
                at(v, &mut edit)?;
            }
            if let Some(c) = args.get("color") {
                edit["color"] = json!(c);
            }
            edits.push(edit);
        }
        "remove" | "restore" => {
            need(1, &format!("the id of what to {sub}"))?;
            for word in words {
                edits.push(json!({"op": sub, "id": ref_of(word, "a note")?}));
            }
        }
        _ => {
            need(1, "a file of edits, or - to read them from stdin")?;
            let mut bytes = vec![];
            if words[0] == "-" {
                std::io::stdin().read_to_end(&mut bytes)?;
            } else {
                bytes = fs::read(ask::check_file(&words[0])?)?;
            }
            // Read as a Blob's text, which drops a byte order mark.
            let text = String::from_utf8_lossy(&bytes);
            let parsed = schema::parse(text.strip_prefix('\u{feff}').unwrap_or(&text)).map_err(|e| {
                Exit::error(format!(
                    r#"The edits are not JSON ({e}). Give a JSON array of edits, as "showby map --help" shows."#
                ))
            })?;
            let all = match parsed {
                Value::Array(items) => items,
                other => vec![other],
            };
            for (i, mut each) in all.into_iter().enumerate() {
                // A file named by its path goes up first, as add --file sends it.
                if let Some(path) = each.get("file").and_then(Value::as_str).map(String::from) {
                    each["file"] = upload(&client, &path)?;
                }
                edits.push(check_edit(&each).map_err(|e| {
                    Exit::error(format!(
                        r#"Edit {} does not read: {e}. See "showby map --help" for each op's fields."#,
                        i + 1
                    ))
                })?);
            }
            if edits.is_empty() {
                return Err(Exit::error("The file holds no edits."));
            }
        }
    }

    let saved = reads();
    // Read under its old name before a rename, the read is found by the map's id.
    let mut read = saved[&key].clone();
    if read.is_null()
        && let Ok(view) = client.post("getMap", place.clone())
    {
        read = saved[&by_id(&view["id"])].clone();
    }
    let me = format!("{project}/{lane}");
    let mut input = place;
    input["lane"] = json!(lane);
    input["edits"] = json!(edits);
    if !read.is_null() {
        input["rev"] = read.clone();
    }
    let result = client.post("editMap", input)?;
    let view = &result["map"];
    // Still checked against the last read, unless nobody else changed anything since it.
    let others = ["notes", "frames", "links"]
        .iter()
        .flat_map(|k| list(&view[*k]))
        .filter(|i| text(&i["changed"]["by"]) != me)
        .filter_map(|i| i["changed"]["rev"].as_f64())
        .fold(0., f64::max);
    if read.is_null() || read.as_f64().is_some_and(|r| others <= r) {
        remember(&key, &view["rev"]);
        remember(&by_id(&view["id"]), &view["rev"]);
    }
    let at = url(&view["name"]);
    if args.has("json") {
        let mut result = result.clone();
        result["url"] = json!(at);
        return output(&result);
    }
    let ids = list(&result["ids"]);
    let refs: Vec<_> = edits
        .iter()
        .zip(ids)
        .filter_map(|(e, id)| Some((e["ref"].as_str()?.to_owned(), id.clone())))
        .collect();
    for (edit, id) in edits.iter().zip(ids) {
        println!("{}", describe(edit, id, view, &refs));
    }
    for warning in crowded(view) {
        eprintln!("{warning}");
    }
    println!("on {project}/{}, as {me}: {at}", text(&view["name"]));
    Ok(())
}
