//! An agent puts its asks back until a time, as the person's "not now" does, and brings them
//! back early. Asks by id, or a whole lane only when the lane is named (--lane, or --mine).
use crate::{
    Args, Exit, Result, Value, api::Client, args, config, js_trim, json, list, output, pair, text,
};
use chrono::{DateTime, Datelike, Duration, Local, LocalResult, NaiveDate, TimeZone, Timelike};

const NOT_NOW_MAX_MINUTES: f64 = 365. * 24. * 60.;
pub const UNTIL_FORMS: &str = "18:30, 6:30pm, tomorrow 09:00, 2026-12-24 09:00, or a full ISO time such as 2026-12-24T09:00:00Z";
pub const FOR_FORMS: &str = "20m, 2h, 1h30m or 1d";

/// A clock time "18:30" or "6:30pm", as hours and minutes.
fn clock(s: &str) -> Option<(u32, u32)> {
    let (hour, rest) = s.split_once(':')?;
    if hour.is_empty() || hour.len() > 2 || !hour.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let digits = rest
        .get(..2)
        .filter(|d| d.bytes().all(|b| b.is_ascii_digit()))?;
    let half = rest[2..].trim_start().to_ascii_lowercase();
    let (mut hour, minute): (u32, u32) = (hour.parse().ok()?, digits.parse().ok()?);
    match half.as_str() {
        "" => {}
        "am" | "pm" if (1..=12).contains(&hour) => {
            hour = hour % 12 + if half == "pm" { 12 } else { 0 }
        }
        _ => return None,
    }
    (hour < 24 && minute < 60).then_some((hour, minute))
}

fn local(day: NaiveDate, (hour, minute): (u32, u32)) -> Option<DateTime<Local>> {
    match Local.from_local_datetime(&day.and_hms_opt(hour, minute, 0)?) {
        LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => Some(at),
        // A time summer time skips comes an hour later, as JavaScript's Date makes it.
        LocalResult::None => local_after_gap(day, hour, minute),
    }
}

fn local_after_gap(day: NaiveDate, hour: u32, minute: u32) -> Option<DateTime<Local>> {
    let later = day.and_hms_opt(hour, minute, 0)? + Duration::hours(1);
    Local.from_local_datetime(&later).earliest()
}

/// The moment `text` names, in local time.
pub fn read_until(s: &str, now: DateTime<Local>) -> Option<DateTime<Local>> {
    let value = js_trim(s);
    if let Some(at) = zoned(value) {
        return Some(at.with_timezone(&Local));
    }
    let b = value.as_bytes();
    let dated = b.len() > 11
        && b[..10].iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
        && matches!(b[10], b' ' | b'T');
    if dated {
        let (y, mo, d) = (
            value[..4].parse().ok()?,
            value[5..7].parse().ok()?,
            value[8..10].parse().ok()?,
        );
        return local(NaiveDate::from_ymd_opt(y, mo, d)?, clock(&value[11..])?);
    }
    let lower = value.to_ascii_lowercase();
    let day = ["today", "tomorrow"].into_iter().find_map(|word| {
        let rest = lower.strip_prefix(word)?;
        let trimmed = rest.trim_start();
        (trimmed.len() < rest.len() && !trimmed.is_empty())
            .then(|| (word, value.len() - trimmed.len()))
    });
    let time = clock(day.map_or(value, |(_, at)| &value[at..]))?;
    let today = now.date_naive();
    let ahead = match day {
        Some(("tomorrow", _)) => 1,
        Some(_) => 0,
        None => i64::from(local(today, time)? <= now),
    };
    local(today + Duration::days(ahead), time)
}

/// A time with its zone, "2026-12-24T09:00Z" or with seconds and an offset.
fn zoned(value: &str) -> Option<DateTime<chrono::FixedOffset>> {
    let b = value.as_bytes();
    if b.len() < 17 || b[10] != b'T' {
        return None;
    }
    let zone = value.rfind(['Z', 'z', '+', '-']).filter(|&i| i > 15)?;
    let (time, offset) = value.split_at(zone);
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    let ok_offset = offset.eq_ignore_ascii_case("z")
        || (offset.len() == 6
            && digits(&offset[1..3])
            && &offset[3..4] == ":"
            && digits(&offset[4..]));
    if !ok_offset {
        return None;
    }
    let full = if time.len() == 16 {
        format!("{time}:00{offset}")
    } else {
        value.into()
    };
    DateTime::parse_from_rfc3339(&full).ok()
}

