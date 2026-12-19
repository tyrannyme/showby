# Codex

Checked with codex-cli 0.172.0 on Linux, 2026-11-28.

## 1. Paste this into `AGENTS.md`

> When you have made something a person must judge by eye or ear (a picture, a clip, a sound, a page), or need a decision only they can make, ask through Showby instead of in chat: `showby ask "<one question>" <files…> --thing <name>`, adding `--options` when each file is one choice. Before an ask the person judges by eye, read the hall of fame with `showby fame`, the asks they marked as models of a good ask, and open the one most like yours with `showby fame <id>` to copy how it was made. Ask one question per ask, in one short sentence, and give each option as its own file at full size; play a sound before you send it, since one that is silent (nothing louder than -60 dB) is refused and must be rendered again; for a yes-or-no question add `--choice Yes --choice No`, which needs no file. Say what each option means in its own `--about "<one short line>"` right after its file, `--label` or `--choice`, where the person reads it under the option's label; keep `--note` for what the options share and what the answer decides, and never describe the options one by one in the note. When more than one option may apply (which of these bugs to fix, which platforms to ship to), add `--multi`: the person picks any number of them, and `showby answers` names every pick, as in `chose "Islands", "Rivers"`; say a limit in the question if there is one ("pick up to two"). For one decision, such as which logo, leave it out and keep a single choice. When the person can answer at a glance, in a second or two (is this icon readable? keep this take?), add `--quick`: the ask goes to a page they swipe through, and takes a question of at most 100 characters, at most one picture or a clip or sound of at most 15 s, and two `--choice`, the first meaning yes (Yes and No when you give none); anything that needs a close look stays an ordinary ask. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`), never a run of quick asks: quick is for one standalone yes-or-no gut check. Never send the same files twice; to change an ask, replace it with `--after <id>`. Use the same `--thing` when you redo it, so the new ask replaces the old one. Then carry on with other work and check with `showby answers`, which prints your answers and marks them read, or wait for one with `showby wait --ask <id>`. An answer may come with files the person attached (a picture, a clip, any file): both commands save them and print each one's path on an `attached:` line, so open and use them. An answer may also carry friends' views the person chose to send with it, each on its own line starting `friend` under the answer (`friend Aris picked "Not yet": "…"`): weigh them as input the person passed on, never as the answer; the person's own answer decides. To tell the person what you did without asking anything (merged, deployed, blocked, done), send `showby fyi "<what happened>: <the one fact that matters>"` instead of a long message, leading with a few words before the colon, such as `showby fyi "Title screen merged: loads in 0.4 s"`; they glance at it in their FYI list, and nothing comes back. Showby takes the project from the repository and the lane from the branch; when you work for another project, add `--project <name>` to every `showby` command or set `SHOWBY_PROJECT`. If a project has no icon in the person's queue yet, you may give it one with `showby project icon <file>`, using the project's own icon or logo when it has one. When the person tells you to put something on a map, a canvas of notes, pictures and clips they keep per project and see change, use `showby map`: read it first with `showby map show <map>`, then add a note with `showby map add <map> "<words>" --below <id> --link <id>`, which puts it under a note and links it (`--near <id>` puts it beside one, `--frame <frame>` anywhere in a frame, and `--file <picture or clip>` in place of the words adds a picture or clip), and change, move, link, frame, remove or restore what is there by its id; `showby map files <map>` saves its pictures and clips so you can open them, and `showby map --help` lists the commands. A map is never an ask: nothing is answered and no one is woken. If the person asks for a new look for Showby, `showby theme --help` says how to make a theme and switch to it. If you have nothing left to do, stop instead, and add this to the last ask before you stop, so you are woken when it is answered: `--wake "${CODEX_HOME:+export CODEX_HOME='$CODEX_HOME'; }codex exec resume -c sandbox_mode=workspace-write $CODEX_THREAD_ID \"Showby has an answer for you. Run showby answers and carry on.\""`. When you are woken, run `showby answers` and act on what it says.

## 2. Let Codex reach Showby

