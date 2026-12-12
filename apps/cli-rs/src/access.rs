use crate::{Args, Exit, Result, Value, api::Client, config, json, list, output, qr, text};

fn scopes(args: &Args) -> Result<&[String]> {
    const SCOPES: [&str; 5] = ["ask", "review", "answer", "watch", "admin"];
    for scope in args.all("scope") {
        if !SCOPES.contains(&scope.as_str()) {
            return Err(Exit::error(format!(
                r#""{scope}" is not a scope. Use {}."#,
                SCOPES.join(", ")
            )));
        }
    }
    Ok(args.all("scope"))
}

fn limits(item: &Value) -> String {
    let mut result = String::new();
    for key in ["project", "lane"] {
        if let Some(value) = item[key].as_str().filter(|s| !s.is_empty()) {
            result.push_str(&format!("  {key} {value}"));
        }
    }
    result
}

fn below(item: &Value) -> String {
    match item["descendants"].as_u64().unwrap_or(0) {
        0 => String::new(),
        n => format!("  ({n} more end with it)"),
    }
}

pub fn made_by(by: &Value) -> String {
    let kind = match text(&by["kind"]) {
        "" | "person" => return "by the person token".into(),
        "session" => "device",
        kind => kind,
    };
    let name = by["label"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| format!(" \"{s}\""))
        .unwrap_or_default();
    let state = match text(&by["state"]) {
        "left" => " (signed out)",
        "lapsed" => " (unused)",
        _ => "",
    };
    format!("by {kind} {}{name}{state}", by["id"])
}

fn revoke(cmd: &str, args: &Args) -> Result {
    let (what, op) = match cmd {
        "token" => ("a token id", "revokeToken"),
        _ if args.verb == "revoke" => ("a device id", "revokeSession"),
        _ => ("a passkey id", "removePasskey"),
    };
    let id = args.named_id(&format!("{cmd} {}", args.verb), what)?;
    let result = Client::connect()?.post(op, json!({"id":id}))?;
    let message = match op {
        "revokeToken" if result["revoked"] == true => format!("revoked token {id}"),
        "revokeToken" => format!("token {id} was already revoked"),
        "revokeSession" if result["revoked"] == true => format!("signed out device {id}"),
        "revokeSession" => format!("device {id} was not signed in"),
        _ if result["removed"] == true => format!("removed passkey {id}"),
        _ => format!("there is no passkey {id}"),
    };
    let n = result["ended"].as_u64().unwrap_or(0);
    if n > 0 && (result["revoked"] == true || result["removed"] == true) {
        let kind = if n == 1 {
            "device, passkey or token"
        } else {
            "devices, passkeys and tokens"
        };
        let how = if op == "revokeSession" {
            "it signed in or made"
        } else {
            "came from it"
        };
        println!("{message}, and {n} other {kind} that {how}");
    } else {
        println!("{message}");
    }
    if let Some(n) = result["pluginsOff"].as_u64().filter(|&n| n > 0) {
        println!(
            "switched off {} it had installed or changed; check them with showby plugin list",
            crate::count(n as usize, "plugin")
        );
    }
    Ok(())
}

pub fn devices(args: &Args) -> Result {
    if !args.verb.is_empty() {
        return revoke("devices", args);
    }
    let (sessions, passkeys) = Client::connect()?.both("listSessions", "listPasskeys")?;
    let sessions = list(&sessions["sessions"]);
    let passkeys = list(&passkeys["passkeys"]);
    if args.has("json") {
        return output(&json!({"sessions":sessions, "passkeys":passkeys}));
    }
    if sessions.is_empty() {
        println!("no devices are signed in; sign one in with: showby signin");
    } else {
        println!("Signed-in devices:");
    }
    for s in sessions {
        let gone = match text(&s["state"]) {
            "left" => "  (signed out)",
            "lapsed" => "  (unused 90 days)",
            _ => "",
        };
        println!(
            "{:>4}  {}{gone}  {}{}  by {}, last used {}{}",
            s["id"].to_string(),
            text(&s["label"]),
            scope_names(s),
            limits(s),
            text(&s["via"]),
            text(&s["lastUsedAt"]),
            below(s)
        );
    }
    if !passkeys.is_empty() {
        println!("Passkeys:");
    }
    for p in passkeys {
        let used = p["lastUsedAt"]
            .as_str()
            .map_or("never used".into(), |s| format!("last used {s}"));
        println!(
            "{:>4}  {}  {}{}  added {}, {used}{}",
            p["id"].to_string(),
            text(&p["label"]),
            scope_names(p),
            limits(p),
            text(&p["createdAt"]),
            below(p)
        );
    }
    Ok(())
}

