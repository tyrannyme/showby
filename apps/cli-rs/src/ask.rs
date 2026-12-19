use crate::{
    Args, Exit, Result, Value, api::Client, config, count, json, letters, list, output, pair,
    record, text, wake,
};
use ring::digest;
use std::{
    fs::{self, File},
    io::{Read, Seek},
    path::{Path, PathBuf},
};

const MIB: u64 = 1024 * 1024;
const PART: u64 = 32 * MIB;

pub fn check_file(name: &str) -> Result<PathBuf> {
    let path = config::absolute(name);
    if !path.exists() {
        return Err(Exit::error(format!(
            "There is no file at {name}. Check the path and ask again."
        )));
    }
    if !path.is_file() {
        let example = if name == "." {
            PathBuf::from("a.png")
        } else {
            Path::new(name).join("a.png")
        };
        return Err(Exit::error(format!(
            "{name} is a folder, not a file. Name the files in it one by one, such as {}.",
            example.display()
        )));
    }
    if File::open(&path).is_err() {
        return Err(Exit::error(format!(
            "The file {name} cannot be read; check its permissions, or send another file."
        )));
    }
    Ok(path)
}

fn hex(digest: digest::Digest) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for byte in digest.as_ref() {
        write!(out, "{byte:02x}").unwrap();
    }
    out
}

pub fn digest_bytes(bytes: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, bytes))
}

pub fn sha256(file: &mut File) -> Result<String> {
    let mut hash = digest::Context::new(&digest::SHA256);
    let mut buf = [0; 65536];
    loop {
        let len = file.read(&mut buf)?;
        if len == 0 {
            break;
        }
        hash.update(&buf[..len]);
    }
    Ok(hex(hash.finish()))
}

fn send_parts(
    client: &Client,
    file: &mut File,
    size: u64,
    progress: Option<&str>,
    blob: &str,
) -> Result {
    file.rewind()?;
    let mut parts = vec![];
    let mut bytes = vec![0; PART as usize];
    let mut sent = 0;
    while sent < size {
        let len = PART.min(size - sent) as usize;
        let part = &mut bytes[..len];
        file.read_exact(part)?;
        let sha = digest_bytes(part);
        let path = format!("blobs/{sha}?part");
        if !client.exists(&path)? {
            client.put(&path, part)?;
        }
        parts.push(sha);
        sent += len as u64;
        if size >= 64 * MIB
            && let Some(name) = progress
        {
            eprintln!(
                "uploading {name}: {} of {} MB",
                (sent + MIB / 2) / MIB,
                (size + MIB / 2) / MIB
            );
        }
    }
    client.post(&format!("{blob}/join"), json!({"parts":parts}))?;
    Ok(())
}

pub fn upload(client: &Client, path: &Path) -> Result<(Value, bool)> {
    upload_file(client, path, false)
}

pub fn upload_file(client: &Client, path: &Path, progress: bool) -> Result<(Value, bool)> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let report = progress.then_some(name.as_ref());
    let sha = sha256(&mut file)?;
    let blob = format!("blobs/{sha}");
    let uploaded = !client.exists(&blob)?;
    if uploaded {
        if size <= PART {
            file.rewind()?;
            let mut bytes = vec![0; size as usize];
            file.read_exact(&mut bytes)?;
            client.put(&blob, &bytes)?;
        } else if let Err(e) = send_parts(client, &mut file, size, report, &blob) {
            if e.kind != "missing_blob" {
                return Err(e);
            }
            send_parts(client, &mut file, size, report, &blob)?;
        }
    }
    let mut input = json!({"name":name,"blob":sha});
    if let Some(ext) = path.extension().and_then(|s| s.to_str())
        && let Some((_, mime)) = include_str!("../assets/mime.txt")
            .lines()
            .filter_map(|line| line.split_once(' '))
            .find(|(key, _)| key.eq_ignore_ascii_case(ext))
    {
        input["mime"] = json!(mime);
    }
    Ok((input, uploaded))
}

