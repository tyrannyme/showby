use crate::{
    Args, Exit, Result, Value, api::Client, args::to_fixed, config, count, js_len, js_trim, json,
    letters, list, media, output, pair, record, text, wake,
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
    upload_file(client, path, None, false, false)
}

/// Uploads one file and returns its input: its name, blob, type by name, label and, for a clip
/// when `poster` is set, the still made beside it.
pub fn upload_file(
    client: &Client,
    path: &Path,
    label: Option<&str>,
    progress: bool,
    poster: bool,
) -> Result<(Value, bool)> {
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
    let mime = mime_by_name(path);
    if let Some(mime) = mime {
        input["mime"] = json!(mime);
    }
    if let Some(label) = label.filter(|s| !s.is_empty()) {
        input["label"] = json!(label);
    }
    if poster
        && mime.is_some_and(|m| m.starts_with("video/"))
        && let Some(still) = media::make_poster(path)
    {
        let sha = digest_bytes(&still);
        let blob = format!("blobs/{sha}");
        if !client.exists(&blob)? {
            client.put(&blob, &still)?;
        }
        input["poster"] = json!(sha);
    }
    Ok((input, uploaded))
}

/// The type the reference runtime gives a file by its name.
fn mime_by_name(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?;
    include_str!("../assets/mime.txt")
        .lines()
        .filter_map(|line| line.split_once(' '))
        .find(|(key, _)| key.eq_ignore_ascii_case(ext))
        .map(|(_, mime)| mime)
}

/// Refuses, before anything is uploaded, what would show the person nothing: a clip whose video
/// browsers cannot play (read from its container's header), or a PNG with no visible pixel. One
/// it cannot read, or whose codec is not known here, goes through.
pub fn check_takes(paths: &[PathBuf], quick: bool) -> Result<Vec<media::Probed>> {
    let mut probes = vec![];
    for path in paths {
        let probed = media::probe(path);
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let stem = media::stem(&name);
        if probed.mime.as_deref() == Some("image/png")
            && media::fully_transparent(&fs::read(path).unwrap_or_default())
        {
            return Err(Exit::refused(format!(
                "Every pixel of {name} is fully transparent (alpha 0), so the person would see an empty picture. A screenshot often keeps an unused alpha channel this way.\nDrop the alpha channel and send that instead, such as:\n  ffmpeg -i {name} -pix_fmt rgb24 {stem}-opaque.png\n  magick in.png -alpha off out.png"
            )));
        }
        // The server refuses it too; saying so here saves the upload.
        if quick && let Some(seconds) = probed.duration.filter(|&d| d > 15.) {
            return Err(Exit::refused(format!(
                "A quick clip or sound is at most 15 s; {name} is {} s. Cut it shorter, or ask without --quick.",
                to_fixed(seconds, 1)
            )));
        }
        if let Some(video) = &probed.video
            && let Some((codec, false)) = media::video_codec(video)
        {
            return Err(Exit::refused(format!(
                "{name} is {codec} video ({video}), which browsers cannot play, so the person would see \"This browser cannot play {name}\".\nEncode it as H.264, VP9 or AV1 and send that instead, such as:\n  ffmpeg -i {name} -c:v libopenh264 -pix_fmt yuv420p {stem}-h264.mp4   (or -c:v libx264)\n  ffmpeg -i {name} -c:v libvpx-vp9 {stem}.webm"
            )));
        }
        probes.push(probed);
    }
    Ok(probes)
}

/// The bitrate warnings, before connecting.
pub fn warn_bitrates(paths: &[PathBuf], probes: &[media::Probed]) {
    for (path, probed) in paths.iter().zip(probes) {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let size = fs::metadata(path).map_or(0, |m| m.len());
        if let Some(warning) = media::bitrate_warning(&name, size, probed) {
            eprintln!("{warning}");
        }
    }
}

/// Moves each clip's index to the front where it must, then uploads every file with its label
/// and, for a clip, its still. Returns each file's input and whether its bytes went up.
pub fn upload_takes(
    client: &Client,
    paths: &[PathBuf],
    probes: &[media::Probed],
    labels: &[String],
) -> Result<Vec<(Value, bool)>> {
    let (ready, _copies) = media::ready_clips(paths, probes)?;
    ready
        .iter()
        .enumerate()
        .map(|(i, path)| upload_file(client, path, labels.get(i).map(String::as_str), true, true))
        .collect()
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
            let n = js_len(js_trim(q));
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
            Ok(js_trim(q))
        }
        _ if args.has("quick") && args.has("options") => Err(Exit::error(
            "A quick ask shows one file at most, so it has no --options. Give its two answers with --choice, or none for Yes and No.",
        )),
        _ if args.has("quick") && args.has("multi") => Err(Exit::error(
            "A quick ask takes one of two answers, so it has no --multi. To let the person pick several, ask without --quick.",
        )),
        _ if js_trim(q).is_empty() || (!files && !args.has("choice") && !args.has("quick")) => {
            Err(Exit::error(
                r#"showby ask needs a question and at least one file, such as: showby ask "Which logo?" a.png b.png
A decision in words needs no file when it names its choices: showby ask "Ship it today?" --choice Yes --choice No
To tell the person something with nothing to answer, send an fyi: showby fyi "<line>""#,
            ))
        }
        _ if !files && args.has("options") => Err(Exit::error(
            "--options makes each file a choice, but there are no files.",
        )),
        _ => Ok(q),
    }
}