fn scope_names(item: &Value) -> String {
    list(&item["scopes"])
        .iter()
        .map(text)
        .collect::<Vec<_>>()
        .join(",")
}

pub fn token(args: &Args) -> Result {
    match args.verb.as_str() {
        "new" => new_token(args),
        "revoke" => revoke("token", args),
        _ => {
            let result = Client::connect()?.empty("listTokens")?;
            let tokens = list(&result["tokens"]);
            if args.has("json") {
                return output(&json!({"tokens": tokens}));
            }
            if tokens.is_empty() {
                println!(
                    "no tokens yet; make one with: showby token new NAME --scope ask --scope watch"
                );
            }
            for t in tokens {
                println!(
                    "{:>4}  {}  {}{}  made {}{}",
                    t["id"].to_string(),
                    text(&t["name"]),
                    scope_names(t),
                    limits(t),
                    made_by(&t["madeBy"]),
                    below(t)
                );
            }
            Ok(())
        }
    }
}

fn new_token(args: &Args) -> Result {
    let name = args.first();
    if name.is_empty() || !args.has("scope") {
        return Err(Exit::error(
            "showby token new needs a name and at least one --scope, such as: showby token new agent --scope ask --project game",
        ));
    }
    let scopes = scopes(args)?;
    let broad: Vec<_> = scopes
        .iter()
        .map(String::as_str)
        .filter(|&s| s != "ask")
        .collect();
    let mut body = json!({"name":name, "scopes":scopes});
    for key in ["project", "lane"] {
        if let Some(value) = args.get(key) {
            body[key] = json!(value);
        }
    }
    if !broad.is_empty()
        && ["project", "lane"]
            .iter()
            .any(|&key| !text(&body[key]).is_empty())
    {
        let reach = if broad.len() == 1 {
            "scope reaches"
        } else {
            "scopes reach"
        };
        eprintln!(
            "warning: --project and --lane limit only asking, withdrawing and reading answers. The {} {reach} every project and lane. To keep a token to one project, give it only --scope ask.",
            broad.join(", ")
        );
    }
    let made = Client::connect()?.post("createToken", body)?;
    if args.has("json") {
        return output(&made);
    }
    println!("{}", text(&made["secret"]));
    eprintln!(
        "Token {} \"{}\" made. The secret above is shown once; store it now.",
        made["token"]["id"],
        text(&made["token"]["name"])
    );
    Ok(())
}

pub fn signin(args: &Args) -> Result {
    let requested = scopes(args)?;
    let client = Client::connect()?;
    let me = client.empty("me")?;
    if me["open"] == true {
        return Err(Exit::error(
            "This Showby is in open mode, so nothing needs signing in. Run it with --remote and SHOWBY_PERSON_TOKEN set, then log in to it with showby login.",
        ));
    }
    let mut granted: Vec<_> = if requested.is_empty() {
        list(&me["scopes"])
            .iter()
            .map(text)
            .filter(|s| !matches!(*s, "ask" | "admin"))
            .collect()
    } else {
        requested.iter().map(String::as_str).collect()
    };
    if args.has("admin") && !granted.contains(&"admin") {
        granted.push("admin");
    }
    let mut body = json!({});
    if args.has("admin") || !requested.is_empty() {
        body["scopes"] = json!(granted);
    }
    if let Some(label) = args.get("label") {
        body["label"] = json!(label);
    }
    let pairing = client.post("startPairing", body)?;
    if args.has("json") {
        return output(&pairing);
    }
    let url = text(&pairing["url"]);
    let minutes =
        ((config::millis(&pairing["expiresAt"]) - config::now() + 30_000) / 60_000).max(1);
    println!("On the new device, open this link or scan the picture:");
    println!("  {url}");
    println!(
        "Or type this code on its sign-in page:  {}",
        text(&pairing["code"])
    );
    if !args.has("no-qr") {
        println!("\n{}\n", qr::draw(url)?);
    }
    println!(
        "They work once, for the next {minutes} minutes. The device will be able to: {}.",
        granted.join(", ")
    );
    let limit = limits(&me);
    if !limit.is_empty() {
        println!(
            "Like this login, it is limited to {}.",
            limit.trim().replace("  ", ", ")
        );
    }
    eprintln!("Making a new link or code replaces this one.");
    Ok(())
}