fn samples() -> Result<Vec<PathBuf>> {
    let dir = config::home().join("try");
    fs::create_dir_all(&dir)?;
    [
        (
            "picture.svg",
            include_bytes!("../assets/picture.svg").as_slice(),
        ),
        ("clip.svg", include_bytes!("../assets/clip.svg").as_slice()),
        (
            "sound.svg",
            include_bytes!("../assets/sound.svg").as_slice(),
        ),
    ]
    .into_iter()
    .map(|(name, bytes)| {
        let path = dir.join(name);
        fs::write(&path, bytes)?;
        Ok(path)
    })
    .collect()
}

pub fn icon_command(project: &str) -> String {
    let literal = project
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "_.,:+@%=-".contains(c));
    let quoted = if literal {
        project.into()
    } else {
        format!("'{}'", project.replace('\'', "'\\''"))
    };
    format!("showby project icon <file> --project {quoted}")
}

fn icon_hint(url: &str, project: &str) {
    let path = config::home().join("icon-hints.json");
    let mut seen = config::load(&path)
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let key = format!("{url} {project}");
    let now = config::now();
    if now - config::millis(&seen[&key]) < 86_400_000 {
        return;
    }
    seen[key] = json!(config::date(now));
    if config::save(&path, &seen).is_ok() {
        eprintln!(
            "{project} has no icon in the person's queue yet. Add one with: {}",
            icon_command(project)
        );
    }
}

fn question<'a>(cmd: &str, args: &'a Args) -> Result<&'a str> {
    let q = args.first();
    let files = args.words.len() > 1;
    match cmd {
        "try" => Ok("Which kind of work should your agents show you here first?"),
        "fyi" => {
            let n = q.trim().encode_utf16().count();
            if n == 0 {
                return Err(Exit::error(
                    r#"showby fyi needs one short line, such as: showby fyi "Title screen merged: loads in 0.4 s""#,
                ));
            }
            if n > 280 {
                return Err(Exit::refused(format!(
                    "An fyi is one line of at most 280 characters; this one has {n}. Say what happened in one short sentence, and show the rest as a file."
                )));
            }
            Ok(q.trim())
        }
        _ if args.has("quick") && args.has("options") => Err(Exit::error(
            "A quick ask shows one file at most, so it has no --options. Give its two answers with --choice, or none for Yes and No.",
        )),
        _ if q.trim().is_empty() || (!files && !args.has("choice") && !args.has("quick")) => Err(Exit::error(
            r#"showby ask needs a question and at least one file, such as: showby ask "Which logo?" a.png b.png
A decision in words needs no file when it names its choices: showby ask "Ship it today?" --choice Yes --choice No
To tell the person something with nothing to answer, send an fyi: showby fyi "<line>""#,
        )),
        _ if !files && args.has("options") => Err(Exit::error(
            "--options makes each file a choice, but there are no files.",
        )),
        _ => Ok(q),
    }
}