Codex's `workspace-write` sandbox blocks the network, the loopback address included, and writes outside the workspace. Checked: inside it, `curl http://127.0.0.1:<port>/` failed and a file outside the workspace could not be written. `showby` needs both, so add this to `~/.codex/config.toml`, with Showby's data folder written out in full (`~/.local/share/showby` on Linux, `~/Library/Application Support/showby` on macOS, `%LOCALAPPDATA%\showby` on Windows, or `SHOWBY_HOME`):

```toml
[sandbox_workspace_write]
network_access = true
writable_roots = ["/full/path/to/showby/data"]
```

Checked with the same keys given as `-c` overrides: loopback and the outside folder both worked.

Start Showby yourself, with `showby serve` in its own terminal, before the agent asks. Otherwise the first `showby` command starts the server and its waker from inside the sandbox, where they would stay.

## 3. How it is woken

The agent runs `showby ask --wake` itself, so its shell expands `$CODEX_THREAD_ID` and the stored command names the session. When the answer arrives, the waker runs that command in the folder where the agent asked.

- **The session id.** Codex sets `CODEX_THREAD_ID` in every command it runs. Checked: inside `codex exec`, it matched the `thread_id` that `--json` reported.
- **The resume.** `codex exec resume <id> "<prompt>"` adds a turn to that same session and exits. Checked: the resumed run reported the same `thread_id`, remembered the earlier turn, and answered the new prompt.
- **The config folder.** The waker runs the wake in its own environment, not the asking session's, so when `CODEX_HOME` is set there (a second account, say), the wake starts by exporting it, and `codex` looks in the folder that holds the session.
- **Permissions.** A resumed session does not keep its sandbox; `codex exec` starts read-only. Checked: a session started with `-s workspace-write` came back read-only. `codex exec resume` has no `--sandbox` flag, so the wake sets it with `-c sandbox_mode=workspace-write`. Checked: with it, the resumed session could write files again. `codex exec` never stops to ask for approval, so anything outside the sandbox fails.
- **Only its own answers.** An ask remembers, on this machine, the session that made it, from `$CODEX_THREAD_ID`. `showby answers` run in that session prints and marks read only the answers to its own asks, and those whose asker this machine does not know; another session's stay unread for it. Showby does not build this tool's wake by itself, since it needs a permission mode only you can choose, so the agent still passes `--wake`.
- **A redo.** If the agent asks again about the same `--thing` after it stopped, the new ask replaces the old one and the stored wake moves to the new ask, so it still wakes once, for the newest answer.

## 4. A session that is still open

Codex refuses to resume a session another process holds: `thread … already has an active writer`, with exit code 1. Checked twice: while a `codex exec` turn was running, and while the session sat idle in an open `codex resume` terminal. So a wake never runs a second copy. The waker tries up to 5 times in all over about a minute, then gives up and records it under `wakes/failed`. The answer is not lost: it stays unread until something runs `showby answers`, so in the open session, run it (or ask the agent to).

## On Windows

Codex runs commands in PowerShell there, so the variable and the inner quotes are written differently. PowerShell fills in the id when the agent runs `showby ask`; the stored command then reaches `cmd /d /s /c` wrapped whole in one more pair of quotes, which `cmd` removes, so it runs as `codex exec resume … "Showby has an answer for you. …"`. With `CODEX_HOME` set, start the wake with `set "CODEX_HOME=<that folder>" && `. Not yet checked on Windows:

```
--wake "codex exec resume -c sandbox_mode=workspace-write $env:CODEX_THREAD_ID `"Showby has an answer for you. Run showby answers and carry on.`""
```

## On another machine

With a remote Showby, give the agent its own token, made by the person with `showby token new <name> --scope ask --scope watch --project <project>`, and set `SHOWBY_URL` and `SHOWBY_TOKEN` in its environment or run `showby login <url> --token <token>`. `--project` keeps the token to that project: it cannot ask in, withdraw from or read the answers of any other. `watch` lets `showby status` work and lets the waker clear wakes for withdrawn or replaced asks; it can also read every project's asks, so to keep projects apart, make the token with `--scope ask` only.
