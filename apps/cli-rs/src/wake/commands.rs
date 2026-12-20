use super::asker;
use super::store::{self, Claim, Stored};
use crate::{Result, Value, api::Client, config, json, letters, list, pair, text};
use std::{
    env,
    fs::File,
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

pub fn background() -> Result {
    if store::lock()?.is_none() {
        return Ok(());
    }
    let home = config::home();
    let log = home.join("waker.log");
    let file = File::options().create(true).append(true).open(&log)?;
    let mut command = Command::new(env::current_exe()?);
    command
        .arg("waker")
        .env_remove("SHOWBY_TOKEN")
        .env_remove("SHOWBY_WAKE")
        .env("SHOWBY_HOME", std::path::absolute(&home)?)
        .current_dir(&home)
        .stdin(Stdio::null())
        .stdout(file.try_clone()?)
        .stderr(file);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: only the async-signal-safe setsid syscall runs after fork.
        unsafe {
            command.pre_exec(|| rustix::process::setsid().map(|_| ()).map_err(Into::into));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x00000008 | 0x00000200);
    }
    // The parent exits after asking. This worker is deliberately detached.
    let _worker = command.spawn()?;
    eprintln!(
        "Started a waker in the background; its log is {}",
        log.display()
    );
    Ok(())
}

#[cfg(unix)]
fn shell(script: &str) -> Command {
    let mut cmd = Command::new("sh");
    cmd.args(["-c", script]);
    cmd
}
#[cfg(windows)]
fn shell(script: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new(config::var("ComSpec").unwrap_or_else(|| "cmd.exe".into()));
    cmd.args(["/d", "/s", "/c"])
        .raw_arg(format!("\"{script}\""))
        .creation_flags(0x08000000);
    cmd
}

const QUIET_MS: i64 = 30_000;
/// A session rung for something it has not read is rung again for something new only this long
/// after its last ring, so a ring it missed (an interrupted turn, a ring taken as the answer to a
/// question) never silences it for good. Nothing rings without something new.
const RING_AGAIN_MS: i64 = 15 * 60_000;
const MAX_WAIT_MS: i64 = 120_000;
const MAX_ATTEMPTS: u64 = 5;
/// T3 Code takes a message sent to a thread that waits on a question as the answer, so a doorbell
/// asks first and waits while one is open, asking again this often: as long as a batch waits for
/// its answers to stop coming, and cheap, since a check is one short `thread show`.
const QUESTION_MS: i64 = 30_000;
/// How long T3 Code has to say; past it, the doorbell rings as it would without asking.
const QUESTION_CHECK: Duration = Duration::from_secs(5);
/// Why a doorbell waits, in its record.
const OPEN_QUESTION: &str = "the thread's open question";

