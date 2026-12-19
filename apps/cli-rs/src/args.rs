use crate::{Exit, Result};
use std::collections::HashMap;

#[derive(Default)]
pub struct Args {
    pub verb: String,
    pub words: Vec<String>,
    flags: HashMap<String, Vec<String>>,
    /// Every option and word in the order given; a word has no name.
    pub order: Vec<(String, String)>,
}

impl Args {
    pub fn has(&self, key: &str) -> bool {
        self.flags.contains_key(key)
    }
    pub fn all(&self, key: &str) -> &[String] {
        self.flags.get(key).map(Vec::as_slice).unwrap_or_default()
    }
    pub fn get(&self, key: &str) -> Option<&str> {
        self.all(key).last().map(String::as_str)
    }
    pub fn set(&mut self, key: &str, value: &str) {
        self.flags.insert(key.into(), vec![value.into()]);
    }
    pub fn first(&self) -> &str {
        self.words.first().map_or("", String::as_str)
    }

    pub fn id(&self, cmd: &str) -> Result<i64> {
        self.named_id(cmd, "an ask id")
    }

    pub fn named_id(&self, cmd: &str, what: &str) -> Result<i64> {
        integer(self.first())
            .filter(|&n| n >= 0 && !self.first().is_empty())
            .ok_or_else(|| {
                Exit::error(format!(
                    r#""showby {cmd}" needs {what}, such as "showby {cmd} 12"."#
                ))
            })
    }