/// Minutes in "20m", "2h", "1h30m" or "1d".
pub fn read_for(s: &str) -> Option<f64> {
    let lower = js_trim(s).to_ascii_lowercase();
    let mut rest = lower.as_str();
    let mut total = 0.;
    let mut any = false;
    for (unit, minutes) in [("d", 1440.), ("h", 60.), ("m", 1.)] {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 || !rest[digits..].starts_with(unit) {
            continue;
        }
        total += rest[..digits].parse::<f64>().ok()? * minutes;
        rest = &rest[digits + 1..];
        if unit == "m" {
            rest = rest.strip_prefix("in").unwrap_or(rest);
        }
        any = true;
    }
    (any && rest.is_empty()).then_some(total)
}

/// A moment in local time: "18:30 today", "09:00 tomorrow" or "2026-12-24 09:00".
pub fn when_words(at: DateTime<Local>, now: DateTime<Local>) -> String {
    let time = format!("{:02}:{:02}", at.hour(), at.minute());
    let (day, today) = (at.date_naive(), now.date_naive());
    if day == today {
        format!("{time} today")
    } else if Some(day) == today.succ_opt() {
        format!("{time} tomorrow")
    } else {
        format!("{}-{:02}-{:02} {time}", day.year(), day.month(), day.day())
    }
}

fn iso_words(iso: &str, now: DateTime<Local>) -> String {
    iso.parse::<DateTime<chrono::Utc>>().map_or_else(
        |_| iso.into(),
        |at| when_words(at.with_timezone(&Local), now),
    )
}

/// What `--until` or `--for` asks for, checked here so a mistake is said before anything is sent.
pub fn time(
    cmd: &str,
    until: Option<&str>,
    r#for: Option<&str>,
    flags: (&str, &str),
    now: DateTime<Local>,
) -> Result<Value> {
    let (until_flag, for_flag) = flags;
    if until.is_some() && r#for.is_some() {
        return Err(Exit::error(format!(
            "Give {until_flag} or {for_flag}, not both."
        )));
    }
    if let Some(given) = r#for {
        let minutes = read_for(given).ok_or_else(|| {
            Exit::error(format!(
                "showby {cmd} cannot read {for_flag} {}. Give a while such as {FOR_FORMS}.",
                Value::from(given)
            ))
        })?;
        if minutes <= 0. || minutes > NOT_NOW_MAX_MINUTES {
            return Err(Exit::refused(format!(
                "{for_flag} is at most a year and more than 0 minutes."
            )));
        }
        return Ok(json!({"minutes": args::number(minutes)}));
    }
    let given = until.unwrap_or_default();
    let at = read_until(given, now).ok_or_else(|| {
        let shown = until.map_or("undefined".into(), |s| Value::from(s).to_string());
        Exit::error(format!(
            "showby {cmd} cannot read {until_flag} {shown}. Give a time in this machine's local time, such as {UNTIL_FORMS}."
        ))
    })?;
    if at <= now {
        return Err(Exit::refused(format!(
            "{given} ({}) has already passed, so nothing was put back. Give a time still to come.",
            when_words(at, now)
        )));
    }
    if (at - now).num_milliseconds() as f64 > NOT_NOW_MAX_MINUTES * 60_000. {
        return Err(Exit::refused(format!(
            "{given} is more than a year away; put it back for at most a year."
        )));
    }
    Ok(json!({"until": config::date(at.timestamp_millis())}))
}