/// Whether the T3 Code thread a doorbell rings waits on a question now. None when T3 Code cannot
/// say: an older CLI, an error, output it does not understand, or no answer in time.
fn asking_now(cli: &str, thread: &str, cwd: &str) -> Option<bool> {
    let deadline = Instant::now() + QUESTION_CHECK;
    let mut child = shell(&asker::question_check(cli, thread))
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, output) = mpsc::channel();
    thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = sender.send(text);
    });
    let output = output.recv_timeout(QUESTION_CHECK).ok();
    loop {
        match (&output, child.try_wait()) {
            (Some(text), Ok(Some(status))) => {
                return if status.success() {
                    asker::question_open(text)
                } else {
                    None
                };
            }
            (Some(_), Ok(None)) if Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(10))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Wakes with the same command, run the same way, are one batch; a session's doorbell rings once
/// for its answers and its held asks alike.
fn batch_key(w: &Value) -> String {
    if w["doorbell"] == true && w["session"].is_string() {
        return json!([
            w["server"],
            w["token"].as_str().unwrap_or_default(),
            "doorbell",
            w["session"]
        ])
        .to_string();
    }
    json!([
        w["server"],
        w["command"],
        w["cwd"],
        w["token"].as_str().unwrap_or_default(),
        !w["held"].is_null(),
        w["session"].as_str().unwrap_or_default()
    ])
    .to_string()
}

/// "ask 7 in lane p/l", or "asks 7 (p/a), 8 (p/b)" for a batch.
fn asks_of(wakes: &[&Value]) -> String {
    if let [one] = wakes {
        return format!("ask {} in lane {}", one["askId"], pair(one));
    }
    let each: Vec<String> = wakes
        .iter()
        .map(|w| format!("{} ({})", w["askId"], pair(w)))
        .collect();
    format!("asks {}", each.join(", "))
}

/// The answer's words: the text given with or instead of a choice, or a return's reason.
fn note_of(letter: &Value) -> String {
    let answer = &letter["verdict"]["answer"];
    let words = answer
        .as_object()
        .and_then(|a| a.get("text"))
        .filter(|t| !t.is_null())
        .or_else(|| letter.get("reason"));
    match words {
        Some(Value::Null) | None => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

/// SHOWBY_CHOICE: the chosen label, or each pick's on a line of its own.
fn choice_of(letter: &Value) -> String {
    match letter["choiceLabel"].as_str() {
        Some(label) => label.into(),
        None => crate::list(&letter["pickLabels"])
            .iter()
            .map(|label| text(label))
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

/// One line for an ask in SHOWBY_ASKS: `7 in p/l: "Yes", and wrote "Ship it"`.
fn line_of(w: &Value) -> String {
    let at = format!("{} in {}", w["askId"], pair(w));
    let letter = &w["letter"];
    if letter.is_null() {
        return at;
    }
    // A line break in the words is written as \n, so each ask stays on one line.
    let note = note_of(letter).replace("\r\n", "\\n").replace('\n', "\\n");
    if letter["kind"] == "return" {
        let saying = if note.is_empty() {
            String::new()
        } else {
            format!(", saying \"{note}\"")
        };
        return format!("{at}: returned{saying}");
    }
    let names: Vec<&str> = crate::list(&letter["verdict"]["views"])
        .iter()
        .map(|v| text(&v["label"]))
        .collect();
    // Only the names: the views themselves are in SHOWBY_LETTER, so the line stays one answer.
    let views = if names.is_empty() {
        String::new()
    } else {
        format!("; sent with friends' views from {}", names.join(", "))
    };
    // Only the choices remarked on: the remarks themselves are in SHOWBY_LETTER.
    let remarked: Vec<Value> = crate::list(&letter["remarks"])
        .iter()
        .map(|r| r["label"].clone())
        .collect();
    let views = if remarked.is_empty() {
        views
    } else {
        let labels = crate::letters::quoted(&Value::Array(remarked));
        format!("; with remarks on {labels}{views}")
    };
    let wrote = if note.is_empty() {
        String::new()
    } else {
        format!(", and wrote \"{note}\"")
    };
    if let Some(choice) = letter["choiceLabel"].as_str().filter(|c| !c.is_empty()) {
        return format!("{at}: \"{choice}\"{wrote}{views}");
    }
    if letter["pickLabels"].is_array() {
        let picked = crate::letters::quoted(&letter["pickLabels"]);
        return format!("{at}: {picked}{wrote}{views}");
    }
    if note.is_empty() {
        format!("{at}: answered{views}")
    } else {
        format!("{at}: wrote \"{note}\"{views}")
    }
}

fn distinct<'a>(values: impl Iterator<Item = &'a str>) -> String {
    let mut seen: Vec<&str> = vec![];
    for value in values {
        if !seen.contains(&value) {
            seen.push(value);
        }
    }
    seen.join(" ")
}

struct Batch {
    child: Child,
    claims: Vec<Claim>,
}

#[derive(Default)]
pub struct Commands {
    // Keep the environment token bound to the original server across login changes.
    pub selected: String,
    pub ran: usize,
    pub failed: usize,
    pub check_failed: bool,
    running: Vec<Batch>,
}

impl Commands {
    pub fn new() -> Self {
        Self {
            selected: config::server(),
            ..Self::default()
        }
    }

    /// Keeps the letter in its wake, which makes it ready; the scan runs it.
    pub fn keep(&mut self, key: &str, letter: &Value) -> Result {
        let Some(mut claim) = Claim::take(key)? else {
            return Ok(());
        };
        if claim.wake["letter"].is_null() {
            claim.wake["letter"] = letter.clone();
            claim.wake["readyAt"] = json!(config::date(config::now()));
        }
        claim.settle("")
    }

    /// A wake whose letter is kept, or a held ask's, is ready. Ready wakes for the same command
    /// wait together, and run as one batch once the answers stop coming; `--once` runs them all now.
    pub fn run_due(&mut self, flush: bool) -> Result {
        let now = config::now();
        let mut batches: Vec<(String, Vec<Stored>)> = vec![];
        // `--once` asks again about an open question at once; a retry after a failure still waits.
        let due = |w: &Value| {
            config::millis(&w["nextAt"]) <= now || (flush && w["waitingFor"].is_string())
        };
        let (ready, later): (Vec<Stored>, Vec<Stored>) = store::waiting()
            .into_iter()
            .filter(|s| !s.wake["letter"].is_null() || !s.wake["held"].is_null())
            .partition(|s| due(&s.wake));
        for stored in ready {
            let key = batch_key(&stored.wake);
            match batches.iter_mut().find(|(k, _)| *k == key) {
                Some((_, batch)) => batch.push(stored),
                None => batches.push((key, vec![stored])),
            }
        }
        // Answers waiting on the same open question go with any that is due, so one check covers them.
        for stored in later {
            let key = batch_key(&stored.wake);
            if let Some((_, batch)) = batches.iter_mut().find(|(k, _)| *k == key)
                && stored.wake["waitingFor"].is_string()
            {
                batch.push(stored);
            }
        }
        for (_, batch) in batches {
            // A session is rung by one batch at a time, whatever the token.
            let bell = bell_of(&batch[0].wake);
            let ringing = bell.is_some()
                && self
                    .running
                    .iter()
                    .any(|b| bell_of(&b.claims[0].wake) == bell);
            if !ringing && (flush || ripe(&batch, now)) {
                self.start(batch)?;
            }
        }
        Ok(())
    }

    /// What a session was rung for and has not read, as Showby says now: an ask still held that
    /// `showby answers` has not listed there since, or an answer to its own ask not yet read.
    /// When Showby cannot say, or the last ring was RING_AGAIN_MS ago or more, it rings.
    fn unread(
        &self,
        server: &str,
        session: &str,
        rung: &Value,
        token: Option<String>,
    ) -> Vec<Value> {
        let asks = rung["asks"].as_array().cloned().unwrap_or_default();
        if asks.is_empty()
            || !rung["at"].is_string()
            || config::now() - config::millis(&rung["at"]) >= RING_AGAIN_MS
        {
            return vec![];
        }
        let token = token.or_else(|| config::token_for(server, &self.selected));
        let client = Client::new(server.into(), token);
        let looked = store::looked_at(server, session);
        // Listing held asks needs the review scope; without it, only answers count.
        let held: Vec<i64> = client
            .empty("held")
            .map(|v| {
                list(&v["asks"])
                    .iter()
                    .filter_map(|a| a["id"].as_i64())
                    .collect()
            })
            .unwrap_or_default();
        let mut unread = vec![];
        for ask in asks {
            let id = ask["askId"].as_i64().unwrap_or_default();
            if held.contains(&id) && text(&ask["at"]) > looked.as_str() {
                unread.push(ask);
            } else if store::reader_of(server, id).as_deref() == Some(session) {
                let query = json!({"project":ask["project"],"lane":ask["lane"],"ask":id});
                match client.post("inbox", query).and_then(letters::letters) {
                    Ok(found) if !found.is_empty() => unread.push(ask),
                    Ok(_) => (),
                    Err(e) => {
                        eprintln!(
                            "waker: could not tell whether {session} read what it was rung for, so it rings: {}",
                            e.message.lines().next().unwrap_or_default()
                        );
                        return vec![];
                    }
                }
            }
        }
        unread
    }

    /// A session rung, less than RING_AGAIN_MS ago, for something it has not read yet is not rung
    /// again: these wait with it, and `showby answers` prints them all when it looks. A ring that
    /// failed never counted.
    fn silence(&mut self, claims: &mut Vec<Claim>) -> Result<bool> {
        let first = &claims[0].wake;
        if first["doorbell"] != true {
            return Ok(false);
        }
        let (server, session) = (text(&first["server"]).to_owned(), text(&first["session"]));
        let session = session.to_owned();
        let rung = store::rung_for(&server, &session);
        let unread = self.unread(
            &server,
            &session,
            &rung,
            first["token"].as_str().map(String::from),
        );
        if unread.is_empty() {
            return Ok(false);
        }
        let wakes: Vec<&Value> = claims.iter().map(|c| &c.wake).collect();
        // The time of the last ring stays: silence never extends it.
        let asks = covered(unread, &wakes);
        store::set_rung(&server, &session, &json!({"at": rung["at"], "asks": asks}))?;
        let what = asks_of(&wakes);
        let now = config::date(config::now());
        for mut claim in claims.drain(..) {
            let w = &mut claim.wake;
            w["silent"] = json!(true);
            w["finishedAt"] = json!(now);
            w.as_object_mut().unwrap().shift_remove("nextAt");
            claim.settle("done")?;
        }
        eprintln!(
            "waker: did not ring for {what}: {session} has not read what it was rung for, and reads these with it"
        );
        Ok(true)
    }

    fn start(&mut self, batch: Vec<Stored>) -> Result {
        let mut claims = vec![];
        for stored in batch {
            let Some(claim) = Claim::take(&stored.key)? else {
                continue; // another waker has it
            };
            if config::millis(&claim.wake["nextAt"]) > config::now()
                && claim.wake["waitingFor"].is_null()
            {
                // Another waker ran it and failed since we listed it; its retry waits.
                claim.settle("")?;
                continue;
            }
            claims.push(claim);
        }
        if claims.is_empty() {
            return Ok(());
        }
        // Oldest ask first, so the command reads them in order.
        claims.sort_by_key(|c| c.wake["askId"].as_i64());
        if self.silence(&mut claims)? {
            return Ok(());
        }
        let first = &claims[0].wake;
        if let Some((cli, thread)) = asker::doorbell_of(text(&first["command"])) {
            let name = asker::session_name(&format!("t3:{thread}"));
            match asking_now(&cli, &thread, text(&first["cwd"])) {
                Some(true) => return wait_for_question(claims, &name),
                Some(false) => (),
                None => eprintln!(
                    "waker: could not tell whether {name} has an open question, so it rings"
                ),
            }
        }
        for claim in &mut claims {
            claim
                .wake
                .as_object_mut()
                .unwrap()
                .shift_remove("waitingFor");
        }
        let wakes: Vec<&Value> = claims.iter().map(|c| &c.wake).collect();
        match self.command(&wakes).spawn() {
            Ok(child) => self.running.push(Batch { child, claims }),
            Err(err) => {
                eprintln!(
                    "waker: could not start the wake for {}: {err}",
                    asks_of(&wakes)
                );
                self.finish(claims, -1)?;
            }
        }
        Ok(())
    }

    /// The command a batch runs, with the environment it sees. A batch of one reads exactly as a
    /// single wake.
    fn command(&self, batch: &[&Value]) -> Command {
        let w = batch[0];
        let mut cmd = shell(text(&w["command"]));
        let one = if batch.len() == 1 {
            &w["letter"]
        } else {
            &Value::Null
        };
        let letter = if batch.len() == 1 {
            if one.is_null() {
                String::new()
            } else {
                one.to_string()
            }
        } else {
            Value::Array(
                batch
                    .iter()
                    .filter(|w| !w["letter"].is_null())
                    .map(|w| w["letter"].clone())
                    .collect(),
            )
            .to_string()
        };
        let asks: Vec<String> = batch.iter().map(|w| w["askId"].to_string()).collect();
        let lines: Vec<String> = batch.iter().map(|w| line_of(w)).collect();
        cmd.current_dir(PathBuf::from(text(&w["cwd"])))
            .stdin(Stdio::null())
            .env("SHOWBY_ASK", asks.join(" "))
            .env("SHOWBY_ASKS", lines.join("\n"))
            .env(
                "SHOWBY_PROJECT",
                distinct(batch.iter().map(|w| text(&w["project"]))),
            )
            .env(
                "SHOWBY_LANE",
                distinct(batch.iter().map(|w| text(&w["lane"]))),
            )
            .env("SHOWBY_URL", text(&w["server"]))
            .env("SHOWBY_LETTER", letter)
            // Each answer's own choice and words are in SHOWBY_ASKS; one choice cannot speak for several.
            // Several picks are one label per line, so a script written for one choice still compares whole lines.
            .env("SHOWBY_CHOICE", choice_of(one))
            .env(
                "SHOWBY_NOTE",
                if one.is_null() {
                    String::new()
                } else {
                    note_of(one)
                },
            )
            .env(
                "SHOWBY_HELD",
                distinct(batch.iter().filter_map(|w| w["held"].as_str())),
            )
            // A command that asks again must not take on the default wake of whoever started the waker.
            .env_remove("SHOWBY_WAKE");
        if let Some(token) = w["token"].as_str() {
            cmd.env("SHOWBY_TOKEN", token);
        } else if w["server"] != self.selected.as_str() {
            cmd.env_remove("SHOWBY_TOKEN");
        }
        cmd
    }

    pub fn reap(&mut self, wait: bool) -> Result {
        let mut i = 0;
        while i < self.running.len() {
            let child = &mut self.running[i].child;
            let status = if wait {
                Some(child.wait()?)
            } else {
                child.try_wait()?
            };
            if let Some(exit) = status {
                let Batch { claims, .. } = self.running.remove(i);
                self.finish(claims, exit.code().unwrap_or(128))?;
            } else {
                i += 1;
            }
        }
        Ok(())
    }

    fn finish(&mut self, claims: Vec<Claim>, code: i32) -> Result {
        let wakes: Vec<&Value> = claims.iter().map(|c| &c.wake).collect();
        let what = format!(
            "{}{}",
            if wakes[0]["held"].is_null() {
                ""
            } else {
                "the holder of "
            },
            asks_of(&wakes)
        );
        let now = config::now();
        if code == 0 {
            // Rung: nothing it was rung for before was unread, so the ring covers these alone.
            if wakes[0]["doorbell"] == true {
                let (server, session) = (text(&wakes[0]["server"]), text(&wakes[0]["session"]));
                let asks = covered(vec![], &wakes);
                store::set_rung(
                    server,
                    session,
                    &json!({"at": config::date(now), "asks": asks}),
                )?;
            }
            for mut claim in claims {
                let w = &mut claim.wake;
                w["lastExitCode"] = json!(code);
                w["finishedAt"] = json!(config::date(now));
                w.as_object_mut().unwrap().shift_remove("nextAt");
                claim.settle("done")?;
                self.ran += 1;
            }
            eprintln!("waker: woke {what}");
            return Ok(());
        }
        // The batch stays together: every wake in it waits as long as the one tried most.
        let attempts = wakes
            .iter()
            .map(|w| w["attempts"].as_u64().unwrap_or(0))
            .max()
            .unwrap_or(0)
            + 1;
        let delay = 5000i64 << (attempts - 1).min(40);
        let mut retrying = false;
        for mut claim in claims {
            let w = &mut claim.wake;
            w["lastExitCode"] = json!(code);
            let tries = w["attempts"].as_u64().unwrap_or(0) + 1;
            w["attempts"] = json!(tries);
            if tries >= MAX_ATTEMPTS {
                w["finishedAt"] = json!(config::date(now));
                let message = format!(
                    "gave up on the wake for ask {} after {tries} tries (last exit code {code}). Its record is in wakes/failed/{}.json; run its command yourself: {}",
                    w["askId"],
                    claim.key,
                    text(&w["command"])
                );
                claim.settle("failed")?;
                self.failed += 1;
                eprintln!("waker: {message}");
                continue;
            }
            w["nextAt"] = json!(config::date(now + delay));
            claim.settle("")?;
            retrying = true;
        }
        if retrying {
            eprintln!(
                "waker: the wake for {what} exited with {code}; trying again in {}s ({attempts} of {MAX_ATTEMPTS})",
                delay / 1000
            );
        }
        Ok(())
    }
}

/// Not rung, and not counted as rung: the batch waits and asks again at its next check.
fn wait_for_question(claims: Vec<Claim>, name: &str) -> Result {
    let fresh = claims.iter().any(|c| c.wake["waitingFor"].is_null());
    let what = asks_of(&claims.iter().map(|c| &c.wake).collect::<Vec<_>>());
    let next = config::date(config::now() + QUESTION_MS);
    for mut claim in claims {
        claim.wake["waitingFor"] = json!(OPEN_QUESTION);
        claim.wake["nextAt"] = json!(next);
        claim.settle("")?;
    }
    if fresh {
        eprintln!(
            "waker: did not ring yet for {what}: waiting for the open question in {name} to be answered, since a message sent now would answer it. Checking again every {}s.",
            QUESTION_MS / 1000
        );
    }
    Ok(())
}

/// A doorbell's session, by server: what one ring at a time is kept for.
fn bell_of(w: &Value) -> Option<String> {
    (w["doorbell"] == true && w["session"].is_string())
        .then(|| json!([w["server"], w["session"]]).to_string())
}

/// What a ring covers: the asks still unread, and these, once each.
fn covered(mut asks: Vec<Value>, wakes: &[&Value]) -> Vec<Value> {
    let at = config::date(config::now());
    for w in wakes {
        if !asks.iter().any(|a| a["askId"] == w["askId"]) {
            asks.push(json!({"askId":w["askId"],"project":w["project"],"lane":w["lane"],"at":at}));
        }
    }
    asks
}

/// A retry that is due runs at once and takes every answer waiting with it.
fn ripe(batch: &[Stored], now: i64) -> bool {
    if batch
        .iter()
        .any(|s| s.wake["attempts"].as_u64().is_some_and(|a| a > 0))
    {
        return true;
    }
    let times: Vec<i64> = batch
        .iter()
        .map(|s| {
            let w = &s.wake;
            config::millis(if w["readyAt"].is_null() {
                &w["createdAt"]
            } else {
                &w["readyAt"]
            })
        })
        .collect();
    let latest = times.iter().max().copied().unwrap_or(0);
    let earliest = times.iter().min().copied().unwrap_or(0);
    now - latest >= QUIET_MS || now - earliest >= MAX_WAIT_MS
}
