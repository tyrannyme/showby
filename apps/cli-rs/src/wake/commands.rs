use super::store::{self, Claim};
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

#[derive(Default)]
pub struct Commands {
    // Keep the environment token bound to the original server across login changes.
    pub selected: String,
    pub ran: usize,
    pub failed: usize,
    pub check_failed: bool,
    running: Vec<(Child, Claim, Value)>,
}

impl Commands {
    pub fn new() -> Self {
        Self {
            selected: config::server(),
            ..Self::default()
        }
    }

    pub fn start(&mut self, key: &str, letter: &Value) -> Result {
        let Some(claim) = Claim::take(key)? else {
            return Ok(());
        };
        let w = &claim.wake;
        if config::millis(&w["nextAt"]) > config::now() {
            return claim.settle("");
        }
        let letter = w.get("letter").unwrap_or(letter).clone();
        let mut cmd = shell(text(&w["command"]));
        cmd.current_dir(PathBuf::from(text(&w["cwd"])))
            .stdin(Stdio::null())
            .env("SHOWBY_ASK", w["askId"].to_string())
            .env("SHOWBY_PROJECT", text(&w["project"]))
            .env("SHOWBY_LANE", text(&w["lane"]))
            .env("SHOWBY_URL", text(&w["server"]))
            .env("SHOWBY_LETTER", letter.to_string());
        if let Some(token) = w["token"].as_str() {
            cmd.env("SHOWBY_TOKEN", token);
        } else if w["server"] != self.selected {
            cmd.env_remove("SHOWBY_TOKEN");
        }
        match cmd.spawn() {
            Ok(child) => self.running.push((child, claim, letter)),
            Err(err) => {
                eprintln!(
                    "waker: could not start the wake for ask {}: {err}",
                    w["askId"]
                );
                self.finish(claim, letter, -1)?;
            }
        }
        Ok(())
    }

    pub fn reap(&mut self, wait: bool) -> Result {
        let mut i = 0;
        while i < self.running.len() {
            let child = &mut self.running[i].0;
            let status = if wait {
                Some(child.wait()?)
            } else {
                child.try_wait()?
            };
            if let Some(exit) = status {
                let (_, claim, letter) = self.running.remove(i);
                self.finish(claim, letter, exit.code().unwrap_or(128))?;
            } else {
                i += 1;
            }
        }
        Ok(())
    }

    fn finish(&mut self, mut claim: Claim, letter: Value, code: i32) -> Result {
        let w = &mut claim.wake;
        let id = w["askId"].clone();
        w["lastExitCode"] = json!(code);
        let now = config::now();
        if code == 0 {
            w["finishedAt"] = json!(config::date(now));
            w.as_object_mut().unwrap().shift_remove("nextAt");
            let lane = pair(w);
            claim.settle("done")?;
            self.ran += 1;
            eprintln!("waker: woke ask {id} in lane {lane}");
            return Ok(());
        }
        let tries = w["attempts"].as_u64().unwrap_or(0) + 1;
        w["attempts"] = json!(tries);
        w["letter"] = letter;
        if tries >= 5 {
            w["finishedAt"] = json!(config::date(now));
            let message = format!(
                "gave up on the wake for ask {id} after {tries} tries (last exit code {code}). Its record is in wakes/failed/{}.json; run its command yourself: {}",
                claim.key,
                text(&w["command"])
            );
            claim.settle("failed")?;
            self.failed += 1;
            eprintln!("waker: {message}");
        } else {
            let delay = 5 << (tries - 1);
            w["nextAt"] = json!(config::date(now + delay * 1000));
            claim.settle("")?;
            eprintln!(
                "waker: the wake for ask {id} exited with {code}; trying again in {delay}s ({tries} of 5)"
            );
        }
        Ok(())
    }
}