pub fn submit(cmd: &str, args: &Args) -> Result {
    let sample = cmd == "try";
    let fyi = cmd == "fyi";
    let q = question(cmd, args)?;
    let after = args.optional_id("after", if fyi { "an fyi's id" } else { "an ask id" })?;
    let paths = if sample {
        samples()?
    } else {
        args.words[1..]
            .iter()
            .map(|s| check_file(s))
            .collect::<Result<Vec<_>>>()?
    };
    let mut labels = args.all("label").to_vec();
    if labels.len() > paths.len() {
        return Err(Exit::error(format!(
            "There are {} for {}; give one per file at most.",
            count(labels.len(), "--label value"),
            count(paths.len(), "file")
        )));
    }
    let mut choices = vec![];
    if args.has("options") || sample {
        for index in 0..paths.len() {
            if index >= labels.len() {
                labels.push(char::from_u32(65 + index as u32).unwrap_or('?').to_string());
            }
            choices.push(json!({"label":labels[index],"file":index}));
        }
    }
    choices.extend(args.all("choice").iter().map(|s| json!({"label":s})));
    let quick = cmd == "ask" && args.has("quick");
    if cmd == "ask" && !quick {
        let length = q.trim().encode_utf16().count();
        if length > 140 {
            eprintln!(
                "warning: The question is {length} characters. The person answers at a glance: ask one thing in one short sentence, and put context in --note."
            );
        }
        if choices.is_empty() {
            eprintln!(
                "warning: This ask offers no choices, so the person must type an answer. For a yes-or-no question add --choice Yes --choice No; to pick among the files add --options."
            );
        }
    }
    let mut input = config::location(args)?;
    let client = Client::connect()?;
    let mut files = vec![];
    let mut uploaded = vec![];
    for (index, path) in paths.iter().enumerate() {
        let (mut file, sent) = upload_file(&client, path, true)?;
        if let Some(label) = labels.get(index).filter(|s| !s.is_empty()) {
            file["label"] = json!(label);
        }
        if sent {
            uploaded.push(file["name"].clone());
        }
        files.push(file);
    }
    input["kind"] = json!(if fyi {
        "fyi"
    } else if quick {
        "quick"
    } else {
        "ask"
    });
    input["question"] = json!(q);
    input["files"] = Value::Array(files);
    if sample {
        input["note"] = json!(
            "A sample ask made by showby try. Pick one, and the answer goes back to the agent that asked."
        );
        input["thing"] = json!("showby-try");
    }
    for key in ["note", "thing"] {
        if let Some(s) = args.get(key).filter(|s| !s.is_empty()) {
            input[key] = json!(s);
        }
    }
    if let Some(id) = after {
        input["after"] = json!(id);
    }
    // The sample is the same three pictures every time, and meant to be tried more than once.
    if sample || args.has("again") {
        input["again"] = json!(true);
    }
    if !choices.is_empty() {
        input["choices"] = Value::Array(choices);
    }
    let mut result = client.post("ask", input).map_err(|e| {
        // A Showby from before quick asks refuses the kind it does not know.
        if quick && e.kind == "invalid" && e.message.contains("kind") {
            Exit::refused(format!(
                "The Showby at {} is too old to take a quick ask. Update it, or ask without --quick.",
                client.url
            ))
        } else {
            e
        }
    })?;
    let created = &result["ask"];
    let id = created["id"]
        .as_i64()
        .ok_or_else(|| Exit::error("Showby returned an invalid ask."))?;
    if fyi && created["kind"] != "fyi" {
        let withdrawn = client.post("withdraw", json!({"id":id}));
        let reason = format!("The Showby at {} is too old to take an fyi.", client.url);
        if withdrawn.is_ok_and(|a| a["id"] == id && a["state"] == "withdrawn") {
            return Err(Exit::refused(format!(
                "{reason} The CLI withdrew ask {id}. Update the server, then send the fyi again."
            )));
        }
        return Err(Exit::refused(format!(
            "{reason} It created ask {id} instead. Withdrawal could not be confirmed. Run showby withdraw {id} to take it back."
        )));
    }
    for warning in list(&result["warnings"]) {
        eprintln!("warning: {}", text(warning));
    }
    let wake = args
        .get("wake")
        .filter(|s| !s.is_empty())
        .map(|cmd| wake::add(&client, created, cmd))
        .transpose()?;
    if !args.has("json") {
        println!("{}\n  lane: {}", record::state(created), pair(created));
        if !list(&created["choices"]).is_empty() {
            println!("  choices: {}", record::labels(created));
        }
        for old in list(&result["replaced"]) {
            println!("  replaces ask {old}");
        }
        if let Some(path) = &wake {
            println!("  wake: runs when the answer arrives ({})", path.display());
        }
        if sample {
            println!(
                "\nThis is a sample ask. Answer it at {}: press A, B or C, or click one.",
                client.url
            );
            if args.has("wait") {
                println!("Waiting for the answer here.");
            } else {
                println!(
                    "The answer comes back here. Wait for it with: showby wait --ask {id}\nor read it later with: showby answers"
                );
            }
        }
    }
    if !fyi && result["projectIcon"] == "none" {
        icon_hint(&client.url, text(&created["project"]));
    }
    result["uploaded"] = Value::Array(uploaded);
    if let Some(path) = wake {
        result["wake"] = json!({"file":path});
    }
    if sample {
        result["page"] = json!(client.url);
    }
    if args.has("wait") {
        letters::after_submit(&client, args, result)
    } else if args.has("json") {
        output(&result)
    } else {
        Ok(())
    }
}