/// Pairs each --about with what was named just before it: a file, a --label (which names the
/// file of its turn) or a --choice. Returns the descriptions of the files and of the choices.
type Abouts = (Vec<Option<String>>, Vec<Option<String>>);
fn abouts(args: &Args) -> Result<Abouts> {
    let mut files: Vec<Option<String>> = vec![];
    let mut choices: Vec<Option<String>> = vec![];
    let mut positionals = 0;
    let mut labels = 0;
    // Which list, its index, and the option's name.
    let mut target: Option<(bool, usize, String)> = None;
    for (key, value) in &args.order {
        match key.as_str() {
            "" => {
                // The first is the question.
                positionals += 1;
                if positionals > 1 {
                    target = Some((true, positionals - 2, value.clone()));
                }
            }
            "label" => {
                target = Some((true, labels, format!("--label {value}")));
                labels += 1;
            }
            "choice" => {
                target = Some((false, choices.len(), format!("--choice {value}")));
                choices.push(None);
            }
            "about" => {
                let text = js_trim(value);
                let Some((is_file, index, name)) = &target else {
                    return Err(Exit::error(
                        "--about describes the option just before it, but nothing comes before this one. Put it right after a file, a --label or a --choice.",
                    ));
                };
                let list = if *is_file { &mut files } else { &mut choices };
                if list.len() <= *index {
                    list.resize(index + 1, None);
                }
                if list[*index].is_some() {
                    return Err(Exit::error(format!(
                        "{name} has two --about; give each option one short description."
                    )));
                }
                if text.is_empty() {
                    return Err(Exit::error(format!("The --about after {name} is empty.")));
                }
                if js_len(text) > 120 {
                    return Err(Exit::refused(format!(
                        "The --about after {name} is {} characters; an option's description is at most 120. Say what picking it means in one short line, and put what the options share in --note.",
                        js_len(text)
                    )));
                }
                list[*index] = Some(text.into());
            }
            _ => (),
        }
    }
    Ok((files, choices))
}

/// Whitespace as JavaScript's `\s` knows it.
fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// Whether the note seems to go through the options one by one, as in "A: … B: …".
fn note_lists_options(note: &str, choices: &[Value]) -> bool {
    let fold = |c: char| {
        let mut upper = c.to_uppercase();
        match (upper.next(), upper.next()) {
            (Some(u), None) => u,
            _ => c,
        }
    };
    let chars: Vec<char> = note.chars().collect();
    let names_at = |name: &str, at: usize| {
        let name: Vec<char> = name.chars().collect();
        at + name.len() + 1 < chars.len()
            && name
                .iter()
                .zip(&chars[at..])
                .all(|(a, b)| fold(*a) == fold(*b))
            && matches!(chars[at + name.len()], ':' | ')')
            && js_space(chars[at + name.len() + 1])
    };
    let listed = choices.iter().enumerate().filter(|(i, choice)| {
        let letter = char::from_u32(65 + *i as u32).unwrap_or('?').to_string();
        let names = [letter.as_str(), text(&choice["label"])];
        (0..chars.len()).any(|at| {
            (at == 0 || js_space(chars[at - 1]) || chars[at - 1] == '(')
                && names.iter().any(|name| names_at(name, at))
        })
    });
    listed.count() >= 2
}

