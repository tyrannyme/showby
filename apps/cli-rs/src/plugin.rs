use crate::{
    Args, Exit, Result, access::made_by, api::Client, ask, config, count, json, list, output,
    schema, text,
};
use std::{fs, path::Path};

fn walk(dir: &Path, relative: &Path, files: &mut Vec<String>) -> Result {
    let mut entries = fs::read_dir(dir.join(relative))?.collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_cached_key(|e| {
        e.file_name()
            .to_string_lossy()
            .encode_utf16()
            .collect::<Vec<_>>()
    });
    for entry in entries {
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let path = relative.join(entry.file_name());
        if entry.path().is_dir() {
            walk(dir, &path, files)?;
        } else if path != Path::new("showby.json") {
            files.push(
                path.to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/"),
            );
        }
    }
    Ok(())
}

fn add(args: &Args) -> Result {
    if args.first().is_empty() {
        return Err(Exit::error(
            "showby plugin add needs a folder holding showby.json.",
        ));
    }
    let dir = config::absolute(args.first());
    let path = dir.join("showby.json");
    let manifest = fs::read_to_string(&path)
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                format!(
                    "ENOENT: no such file or directory, open '{}'",
                    path.display()
                )
            } else {
                err.to_string()
            }
        })
        .and_then(|source| schema::parse(&source))
        .and_then(|input| schema::validate("plugin", &input))
        .map_err(|problem| {
            Exit::error(format!(
                "{} is not a usable plugin manifest: {problem}",
                path.display()
            ))
        })?;
    let mut paths = Vec::new();
    walk(&dir, Path::new(""), &mut paths)?;
    let client = Client::connect()?;
    let mut files = vec![];
    for path in paths {
        let (uploaded, _) = ask::upload(&client, &dir.join(&path))?;
        let mut file = json!({"path":path, "blob":uploaded["blob"]});
        if let Some(mime) = uploaded.get("mime") {
            file["mime"] = mime.clone();
        }
        files.push(file);
    }
    let id = text(&manifest["id"]);
    let mut installed = client.post("putPlugin", json!({"manifest":manifest, "files":files}))?;
    if args.has("enable") && installed["enabled"] != true {
        installed = client.post("setPluginEnabled", json!({"id": id, "enabled": true}))?;
    }
    if args.has("json") {
        return output(&installed);
    }
    let what = format!(
        "plugin {id} {} ({})",
        text(&manifest["version"]),
        count(files.len(), "file")
    );
    if installed["enabled"] == true {
        println!("installed {what}; it is on");
    } else {
        println!(
            "installed {what}; it is off until you turn it on, once you have read it: showby plugin enable {id}"
        );
    }
    Ok(())
}

pub fn run(args: &Args) -> Result {
    let verb = args.verb.as_str();
    if verb == "add" {
        return add(args);
    }
    let client = Client::connect()?;
    if verb == "list" {
        let result = client.empty("listPlugins")?;
        let plugins = list(&result["plugins"]);
        if args.has("json") {
            return output(&json!({"plugins":plugins}));
        }
        if plugins.is_empty() {
            println!("no plugins installed");
        }
        for p in plugins {
            let state = if p["enabled"] == true { "on" } else { "off" };
            let by = if p["madeBy"].is_null() {
                String::new()
            } else {
                format!("  {}", made_by(&p["madeBy"]))
            };
            let m = &p["manifest"];
            println!(
                "{}  {}  {state}  {}{by}",
                text(&m["id"]),
                text(&m["version"]),
                text(&m["name"])
            );
        }
        return Ok(());
    }
    let id = args.first();
    if id.is_empty() {
        return Err(Exit::error(format!(
            "showby plugin {verb} needs a plugin id; see \"showby plugin list\"."
        )));
    }
    if verb == "remove" {
        let result = client.post("deletePlugin", json!({"id":id}))?;
        if result["deleted"] == true {
            println!("removed plugin {id}");
        } else {
            println!("there is no plugin {id}");
        }
    } else {
        let result = client.post(
            "setPluginEnabled",
            json!({"id":id,"enabled":verb=="enable"}),
        )?;
        let state = if result["enabled"] == true {
            "on"
        } else {
            "off"
        };
        println!("plugin {} is {state}", text(&result["manifest"]["id"]));
    }
    Ok(())
}
