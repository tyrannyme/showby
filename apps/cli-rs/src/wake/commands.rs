use super::store::{self, Claim, Stored};
use crate::{Result, Value, config, json, pair, text};
use std::{
    env,
    fs::File,
    path::PathBuf,
    process::{Child, Command, Stdio},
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
const MAX_WAIT_MS: i64 = 120_000;
const MAX_ATTEMPTS: u64 = 5;

/// Wakes with the same command, run the same way, are one batch.
fn batch_key(w: &Value) -> String {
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
    if let Some(choice) = letter["choiceLabel"].as_str().filter(|c| !c.is_empty()) {
        let wrote = if note.is_empty() {
            String::new()
        } else {
            format!(", and wrote \"{note}\"")
        };
        return format!("{at}: \"{choice}\"{wrote}{views}");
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
        for stored in store::waiting() {
            let w = &stored.wake;
            if (w["letter"].is_null() && w["held"].is_null()) || config::millis(&w["nextAt"]) > now
            {
                continue;
            }
            let key = batch_key(w);
            match batches.iter_mut().find(|(k, _)| *k == key) {
                Some((_, batch)) => batch.push(stored),
                None => batches.push((key, vec![stored])),
            }
        }
        for (_, batch) in batches {
            if flush || ripe(&batch, now) {
                self.start(batch)?;
            }
        }
        Ok(())
    }

    fn start(&mut self, batch: Vec<Stored>) -> Result {
        let mut claims = vec![];
        for stored in batch {
            let Some(claim) = Claim::take(&stored.key)? else {
                continue; // another waker has it
            };
            if config::millis(&claim.wake["nextAt"]) > config::now() {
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
            .env(
                "SHOWBY_CHOICE",
                one["choiceLabel"].as_str().unwrap_or_default(),
            )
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