/// The asks named by id, or one lane, said outright: never a whole lane by accident.
fn which(cmd: &str, args: &Args) -> Result<Value> {
    let lane = args.has("lane") || args.has("mine");
    if !args.words.is_empty() && lane {
        let flag = if args.has("mine") { "--mine" } else { "--lane" };
        return Err(Exit::error(format!(
            "Give showby {cmd} ask ids, or {flag} for a whole lane, not both."
        )));
    }
    if args.words.is_empty() && !lane {
        return Err(Exit::error(format!(
            "showby {cmd} needs the asks: their ids (showby {cmd} 12 14), every unanswered ask of a lane with --lane L (and --project P), or this checkout's own lane with --mine."
        )));
    }
    if args.has("mine") && args.has("lane") {
        return Err(Exit::error("Give --lane L or --mine, not both."));
    }
    if lane {
        if args.has("mine") {
            return config::location(args);
        }
        let name = js_trim(args.get("lane").unwrap_or_default());
        if name.is_empty() {
            return Err(Exit::error("--lane needs a lane name."));
        }
        return Ok(json!({"project": config::project(args)?, "lane": name}));
    }
    let ids = args
        .words
        .iter()
        .map(|word| {
            args::integer(word.strip_prefix('#').unwrap_or(word))
                .filter(|&n| n >= 0)
                .map(Value::from)
                .ok_or_else(|| {
                    Exit::error(format!(
                        r#""{word}" is not an ask id; give numbers, such as: showby {cmd} 12 14"#
                    ))
                })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"ids": ids}))
}

fn post(client: &Client, name: &str, input: Value) -> Result<Value> {
    client.post(name, input).map_err(|e| {
        if e.kind == "not_found" && e.message.contains("operation") {
            Exit::refused(format!(
                "The Showby at {} is too old to snooze asks. Update it.",
                client.url
            ))
        } else {
            e
        }
    })
}

fn report(result: &Value, done: impl Fn(&Value) -> String) -> Result {
    for ask in list(&result["asks"]) {
        println!("{}: {}", done(ask), text(&ask["question"]));
    }
    for left in list(&result["left"]) {
        let ask = &left["ask"];
        println!(
            "ask {} in {} is left as it was: {}",
            ask["id"],
            pair(ask),
            text(&left["why"])
        );
    }
    finish(result)
}

fn finish(result: &Value) -> Result {
    if list(&result["asks"]).is_empty() {
        Err(Exit::refused(""))
    } else {
        Ok(())
    }
}

pub fn run(cmd: &str, args: &Args) -> Result {
    let mut input = which(cmd, args)?;
    if cmd == "unsnooze" {
        let client = Client::connect()?;
        let result = post(&client, "unsnoozeAsks", input)?;
        if args.has("json") {
            output(&result)?;
            return finish(&result);
        }
        return report(&result, |ask| {
            format!(
                "ask {} in {} is back in the queue now",
                ask["id"],
                pair(ask)
            )
        });
    }
    if !args.has("until") && !args.has("for") {
        return Err(Exit::error(
            "showby snooze needs when the asks come back: --until 18:30 (this machine's local time) or --for 2h.",
        ));
    }
    let now = Local::now();
    let when = time(
        "snooze",
        args.get("until"),
        args.get("for"),
        ("--until", "--for"),
        now,
    )?;
    for (key, value) in when.as_object().unwrap() {
        input[key] = value.clone();
    }
    let client = Client::connect()?;
    let result = post(&client, "snoozeAsks", input)?;
    if args.has("json") {
        output(&result)?;
        return finish(&result);
    }
    let code = report(&result, |ask| {
        let by = if ask["snoozedBy"] == "person" {
            ", as the person had put it back"
        } else {
            ""
        };
        format!(
            "ask {} in {} is put back until {}{by}, and comes back by itself then",
            ask["id"],
            pair(ask),
            iso_words(text(&ask["snoozedUntil"]), now)
        )
    });
    let mine: Vec<String> = list(&result["asks"])
        .iter()
        .filter(|ask| ask["snoozedBy"] == "agent")
        .map(|ask| ask["id"].to_string())
        .collect();
    if !mine.is_empty() {
        println!(
            "To bring them back sooner: showby unsnooze {}",
            mine.join(" ")
        );
    }
    code
}