/// What would make the ask quicker to answer, said before it is sent.
fn advice(q: &str, choices: &[Value], note: Option<&str>) {
    let length = js_len(js_trim(q));
    if length > 140 {
        eprintln!(
            "warning: The question is {length} characters. The person answers at a glance: ask one thing in one short sentence, and put context in --note."
        );
    }
    if let Some(note) = note.filter(|n| !n.is_empty())
        && choices.len() >= 2
        && note_lists_options(note, choices)
    {
        eprintln!(
            "warning: The note seems to describe the options one by one (\"A: …, B: …\"). Put what each one means in an --about right after it, and keep the note to what they share and what the answer decides."
        );
    }
    if choices.is_empty() {
        eprintln!(
            "warning: This ask offers no choices, so the person must type an answer. For a yes-or-no question add --choice Yes --choice No; to pick among the files add --options."
        );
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
    let (file_about, choice_about) = if cmd == "ask" {
        abouts(args)?
    } else {
        (vec![], vec![])
    };
    if !args.has("options") && file_about.iter().any(Option::is_some) {
        return Err(Exit::error(
            "--about after a file describes it as an option, so add --options. To describe a named choice, put --about right after its --choice.",
        ));
    }
    let described = |mut choice: Value, about: Option<&Option<String>>| {
        if let Some(Some(text)) = about {
            choice["description"] = json!(text);
        }
        choice
    };
    let mut choices = vec![];
    if args.has("options") || sample {
        for index in 0..paths.len() {
            if index >= labels.len() {
                labels.push(char::from_u32(65 + index as u32).unwrap_or('?').to_string());
            }
            let choice = json!({"label":labels[index],"file":index});
            choices.push(described(choice, file_about.get(index)));
        }
    }
    for (i, label) in args.all("choice").iter().enumerate() {
        choices.push(described(json!({"label":label}), choice_about.get(i)));
    }
    let multi = cmd == "ask" && args.has("multi");
    if multi && choices.len() < 2 {
        return Err(Exit::error(format!(
            "--multi lets the person pick several choices, but this ask has {}. Offer at least two with --choice, or the files with --options.",
            count(choices.len(), "choice")
        )));
    }
    let quick = cmd == "ask" && args.has("quick");
    if cmd == "ask" && !quick {
        advice(q, &choices, args.get("note"));
    }
    let snooze = if cmd == "ask" && (args.has("snooze-until") || args.has("snooze-for")) {
        Some(crate::snooze::time(
            "ask",
            args.get("snooze-until"),
            args.get("snooze-for"),
            ("--snooze-until", "--snooze-for"),
            chrono::Local::now(),
        )?)
    } else {
        None
    };
    if cmd == "ask" && args.has("wake") && args.has("no-wake") {
        return Err(Exit::error("Give --wake COMMAND or --no-wake, not both."));
    }
    let mut input = config::location(args)?;
    let session = if cmd == "ask" { wake::session() } else { None };
    let fallback = if cmd == "ask" && !args.has("wake") && !args.has("no-wake") {
        wake::default_for(&input, session.as_ref())
    } else {
        None
    };
    let probes = check_takes(&paths, quick)?;
    if let Some(message) = media::silent_sounds(&paths, &probes) {
        return Err(Exit::refused(message));
    }
    warn_bitrates(&paths, &probes);
    let client = Client::connect()?;
    let mut files = vec![];
    let mut uploaded = vec![];
    for (file, sent) in upload_takes(&client, &paths, &probes, &labels)? {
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
    if multi {
        input["multi"] = json!(true);
    }
    if let Some(time) = &snooze {
        for (key, name) in [("until", "snoozeUntil"), ("minutes", "snoozeMinutes")] {
            if let Some(value) = time.get(key) {
                input[name] = value.clone();
            }
        }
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
    // A Showby from before fyis reads one as an ask, and one from before several picks lets the
    // person pick one; take it back at once.
    let too_old = if fyi && created["kind"] != "fyi" {
        Some("an fyi")
    } else if multi && created["multi"] != true {
        Some("an ask with several picks")
    } else if snooze.is_some() && created["snoozedUntil"].is_null() {
        Some("an ask made put back")
    } else {
        None
    };
    if let Some(what) = too_old {
        let withdrawn = client.post("withdraw", json!({"id":id}));
        let reason = format!("The Showby at {} is too old to take {what}.", client.url);
        if withdrawn.is_ok_and(|a| a["id"] == id && a["state"] == "withdrawn") {
            return Err(Exit::refused(format!(
                "{reason} The CLI withdrew ask {id}. Update the server, then send it again."
            )));
        }
        return Err(Exit::refused(format!(
            "{reason} It created ask {id} instead. Withdrawal could not be confirmed. Run showby withdraw {id} to take it back."
        )));
    }
    for warning in list(&result["warnings"]) {
        eprintln!("warning: {}", text(warning));
    }
    let command = args
        .get("wake")
        .map(String::from)
        .or_else(|| fallback.as_ref().map(|(command, _)| command.clone()))
        .filter(|s| !s.is_empty());
    let from = fallback.as_ref().map(|(_, from)| from.as_str());
    // The thread the wake sends to reads the answer, and is rung once while it has anything
    // unread; without one, the session that asked reads it.
    let thread = command.as_deref().and_then(wake::thread_of);
    let asker = session.as_ref().map(|s| s.id.clone());
    let reader = thread.as_ref().map(|t| format!("t3:{t}")).or(asker.clone());
    // A token from the environment is this agent's own; the waker and the reader read with it.
    let token = client
        .token
        .clone()
        .filter(|t| Some(t) == config::var("SHOWBY_TOKEN").as_ref());
    if let Some(reader) = &reader {
        wake::remember_reader(&client.url, created, reader, token.as_deref())?;
    }
    let doorbell = thread.is_some();
    let wake = command
        .map(|cmd| wake::add(&client, created, &cmd, reader.as_deref(), doorbell))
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
            let from = from.map_or(String::new(), |f| format!("{f}, "));
            let when = if doorbell {
                "rung when the answer arrives, unless it was rung for something it has not read"
            } else {
                "runs when the answer arrives"
            };
            println!("  wake: {from}{when} ({})", path.display());
            if reader != asker
                && let Some(thread) = &thread
            {
                println!("  read by: T3 Code thread ({thread}), which the wake sends to");
            }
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
        if let Some(from) = from {
            result["wake"]["from"] = json!(from);
        }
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
