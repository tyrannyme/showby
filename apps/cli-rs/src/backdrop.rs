use crate::{
    Args, Exit, Result, Value,
    api::Client,
    args::{number, numeric},
    ask, json, list, output, text, theme,
};

const REFUSED: &str = "The backdrop is the person's choice, and this token may only ask.\nAsk the person which picture they would like, then they can run: showby backdrop set <file>\nor choose one on the page, in Settings, under Empty queue.";

fn forbidden(e: Exit) -> Exit {
    if e.kind == "forbidden" {
        Exit::refused(REFUSED)
    } else {
        e
    }
}

fn option<'a>(args: &'a Args, key: &str, choices: &[&str]) -> Result<Option<&'a str>> {
    let value = args.get(key);
    if let Some(v) = value
        && !choices.contains(&v)
    {
        return Err(Exit::error(format!(
            "--{key} is one of {}; \"{v}\" is not.",
            choices.join(", ")
        )));
    }
    Ok(value)
}

fn describe(p: &Value) -> String {
    let kb = p["size"].as_u64().unwrap_or_default().div_ceil(1024);
    let scrim = p["scrim"]
        .as_f64()
        .map_or("auto".into(), |n| format!("{n:.2}"));
    format!(
        "{}, {kb} KB · fit {} · anchor {} · pixels {} · scrim {scrim}",
        text(&p["mime"]),
        text(&p["fit"]),
        text(&p["anchor"]),
        text(&p["pixels"])
    )
}

pub fn run(args: &Args) -> Result {
    let scheme = option(args, "scheme", &["dark", "light", "both"])?.unwrap_or("both");
    let mut body = json!({"scheme":scheme});
    match args.verb.as_str() {
        "show" => {
            let page = Client::connect()?.empty("emptyPage")?;
            if args.has("json") {
                return output(&page);
            }
            let dark = !page["dark"].is_null();
            println!(
                "dark   {}",
                if dark {
                    describe(&page["dark"])
                } else {
                    "none".into()
                }
            );
            println!(
                "light  {}",
                if !page["light"].is_null() {
                    describe(&page["light"])
                } else if dark {
                    "uses the dark picture".into()
                } else {
                    "none".into()
                }
            );
            println!(
                "words  {} / {}",
                page["headline"]
                    .as_str()
                    .unwrap_or("Nothing waits for you."),
                page["line"]
                    .as_str()
                    .unwrap_or("New asks appear here as agents send them.")
            );
            println!("It shows only when nothing waits.");
            return Ok(());
        }
        "clear" => {
            let page = Client::connect()?
                .post("clearBackdrop", body)
                .map_err(forbidden)?;
            if args.has("json") {
                return output(&page);
            }
            let which = if scheme == "both" {
                "the backdrop".into()
            } else {
                format!("the {scheme} backdrop")
            };
            println!("removed {which}; the empty queue shows the plain room");
            return Ok(());
        }
        "set" => (),
        _ => {
            return Err(Exit::error(
                r#"showby backdrop is one of set, show or clear, such as: showby backdrop set dusk.png. Run "showby backdrop --help"."#,
            ));
        }
    }
    let scrim = args
        .get("scrim")
        .map(|s| {
            numeric(s)
                .filter(|n| !s.trim().is_empty() && (0.0..=1.0).contains(n))
                .ok_or_else(|| {
                    Exit::error(format!(
                        "--scrim is a number from 0 to 1, such as 0.5; \"{s}\" is not."
                    ))
                })
        })
        .transpose()?;
    for (key, choices) in [
        ("fit", &["cover", "contain"][..]),
        (
            "anchor",
            &[
                "center",
                "top",
                "bottom",
                "left",
                "right",
                "top-left",
                "top-right",
                "bottom-left",
                "bottom-right",
            ],
        ),
        ("pixels", &["crisp", "smooth", "auto"]),
    ] {
        if let Some(v) = option(args, key, choices)? {
            body[key] = json!(v);
        }
    }
    if let Some(n) = scrim {
        body["scrim"] = number(n);
    }
    if args.words.len() > 1 {
        return Err(Exit::error("showby backdrop set takes one picture file."));
    }
    let client = Client::connect()?;
    if !list(&client.empty("me")?["scopes"])
        .iter()
        .any(|v| v == "answer")
    {
        return Err(Exit::refused(REFUSED));
    }
    let name = args.first();
    if !name.is_empty() {
        let path = ask::check_file(name)?;
        let size = path.metadata()?.len();
        if size > 8 * 1024 * 1024 {
            return Err(Exit::refused(format!(
                "{name} is {:.1} MB. A backdrop is a PNG, JPEG, WebP, AVIF or GIF file of at most 8 MB.",
                size as f64 / 1048576.0
            )));
        }
        body["blob"] = ask::upload(&client, &path)?.0["blob"].take();
    } else if body.as_object().unwrap().len() == 1 {
        return Err(Exit::error(
            "showby backdrop set needs a picture file, such as: showby backdrop set dusk.png\nWithout a file it changes the options of the current one, such as: showby backdrop set --scrim 0.6",
        ));
    }
    let page = client.post("setBackdrop", body).map_err(forbidden)?;
    if args.has("json") {
        return output(&page);
    }
    let target = &page[if scheme == "light" { "light" } else { "dark" }];
    let action = if name.is_empty() {
        "changed the backdrop".into()
    } else {
        format!("set {name} as the backdrop")
    };
    let suffix = if scheme == "both" {
        String::new()
    } else {
        format!(" in the {scheme} scheme")
    };
    println!("{action} for the empty queue{suffix}");
    if !target.is_null() {
        println!("{}", describe(target));
    }
    println!("It shows only when nothing waits; an ask in front always gets the neutral room.");
    let safe = theme::DATA["safeScrim"].as_f64().unwrap();
    if scrim.is_some_and(|n| n < safe) {
        eprintln!(
            "Below {safe:.2}, the words can be hard to read over light parts of a picture (under 4.5:1). Settings on the page shows how they read over this one; leave out --scrim to let the page choose."
        );
    }
    Ok(())
}
