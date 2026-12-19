use crate::{
    Args, Exit, Result, Value,
    api::Client,
    args::{number, numeric},
    json, list, output,
    settings::admin,
    text,
};

pub fn run(args: &Args) -> Result {
    let client = Client::connect()?;
    let words = args.words.iter().map(String::as_str).collect::<Vec<_>>();
    let (patch, message) = match words.as_slice() {
        [] => return status(&client, args.has("json")),
        ["on" | "off"] => (
            json!({"enabled":args.first() == "on"}),
            format!("notifications are now {}", args.first()),
        ),
        ["held", value @ ("on" | "off")] => {
            let held = *value == "on";
            let message = if held {
                "asks held for a second look notify again"
            } else {
                "asks held for a second look no longer notify; asks that reach the queue still do"
            };
            (json!({"held":held}), message.into())
        }
        ["gap", value] => {
            let minutes = numeric(value)
                .filter(|n| !value.trim().is_empty() && (0.0..=1440.0).contains(n))
                .ok_or_else(|| {
                    Exit::error(format!(
                        "The gap takes minutes from 0 to 1440; got \"{value}\"."
                    ))
                })?;
            let minutes = number(minutes);
            (
                json!({"minGapMinutes":minutes}),
                format!("at most one notification of each kind every {minutes} min"),
            )
        }
        ["test"] => {
            let test = client.post("testPush", json!({}))?;
            if test["sent"] != true {
                println!(
                    "no device took the test; turn notifications on from the page on a device, then try again"
                );
                return Err(Exit::error(""));
            }
            let devices = test["devices"].as_u64().unwrap_or(1);
            let suffix = if test["devices"] == 1 { "" } else { "s" };
            println!("a test went to {devices} device{suffix}");
            return Ok(());
        }
        ["log"] => {
            let log = client
                .post("pushLog", json!({}))
                .map_err(|e| admin("notify log", e))?;
            let entries = list(&log["entries"]);
            if args.has("json") {
                return output(&json!({"entries":entries}));
            }
            if entries.is_empty() {
                println!("nothing has been sent or held back yet");
            }
            for entry in entries {
                println!("{}", log_line(entry));
            }
            return Ok(());
        }
        _ => {
            return Err(Exit::error(
                r#"showby notify takes nothing, "on", "off", "held on", "held off", "gap <minutes>", "test" or "log", such as: showby notify held off"#,
            ));
        }
    };
    let cmd = format!("notify {}", args.first());
    client.empty("getSettings").map_err(|e| admin(&cmd, e))?;
    client
        .post("putSettings", json!({"notify":patch}))
        .map_err(|e| admin(&cmd, e))?;
    println!("{message}");
    Ok(())
}

fn status(client: &Client, json: bool) -> Result {
    let (mut settings, push) = client.both("getSettings", "listPushDevices")?;
    let mut notify = settings["notify"].take();
    let devices = list(&push["devices"]);
    let looking = list(&push["looking"]);
    if json {
        notify["devices"] = json!(devices);
        notify["looking"] = json!(looking);
        return output(&notify);
    }
    let state = if notify["enabled"] == true {
        "on"
    } else {
        "off"
    };
    println!(
        "notifications are {state}, at most one of each kind every {} min",
        notify["minGapMinutes"]
    );
    if notify["held"] != true {
        println!("held asks do not notify; turn them on with: showby notify held on");
    }
    if devices.is_empty() {
        println!("no devices; turn notifications on from the page on each device");
    }
    let scopes = |v: &Value| {
        list(&v["scopes"])
            .iter()
            .map(text)
            .collect::<Vec<_>>()
            .join(", ")
    };
    for device in devices {
        let state = if device["failed"] == true {
            "gone: subscribe again from that device".into()
        } else if list(&device["scopes"]).is_empty() {
            "told about nothing".into()
        } else {
            format!("told about {}", scopes(device))
        };
        println!(
            "{:>4}  {}  ({state})",
            device["id"].to_string(),
            text(&device["label"])
        );
    }
    if looking.is_empty() {
        println!("nobody is using Showby right now, so arrivals notify");
    }
    for viewer in looking {
        println!(
            "in use now on {}, looking at {}: nothing of that kind is sent",
            text(&viewer["label"]),
            scopes(viewer)
        );
    }
    Ok(())
}

fn answer(entry: &Value) -> String {
    let who = entry["service"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("the push service");
    let took = entry
        .get("ms")
        .map(|ms| format!(" in {ms} ms"))
        .unwrap_or_default();
    if let Some(status) = entry["status"].as_u64().filter(|&n| n != 0) {
        format!("{who} said {status}{took}")
    } else if let Some(error) = entry["error"].as_str() {
        format!("{who}: {error}")
    } else {
        format!("{who} took it{took}")
    }
}

fn log_line(entry: &Value) -> String {
    let mut at = text(&entry["at"]).replacen('T', " ", 1);
    if let Some((whole, _)) = at.split_once('.') {
        at = format!("{whole}Z");
    }
    // A kind from a newer server reads as the server named it.
    let kind = match text(&entry["kind"]) {
        "queue" => "asks waiting".into(),
        "held" => "held asks".into(),
        "quick" => "quick asks".into(),
        "opinion" => "friends' views".into(),
        "test" => "test".into(),
        _ => crate::js(&entry["kind"]),
    };
    let device = &entry["device"];
    let to = if device.is_null() {
        String::new()
    } else {
        let label = device["label"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("a device");
        format!(" to {label} (#{})", device["id"])
    };
    let tried = entry["attempt"]
        .as_u64()
        .filter(|&a| a > 1)
        .map(|a| format!(", try {a}"))
        .unwrap_or_default();
    let next = text(&entry["next"])
        .get(11..19)
        .map(|time| format!("{time}Z"))
        .unwrap_or_default();
    let message = match text(&entry["outcome"]) {
        "sent" => format!("sent {kind}{to}{tried}: {}", answer(entry)),
        "failed" => {
            let again = if !next.is_empty() {
                format!("; trying again at {next}")
            } else if kind == "test" {
                String::new()
            } else {
                "; giving up".into()
            };
            format!("NOT sent {kind}{to}{tried}: {}{again}", answer(entry))
        }
        "looking" => {
            let viewer = entry["viewer"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("a signed-in device");
            format!("not sent {kind}{tried}: Showby was open and in use on {viewer}")
        }
        "gap" => format!("not yet {kind}: inside the gap since the last one; goes at {next}"),
        "nothing" if kind == "friends' views" => format!(
            "not sent {kind}{tried}: the asks were answered or the links ended before it went"
        ),
        "nothing" => format!(
            "not sent {kind}{tried}: the asks it was about were answered or left before it went"
        ),
        "no_devices" => format!(
            "not sent {kind}: no device is told about these; turn notifications on from the page"
        ),
        _ if kind == "held asks" => {
            format!("not sent {kind}: held asks do not notify (\"showby notify held on\")")
        }
        _ => format!("not sent {kind}: notifications are off (\"showby notify on\")"),
    };
    format!("{at}  {message}")
}
