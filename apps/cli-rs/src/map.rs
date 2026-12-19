// showby map: read and edit a shared canvas. The same requests and words as map.ts.
use crate::{
    Args, Exit, Result, Value, api::Client, args::number, args::numeric, ask, config, count, json,
    list, output, schema, text,
};
use std::{fs, io::Read, path::Path};

const USAGE: &str = r#"showby map list [--json]
showby map show <map> [--json]
showby map add <map> "<words>" [--frame F] [--near ID | --below ID] [--link ID]...
showby map add <map> --file <picture or clip> [--frame F] [--near ID | --below ID] [--link ID]...
showby map edit <map> <id> "<words>" | edit <map> <id> --file <file> | edit <map> <frame id> "<title>"
showby map move <map> <id> (--near ID | --below ID | --frame F | --out | --at X,Y)
showby map link <map> <id> <id>
showby map unlink <map> <id> <id> | unlink <map> <link id>
showby map frame <map> "<title>" [<id>...] [--at X,Y]
showby map remove <map> <id>...
showby map restore <map> <id>...
showby map apply <map> <file.json | ->"#;

const COMMANDS: [&str; 10] = [
    "show", "add", "edit", "move", "link", "unlink", "frame", "remove", "restore", "apply",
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
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

fn round(v: &Value) -> i64 {
    (v.as_f64().unwrap_or(0.) + 0.5).floor() as i64
}

/// A value as a template literal prints it, with "undefined" for what is missing.
fn js(v: &Value) -> String {
    match v {
        Value::Null => "undefined".into(),
        Value::String(s) => s.clone(),
        _ => v.to_string(),
    }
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
    let linked: Vec<_> = live_links(map, all)
        .iter()
        .filter_map(|l| {
            if l["from"] == note["id"] {
                Some(format!("#{}", l["to"]))
            } else if l["to"] == note["id"] {
                Some(format!("#{}", l["from"]))
            } else {
                None
            }
        })
        .collect();
    let file = &note["file"];
    let head: Vec<String> = if file.is_object() {
        let length = match file["duration"].as_f64() {
            Some(d) if d != 0. => format!(" ({} s)", round(&file["duration"])),
            _ => String::new(),
        };
        vec![format!(
            "{} {}{length}",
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
        meta.push(format!("linked to {}", linked.join(", ")));
    }
    meta.push(place(note));
    let mut out = vec![format!("  {:<5}{}", format!("#{}", note["id"]), head[0])];
    out.extend(head[1..].iter().map(|l| format!("       {l}")));
    out.push(format!("       {}", meta.join(" · ")));
    out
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
            r#"Frame #{} "{}", {} · {}"#,
            frame["id"],
            text(&frame["title"]),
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
                format!(", linked to {}", links.join(", "))
            };
            format!("added note #{id} {at}{linked}")
        }
        "edit" if frame.is_some() => format!(r#"renamed frame #{id} to "{}""#, title(id)),
        "edit" => format!("changed note #{id}"),
        "move" if frame.is_some() => format!("moved frame #{id} with its notes"),
        "move" => format!("moved note #{id}, now {at}"),
        "link" => {
            let link = find("links").unwrap_or(&Value::Null);
            format!(
                "linked #{} and #{} (link #{id})",
                js(&link["from"]),
                js(&link["to"])
            )
        }
        "unlink" => format!("removed link #{id}"),
        "frame" => format!(
            r#"made frame #{id} "{}" around {}"#,
            title(id),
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

/// The type a picture or clip says it is in its first bytes, then by its name, and a picture's pixels.
fn probe(path: &Path) -> (String, Option<(u32, u32)>) {
    let mut head = vec![];
    let _ = fs::File::open(path).and_then(|f| f.take(65536).read_to_end(&mut head));
    let h = head.as_slice();
    let is = |o: usize, s: &[u8]| h.get(o..o + s.len()) == Some(s);
    let u16 = |o: usize, le: bool| {
        let b = [*h.get(o)?, *h.get(o + 1)?];
        Some(u32::from(if le {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        }))
    };
    let u32 = |o: usize, le: bool| {
        let b: [u8; 4] = h.get(o..o + 4)?.try_into().ok()?;
        Some(if le {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    let by_name = match ext.as_str() {
        "png" | "gif" | "webp" | "avif" | "bmp" => format!("image/{ext}"),
        "jpg" | "jpeg" => "image/jpeg".into(),
        "svg" => "image/svg+xml".into(),
        "ico" => "image/x-icon".into(),
        "mp4" | "m4v" => "video/mp4".into(),
        "mov" => "video/quicktime".into(),
        "webm" => "video/webm".into(),
        "mkv" => "video/x-matroska".into(),
        "ogv" => "video/ogg".into(),
        "" => String::new(),
        _ => "other".into(),
    };
    let lower = String::from_utf8_lossy(&h[if is(0, b"\xef\xbb\xbf") { 3 } else { 0 }..])
        .chars()
        .take(4096)
        .collect::<String>()
        .trim_start()
        .to_lowercase();
    // Where `<name` first stands as a whole tag name.
    let tag = |t: &str| {
        lower
            .match_indices(t)
            .map(|(i, _)| i)
            .find(|i| lower[i + t.len()..].starts_with(|c: char| c == '>' || c.is_whitespace()))
    };
    let mime = if h.len() < 4 {
        ""
    } else if is(4, b"ftyp") {
        let end = h.len().min(u32(0, false).unwrap_or(0) as usize);
        let brands: Vec<_> = (8..)
            .step_by(4)
            .filter(|&o| o != 12)
            .take_while(|&o| o + 4 <= end)
            .map(|o| &h[o..o + 4])
            .collect();
        let major = brands.first().copied().unwrap_or_default();
        if major == b"avif" || major == b"avis" || brands.contains(&b"avif".as_slice()) {
            "image/avif"
        } else if [b"heic", b"heix", b"mif1", b"msf1"]
            .iter()
            .any(|b| major == *b)
        {
            "image/heic"
        } else if major == b"qt  " {
            "video/quicktime"
        } else if [b"M4A ", b"M4B ", b"M4P ", b"F4A ", b"F4B "]
            .iter()
            .any(|b| major == *b)
            || ext == "m4a"
        {
            "audio/mp4"
        } else {
            "video/mp4"
        }
    } else if is(0, b"RIFF") && is(8, b"WEBP") {
        "image/webp"
    } else if (is(0, b"RIFF") || is(0, b"RF64")) && is(8, b"WAVE") {
        "audio/wav"
    } else if is(0, b"fLaC") {
        "audio/flac"
    } else if is(0, b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if is(0, b"\xff\xd8\xff") {
        "image/jpeg"
    } else if is(0, b"GIF87a") || is(0, b"GIF89a") {
        "image/gif"
    } else if is(0, b"%PDF-") {
        "application/pdf"
    } else if is(0, b"glTF") || is(0, b"\0asm") {
        "application/octet-stream"
    } else if ["moov", "mdat", "wide", "pnot"]
        .iter()
        .any(|t| is(4, t.as_bytes()))
        && u32(0, false) >= Some(8)
    {
        "video/quicktime"
    } else if !lower.starts_with('<') {
        ""
    } else if lower.starts_with("<!doctype html") || tag("<html").is_some_and(|i| i == 0) {
        "text/html"
    } else if tag("<svg").is_some() && tag("<html").is_none() {
        "image/svg+xml"
    } else if ["<html", "<head", "<body"].iter().any(|t| tag(t).is_some()) {
        "text/html"
    } else {
        ""
    };
    let size = match mime {
        "image/png" => u32(16, false).zip(u32(20, false)),
        "image/gif" => u16(6, true).zip(u16(8, true)),
        "image/webp" if is(12, b"VP8X") => {
            let u24 = |o| Some(u32(o, true)? & 0xff_ffff);
            u24(24).zip(u24(27)).map(|(w, h)| (w + 1, h + 1))
        }
        "image/webp" if is(12, b"VP8L") => {
            u32(21, true).map(|b| ((b & 0x3fff) + 1, ((b >> 14) & 0x3fff) + 1))
        }
        "image/webp" if is(12, b"VP8 ") => u16(26, true)
            .zip(u16(28, true))
            .map(|(w, h)| (w & 0x3fff, h & 0x3fff)),
        "image/jpeg" => {
            let mut o = 2;
            let mut found = None;
            while o + 9 < h.len() {
                let marker = h[o + 1];
                if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
                    found = u16(o + 7, false).zip(u16(o + 5, false));
                    break;
                }
                o += 2 + u16(o + 2, false).unwrap_or(0) as usize;
            }
            found
        }
        _ => None,
    };
    let mime = if mime.is_empty() {
        by_name
    } else {
        mime.into()
    };
    (mime, size.filter(|&(w, h)| w > 0 && h > 0))
}

/// Pictures and clips go up as an ask's files do; anything else is refused.
fn upload(client: &Client, name: &str) -> Result<Value> {
    let path = ask::check_file(name)?;
    let base = path.file_name().unwrap_or_default().to_string_lossy();
    let (mime, size) = probe(&path);
    if !mime.starts_with("image/") && !mime.starts_with("video/") {
        return Err(Exit::refused(format!(
            "{base} is not a picture or a clip, which is all a map shows. Show it in an ask (showby ask), or put its words in a note."
        )));
    }
    let (input, _) = ask::upload_file(client, &path, true)?;
    let mut file = json!({"name": input["name"], "blob": input["blob"]});
    if let Some((w, h)) = size {
        file["width"] = json!(w);
        file["height"] = json!(h);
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
        "add" => &["ref", "text", "file?", "frame", "near", "below", "link 20", "x", "y"],
        "edit" => &["id!", "text", "title", "file?"],
        "move" => &["id!", "x", "y", "near", "below", "frame?"],
        "link" => &["ref", "from!", "to!"],
        "unlink" => &["id", "from", "to"],
        "frame" => &["ref", "title!", "notes 2000", "x", "y"],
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
            "ref" | "x" | "y" | "text" | "title" => key,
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
        let response = match &project {
            Some(p) => client.post("listMaps", json!({"project": p}))?,
            None => client.empty("listMaps")?,
        };
        let maps = list(&response["maps"]);
        if args.has("json") {
            return output(&json!({"maps": maps}));
        }
        if maps.is_empty() {
            let within = project.map_or(String::new(), |p| format!(" in {}", text(&p)));
            println!(
                r#"No maps{within} yet. The first edit that names one makes it, such as: showby map add plan "First note""#
            );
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
    let map = trim(map);
    if map.is_empty() || map.chars().count() > 60 || map.contains(['/', '*']) {
        return Err(Exit::error(format!(
            r#""{map}" is not a map name: 1 to 60 characters with no "/" or "*"."#
        )));
    }
    let (project, lane) = (text(&at_place["project"]), text(&at_place["lane"]));
    let place = json!({"project": project, "map": map});
    let client = Client::connect()?;
    let key = format!("{} {project}/{map} {lane}", client.url);

    if sub == "show" {
        let view = client.post("getMap", place).map_err(|e| {
            if e.kind == "not_found" && !args.has("json") {
                Exit::refused(format!(
                    r#"There is no map {project}/{map} yet. Its first edit makes it, such as: showby map add {project}/{map} "First note""#
                ))
            } else {
                e
            }
        })?;
        remember(&key, &view["rev"]);
        if args.has("json") {
            return output(&view);
        }
        println!("{}", print_map(&view).join("\n"));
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
            if words.is_empty() == args.get("file").is_none() {
                return Err(Exit::error(if words.is_empty() {
                    format!(
                        "showby map add needs the note's words, or --file. {}",
                        usage(sub)
                    )
                } else {
                    "A note is words or a file, not both. Add the words as a note of their own with --link to the picture.".into()
                }));
            }
            let mut edit = json!({"op": "add"});
            if let Some(words) = words.first() {
                edit["text"] = json!(words);
            }
            if let Some(file) = args.get("file") {
                edit["file"] = upload(&client, file)?;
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
            if let Some(file) = args.get("file") {
                edits.push(json!({"op": "edit", "id": id, "file": upload(&client, file)?}));
            } else {
                need(2, "the new words, in quotes")?;
                if words.len() > 2 {
                    return Err(Exit::error(format!(
                        r#"Put the new words in one pair of quotes: showby map edit {name} {} "{}""#,
                        words[0],
                        words[1..].join(" ")
                    )));
                }
                let view = client.post("getMap", place.clone())?;
                let is_frame = list(&view["frames"]).iter().any(|f| f["id"] == id);
                let is_file = list(&view["notes"])
                    .iter()
                    .any(|n| n["id"] == id && n["file"].is_object());
                let mut edit = json!({"op": "edit", "id": id});
                edit[if is_frame || is_file { "title" } else { "text" }] = json!(words[1]);
                edits.push(edit);
            }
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
            let parsed = schema::parse(&String::from_utf8_lossy(&bytes)).map_err(|e| {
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

    let read = reads()[&key].clone();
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
    }
    if args.has("json") {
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
    println!("on {project}/{map}, as {me}");
    Ok(())
}
