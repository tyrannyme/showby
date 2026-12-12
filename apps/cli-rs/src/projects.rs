use crate::{Args, Exit, Result, Value, api::Client, ask, config, count, json, list, output, text};

fn forbidden(e: Exit, msg: impl Into<String>) -> Exit {
    if e.kind == "forbidden" {
        Exit::refused(msg)
    } else {
        e
    }
}

fn icon(args: &Args) -> Result {
    let project = config::location(args)?["project"].take();
    if args.has("clear") {
        if !args.words.is_empty() {
            return Err(Exit::error(
                "showby project icon --clear takes no file; it removes the icon.",
            ));
        }
        let permission = r#"Only the person removes an icon, so this needs a token with the "answer" scope, such as the person's token."#;
        let result = Client::connect()?
            .post("clearProjectIcon", json!({"project": project}))
            .map_err(|e| forbidden(e, permission))?;
        if args.has("json") {
            return output(&result);
        }
        println!(
            "removed the icon of {}; agents will not be nudged to add one",
            text(&project)
        );
        return Ok(());
    }
    let name = args.first();
    if name.is_empty() || args.words.len() != 1 {
        return Err(Exit::error(
            "showby project icon needs one picture file, such as: showby project icon public/favicon.svg",
        ));
    }
    let path = ask::check_file(name)?;
    let kb = path.metadata()?.len().div_ceil(1024);
    if kb > 256 {
        return Err(Exit::refused(format!(
            "{name} is {kb} KB. An icon is a PNG, JPEG, WebP or SVG file of at most 256 KB."
        )));
    }
    let client = Client::connect()?;
    let (file, _) = ask::upload(&client, &path)?;
    let by = if args.has("person") {
        "person"
    } else {
        "agent"
    };
    let result = client.post(
        "setProjectIcon",
        json!({"project": project, "blob": file["blob"], "by": by}),
    ).map_err(|e| {
        if by == "person" {
            let permission = r#"Only the person sets an icon with --person, so this needs a token with the "answer" scope."#;
            forbidden(e, permission)
        } else {
            e
        }
    })?;
    if args.has("json") {
        return output(&result);
    }
    let whose = if result["icon"]["setBy"] == "person" {
        "the person's choice"
    } else {
        "an agent's choice"
    };
    println!(
        "set the icon of {} from {name}, as {whose}",
        text(&result["project"])
    );
    Ok(())
}

fn projects(args: &Args) -> Result {
    let response = Client::connect()?.empty("listProjects")?;
    let projects = list(&response["projects"]);
    if args.has("json") {
        return output(&json!({"projects":projects}));
    }
    if projects.is_empty() {
        println!("no projects yet; a project starts with its first ask");
    }
    let mut bare = None;
    for p in projects {
        let name = text(&p["name"]);
        let flags = ["focused", "paused"]
            .into_iter()
            .filter(|k| p[*k] == true)
            .collect::<Vec<_>>();
        let state = if flags.is_empty() {
            String::new()
        } else {
            format!(" ({})", flags.join(", "))
        };
        let held = if p["held"].as_u64().unwrap_or(0) > 0 {
            format!(", {} held", p["held"])
        } else {
            String::new()
        };
        let icon = match p["icon"]["setBy"].as_str() {
            Some("person") => "icon chosen by the person",
            Some(_) => "icon set by an agent",
            None if !p["iconRemovedAt"].is_null() => "icon removed by the person",
            _ => {
                bare.get_or_insert(name);
                "no icon"
            }
        };
        println!(
            "{name}{state}: {}, {} in the window{held}, {icon}",
            open_count(p),
            p["inWindow"]
        );
    }
    if let Some(project) = bare {
        println!(
            "an agent can add a missing icon with: {}",
            ask::icon_command(project)
        );
    }
    Ok(())
}

fn open_count(p: &Value) -> String {
    count(p["open"].as_u64().unwrap_or_default() as usize, "open ask")
}

pub fn run(cmd: &str, args: &Args) -> Result {
    if cmd == "project" {
        return icon(args);
    }
    if cmd == "projects" {
        return projects(args);
    }
    let off = args.has("off");
    let name = args.first().trim();
    if off && !args.words.is_empty() {
        return Err(Exit::error(
            "showby focus --off takes no project name; it lifts the focus whatever it is on.",
        ));
    }
    if !off && name.is_empty() {
        return Err(Exit::error(format!(
            "showby {cmd} needs a project name, such as: showby {cmd} game. See them with: showby projects"
        )));
    }
    let client = Client::connect()?;
    let person = |e| {
        forbidden(
            e,
            format!(
                "showby {cmd} changes what the person sees, so it needs a token with the \"answer\" scope, such as the person's token."
            ),
        )
    };
    if cmd == "focus" {
        let result = client
            .post("setFocus", json!({"project":(!off).then_some(name)}))
            .map_err(person)?;
        if off {
            println!("no focus: every project's asks may enter the window");
        } else {
            println!(
                "focused on {}: only its asks enter the window until you run: showby focus --off",
                text(&result["focus"])
            );
        }
        return Ok(());
    }
    let pause = cmd == "pause";
    let current = if pause {
        client.empty("queue").ok()
    } else {
        None
    };
    let p = client
        .post("setProject", json!({"name":name,"paused":pause}))
        .map_err(person)?;
    let name = text(&p["name"]);
    let open = open_count(&p);
    if pause {
        println!(
            "paused {name}: its {open} wait out of the window, and new ones are still taken. Undo with: showby resume {name}"
        );
        if current.is_some_and(|q| q["focus"] == name) {
            println!("the focus on {name} is lifted");
        }
    } else {
        println!("resumed {name}: its {open} rejoin the line where their age puts them");
    }
    Ok(())
}