    pub fn optional_id(&self, key: &str, what: &str) -> Result<Option<i64>> {
        self.get(key)
            .map(|s| {
                integer(s).ok_or_else(|| {
                    Exit::error(format!(r#"--{key} takes {what}, such as 12; got "{s}"."#))
                })
            })
            .transpose()
    }

    pub fn parse(cmd: &str, argv: &[String]) -> Result<Self> {
        let first = argv.first().map_or("", String::as_str);
        let verbs = match cmd {
            "token" => "new list revoke",
            "plugin" => "add list enable disable remove",
            "theme" => "tokens new check add use list show preview remove",
            _ => "",
        };
        if !verbs.is_empty() && !verbs.split_whitespace().any(|v| v == first) {
            let hint = if cmd == "theme" { "the recipe" } else { "more" };
            return Err(Exit::error(format!(
                r#"showby {cmd} needs one of: {}. Run "showby {cmd} --help" for {hint}."#,
                verbs.replace(' ', ", ")
            )));
        }
        if cmd == "devices"
            && !argv.is_empty()
            && !first.starts_with('-')
            && !matches!(first, "revoke" | "remove-passkey")
        {
            return Err(Exit::error(
                r#"showby devices takes revoke <id> or remove-passkey <id>, or nothing to list them. Run "showby devices --help" for more."#,
            ));
        }
        let subcommand =
            !verbs.is_empty() || cmd == "backdrop" || (cmd == "devices" && !first.starts_with('-'));
        let (verb, argv) = if subcommand {
            (first, argv.get(1..).unwrap_or_default())
        } else {
            ("", argv)
        };
        let (strings, switches) = match cmd {
            "ask" => (
                "project lane thing after choice label about note snooze-until snooze-for wake",
                "options quick multi again no-wake wait json",
            ),
            "fyi" => ("project lane thing after label", "json"),
            "try" => ("project lane", "wait json"),
            "answers" => ("project lane", "peek json"),
            "wait" => ("project lane ask timeout", "json"),
            "status" | "show" => ("project lane", "json"),
            "withdraw" => ("project lane", ""),
            "snooze" => ("project lane until for", "mine json"),
            "unsnooze" => ("project lane", "mine json"),
            "release" => ("project lane question", ""),
            "return" => ("project lane reason", ""),
            "files" => ("project lane out", "force json"),
            "fame" => ("project lane", "clear json"),
            "login" => ("token", ""),
            "waker" => ("", "once"),
            "open" => ("", ""),
            "token" if verb == "new" => ("scope project lane", "json"),
            "token" | "devices" if matches!(verb, "revoke" | "remove-passkey") => ("", ""),
            "plugin" => ("", "enable json"),
            "signin" => ("label scope", "admin no-qr json"),
            "backdrop" => ("scheme fit anchor pixels scrim", "json"),
            "theme" => ("scheme name out", "json"),
            "token" | "devices" | "notify" | "held" | "projects" | "settings" => ("", "json"),
            "project" => ("project", "person clear json"),
            "hold" => ("wake", "no-wake"),
            "wake" => ("project lane", "json"),
            "pause" | "resume" | "unhold" => ("", ""),
            "focus" => ("", "off"),
            // files takes --out DIR, where move takes --out alone.
            "map files" => (
                "project lane file frame near below link at width color out",
                "json deleted force",
            ),
            c if c == "map" || c.starts_with("map ") => (
                "project lane file frame near below link at width color",
                "json out deleted",
            ),
            _ => {
                return Err(Exit::error(format!(
                    "showby {cmd} is not implemented in the Rust prototype."
                )));
            }
        };
        let mut args = Self {
            verb: verb.into(),
            ..Self::default()
        };
        let mut iter = argv.iter();
        let problem = |message: String| {
            Exit::error(format!(
                "{message}\nRun \"showby {cmd} --help\" to see its options."
            ))
        };
        while let Some(arg) = iter.next() {
            if arg == "--" {
                for word in iter.by_ref() {
                    args.words.push(word.clone());
                    args.order.push((String::new(), word.clone()));
                }
                break;
            }
            if !arg.starts_with('-') || arg == "-" {
                args.words.push(arg.clone());
                args.order.push((String::new(), arg.clone()));
                continue;
            }
            let Some(option) = arg.strip_prefix("--") else {
                return Err(unknown(cmd, arg));
            };
            let (key, inline) = option
                .split_once('=')
                .map_or((option, None), |(k, v)| (k, Some(v)));
            let value = if switches.split_whitespace().any(|k| k == key) {
                if inline.is_some() {
                    return Err(problem(format!(
                        "Option '--{key}' does not take an argument"
                    )));
                }
                ""
            } else if strings.split_whitespace().any(|k| k == key) {
                if let Some(value) = inline {
                    value
                } else {
                    let value = iter.next().ok_or_else(|| {
                        problem(format!("Option '--{key} <value>' argument missing"))
                    })?;
                    if value.starts_with('-') && value != "-" {
                        return Err(problem(format!(
                            "Option '--{key}' argument is ambiguous.\nDid you forget to specify the option argument for '--{key}'?\nTo specify an option argument starting with a dash use '--{key}=-XYZ'."
                        )));
                    }
                    value
                }
            } else {
                return Err(unknown(cmd, arg));
            };
            args.flags.entry(key.into()).or_default().push(value.into());
            args.order.push((key.into(), value.into()));
        }
        Ok(args)
    }
}

pub fn numeric(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() {
        return Some(0.0);
    }
    for (prefix, base) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = s.to_ascii_lowercase().strip_prefix(prefix) {
            return u64::from_str_radix(digits, base).ok().map(|n| n as f64);
        }
    }
    s.parse::<f64>().ok().filter(|n| n.is_finite())
}

pub fn integer(s: &str) -> Option<i64> {
    numeric(s)
        .filter(|n| n.fract() == 0.0 && n.abs() < i64::MAX as f64)
        .map(|n| n as i64)
}

fn unknown(cmd: &str, arg: &str) -> Exit {
    let q = serde_json::Value::from(arg);
    let files = if matches!(cmd, "ask" | "fyi") {
        " <files…>"
    } else {
        ""
    };
    let option = arg
        .strip_prefix("--")
        .unwrap_or(&arg[1..])
        .split('=')
        .next()
        .unwrap();
    if option.starts_with(|c: char| c.is_ascii_alphabetic())
        && option
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Exit::error(format!(
            "{q} is not an option of showby {cmd}. Run \"showby {cmd} --help\" to see its options.\nIf it is meant as text, put it after --, as in: showby {cmd} -- {q}{files}"
        ));
    }
    let what = match cmd {
        "ask" => "A question",
        "fyi" => "A line",
        _ => "Text",
    };
    Exit::error(format!(
        "{what} that starts with \"-\" reads as an option. Put it after --, with any options before the --, as in: showby {cmd} -- {q}{files}"
    ))
}

pub fn number(n: f64) -> crate::Value {
    if n.fract() == 0. && n.abs() < i64::MAX as f64 {
        crate::json!(n as i64)
    } else {
        crate::json!(n)
    }
}

/// JavaScript's `n.toFixed(digits)`: an exact tie rounds away from zero, where Rust's formatting
/// rounds it to even.
pub fn to_fixed(n: f64, digits: usize) -> String {
    let long = format!("{:.*}", digits + 40, n.abs());
    let (_, rest) = long.split_at(long.find('.').map_or(long.len(), |dot| dot + 1 + digits));
    let tie = rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0');
    let rounded = if tie {
        let step = 10f64.powi(-(digits as i32));
        format!("{:.*}", digits, n.abs() + step / 2.)
    } else {
        format!("{:.*}", digits, n.abs())
    };
    if n < 0. {
        format!("-{rounded}")
    } else {
        rounded
    }
}
