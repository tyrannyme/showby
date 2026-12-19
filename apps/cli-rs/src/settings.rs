use crate::{Args, Exit, Result, Value, api::Client, args::numeric, json, list, output, text};

const KEYS: [&str; 9] = [
    "windowSeconds",
    "laneLimit",
    "quickLimit",
    "notNowMinutes",
    "price.clipExtra",
    "price.soundExtra",
    "price.picture",
    "price.page",
    "price.unknown",
];

pub fn admin(cmd: &str, err: Exit) -> Exit {
    if err.kind != "forbidden" {
        return err;
    }
    let action = if cmd == "notify log" {
        "reads the notification log"
    } else {
        "changes the settings"
    };
    Exit::refused(format!(
        "showby {cmd} {action}, so it needs a token with the \"admin\" scope, such as the person's token."
    ))
}

/// Like an ask's wake, a hold's stays on this machine, and keeps the token of the agent that set it.
/// Held in a T3 Code thread without --wake, the thread is rung, as for its own asks; a wake that
/// sends to a T3 Code thread rings that thread once while it has anything unread.
fn hold_wake(client: &Client, pattern: &str, args: &Args) -> Result {
    let session = crate::wake::session();
    let own = if args.has("wake") || args.has("no-wake") {
        None
    } else {
        session.as_ref().and_then(|s| s.wake.clone())
    };
    let Some(command) = args.get("wake").map(String::from).or(own) else {
        return Ok(());
    };
    let thread = crate::wake::thread_of(&command);
    let holder = thread
        .as_ref()
        .map(|t| format!("t3:{t}"))
        .or(session.map(|s| s.id));
    let path = crate::wake::set_hold(
        client,
        pattern,
        &command,
        holder.as_deref(),
        thread.is_some(),
    )?;
    match thread {
        Some(thread) => println!(
            "  wake: T3 Code thread ({thread}), rung for each ask held here, unless it was rung for something it has not read ({})",
            path.display()
        ),
        None => println!(
            "  wake: runs for each ask held here, including any held now ({})",
            path.display()
        ),
    }
    Ok(())
}

fn hold(cmd: &str, args: &Args) -> Result {
    let pattern = args.first().trim();
    if pattern.is_empty() {
        return Err(Exit::error(format!(
            "showby {cmd} needs a pattern of <project>/<lane>, such as: showby {cmd} \"intern/*\" for every lane of the project intern"
        )));
    }
    if args.has("wake") && args.has("no-wake") {
        return Err(Exit::error("Give --wake COMMAND or --no-wake, not both."));
    }
    let wake = args.get("wake").filter(|w| !crate::js_trim(w).is_empty());
    if args.has("wake") && wake.is_none() {
        return Err(Exit::error(
            "--wake needs the command to run when one of these asks is held.",
        ));
    }
    if cmd == "hold" && !pattern.contains('/') && !pattern.chars().all(|c| c == '*') {
        return Err(Exit::error(format!(
            "\"{pattern}\" has no \"/\", so it would match no lane: patterns are matched against <project>/<lane>. To hold every lane of a project, run: showby hold \"{pattern}/*\""
        )));
    }
    let client = Client::connect()?;
    let settings = client.empty("getSettings").map_err(|e| admin(cmd, e))?;
    let mut held = list(&settings["heldLanes"])
        .iter()
        .map(text)
        .collect::<Vec<_>>();
    if cmd == "hold" {
        if held.contains(&pattern) {
            println!("lanes matching \"{pattern}\" are already held for a second look");
            return hold_wake(&client, pattern, args);
        }
        held.push(pattern);
    } else {
        if !held.contains(&pattern) {
            let names = if held.is_empty() {
                "none".into()
            } else {
                held.iter()
                    .map(|p| format!("\"{p}\""))
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            return Err(Exit::error(format!(
                "\"{pattern}\" is not a held lane pattern. Held now: {names}."
            )));
        }
        held.retain(|&p| p != pattern);
    }
    client
        .post("putSettings", json!({"heldLanes":held}))
        .map_err(|e| admin(cmd, e))?;
    if cmd == "hold" {
        println!(
            "holding lanes matching \"{pattern}\": their new asks wait for a second look in \"showby held\""
        );
        return hold_wake(&client, pattern, args);
    }
    println!(
        "no longer holding lanes matching \"{pattern}\"; asks already held stay held until released or returned"
    );
    if crate::wake::remove_hold(&client.url, pattern) {
        println!("  its wake is removed");
    }
    Ok(())
}

fn value(s: &Value, key: &str) -> String {
    let v = key.split('.').fold(s, |v, k| &v[k]);
    if let Some(a) = v.as_array() {
        if a.is_empty() {
            "(none)".into()
        } else {
            a.iter().map(text).collect::<Vec<_>>().join(", ")
        }
    } else if let Some(s) = v.as_str() {
        s.into()
    } else {
        v.to_string()
    }
}

pub fn run(cmd: &str, args: &Args) -> Result {
    if cmd != "settings" {
        return hold(cmd, args);
    }
    if args.words.is_empty() {
        let s = Client::connect()?.empty("getSettings")?;
        if args.has("json") {
            return output(&s);
        }
        for key in KEYS.into_iter().chain([
            "heldLanes",
            "theme.follow",
            "theme.light",
            "theme.dark",
            "notify.enabled",
            "notify.minGapMinutes",
        ]) {
            println!("{key:20}  {}", value(&s, key));
        }
        return Ok(());
    }
    if args.first() != "set" || args.words.len() != 3 || args.words[1].is_empty() {
        return Err(Exit::error(
            "showby settings takes nothing, or \"set <key> <value>\", such as: showby settings set windowSeconds 900",
        ));
    }
    let key = args.words[1].as_str();
    let raw = &args.words[2];
    if !KEYS.contains(&key) {
        return Err(Exit::error(format!(
            "\"{key}\" is not a setting this command changes. Use one of: {}. Hold lanes with showby hold, and choose a theme with showby theme use.",
            KEYS.join(", ")
        )));
    }
    let price = key.strip_prefix("price.");
    let n = numeric(raw)
        .filter(|&n| {
            !raw.trim().is_empty()
                && n >= 0.
                && (price.is_some() || n > 0.)
                && (!key.ends_with("Limit") || (n.fract() == 0. && n <= 9_007_199_254_740_991.))
                && (key != "notNowMinutes" || n <= 525600.)
        })
        .ok_or_else(|| {
            let kind = if key.ends_with("Limit") {
                "a whole number"
            } else {
                "a number"
            };
            let range = if price.is_some() {
                "of 0 or more"
            } else {
                "above 0"
            };
            Exit::error(format!("{key} takes {kind} {range}; got \"{raw}\"."))
        })?;
    let number = crate::args::number(n);
    let patch = if let Some(sub) = price {
        json!({"price":{(sub):number}})
    } else {
        json!({(key):number})
    };
    let client = Client::connect()?;
    let current = client
        .empty("getSettings")
        .map_err(|e| admin("settings set", e))?;
    let saved = client
        .post("putSettings", patch)
        .map_err(|e| admin("settings set", e))?;
    println!(
        "{key} is now {} (it was {})",
        value(&saved, key),
        value(&current, key)
    );
    Ok(())
}
