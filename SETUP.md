# Set up Showby

You are an AI agent, and the person asked you to set up Showby. Showby is one queue where AI agents show a person what they made (a picture, a clip, a sound, a page) and ask one question about it. The person answers on a web page, and the answer goes back to the agent that asked. One program, `showby`, is the whole thing on this machine: it runs the page at `http://127.0.0.1:4747` and starts it by itself when needed. Set up means four things: the program is installed, this project's agent instructions tell you to ask through Showby, one first ask is waiting, and the person knows where to answer it. Follow the steps in order, run every command yourself, and do nothing else.

## Before you start

Tell the person, in one or two lines: "I will install one program, showby, into your user folder (no admin rights), and add one paragraph to this project's agent instructions file. Nothing else changes."

## Step 1: install

Linux or macOS:

```sh
curl -fsSL https://showby.tyranny.me/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://showby.tyranny.me/install.ps1 | iex
```

It downloads the binary for this machine from the latest GitHub release of `tyrannyme/showby`, checks its SHA-256 against the release's `checksums.txt`, and puts it in `~/.local/bin/showby` (Windows: `%LOCALAPPDATA%\Programs\showby\showby.exe`). It asks nothing, exits 0 on success and 1 on failure, and its last line says what to run next. If `showby` is already installed, run it anyway: it replaces the program with the latest release and keeps the data. Check it:

```sh
showby --version
```

If `showby` is not found, the folder is not on PATH. Use the full path the installer printed (`~/.local/bin/showby`, or `& "$env:LOCALAPPDATA\Programs\showby\showby.exe"` in PowerShell) for every `showby` command in this guide, and give the person the one line the installer printed for adding it to PATH. Do not edit shell startup files or the user's PATH yourself.

If you run in a sandbox: the install needs network access and a writable home folder, and `showby` needs to start a server on 127.0.0.1 and write its data folder (`~/.local/share/showby`, `~/Library/Application Support/showby`, or `%LOCALAPPDATA%\showby`). If the download fails with a network error, or `showby try` below says Showby did not start or could not be reached, the sandbox is blocking it. Ask the person to run the install command in their own terminal, then `showby serve` there and leave it running, and carry on from Step 2. For Codex, [recipes/codex.md](https://github.com/tyrannyme/showby/blob/main/recipes/codex.md) shows the two settings that allow it.

## Step 2: teach yourself

Add the paragraph below to the instructions file your agent tool reads for this project, at the project's root. Claude Code reads `CLAUDE.md`. Codex and most other tools read `AGENTS.md`. If the file your tool reads exists, add the paragraph at its end under a heading `## Showby`; if it does not exist, create it with just that heading and paragraph. Do not touch other instructions files.

<!-- The paragraph: keep it identical to recipes/README.md (a test checks). -->

> When you have made something a person must judge by eye or ear (a picture, a clip, a sound, a page), or need a decision only they can make, ask through Showby instead of in chat: `showby ask "<one question>" <files…> --thing <name>`, adding `--options` when each file is one choice. Before an ask the person judges by eye, read the hall of fame with `showby fame`, the asks they marked as models of a good ask, and open the one most like yours with `showby fame <id>` to copy how it was made. Ask one question per ask, in one short sentence, and give each option as its own file at full size; play a sound before you send it, since one that is silent (nothing louder than -60 dB) is refused and must be rendered again; for a yes-or-no question add `--choice Yes --choice No`, which needs no file. Never add a choice that only says "None": the person can always press "None of these", so Showby refuses it. Say what each option means in its own `--about "<one short line>"` right after its file, `--label` or `--choice`, where the person reads it under the option's label; keep `--note` for what the options share and what the answer decides, and never describe the options one by one in the note. When more than one option may apply (which of these bugs to fix, which platforms to ship to), add `--multi`: the person picks any number of them, and `showby answers` names every pick, as in `chose "Islands", "Rivers"`, with a `remark on` line for each option the person wrote a few words on, picked or not; say a limit in the question if there is one ("pick up to two"). For one decision, such as which logo, leave it out and keep a single choice. When the person can answer at a glance, in a second or two (is this icon readable? keep this take?), add `--quick`: the ask goes to a page they swipe through, and takes a question of at most 100 characters, at most one picture or a clip or sound of at most 15 s, and two `--choice`, the first meaning yes (Yes and No when you give none); anything that needs a close look stays an ordinary ask. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`), never a run of quick asks: quick is for one standalone yes-or-no gut check. Never send the same files twice; to change an ask, replace it with `--after <id>`. Use the same `--thing` when you redo it, so the new ask replaces the old one. When the person says they cannot judge your asks until later (no sounds until 18:30, back tomorrow), never withdraw them to send again: put them back with `showby snooze <id>… --until 18:30`, or `showby snooze --lane <lane> --for 2h` for every open ask of a lane, and give a new ask made before then `--snooze-until 18:30`; they leave the person's window and come back by themselves, and `showby unsnooze` brings them back sooner if the person says so. Then carry on with other work and check with `showby answers`, which prints your answers and marks them read, or wait for one with `showby wait --ask <id>`. An answer may come with files the person attached (a picture, a clip, any file): both commands save them and print each one's path on an `attached:` line, so open and use them. An answer may also carry friends' views the person chose to send with it, each on its own line starting `friend` under the answer (`friend Aris picked "Not yet": "…"`): weigh them as input the person passed on, never as the answer; the person's own answer decides. To tell the person what you did without asking anything (merged, deployed, blocked, done), send `showby fyi "<what happened>: <the one fact that matters>"` instead of a long message, leading with a few words before the colon, such as `showby fyi "Title screen merged: loads in 0.4 s"`; they glance at it in their FYI list, and nothing comes back. Showby takes the project from the repository and the lane from the branch; when you work for another project, add `--project <name>` to every `showby` command or set `SHOWBY_PROJECT`. If a project has no icon in the person's queue yet, you may give it one with `showby project icon <file>`, using the project's own icon or logo when it has one. When the person tells you to put something on a map, a canvas of notes, pictures and clips they keep per project and see change, use `showby map`: read it first with `showby map show <map>`, then add a note with `showby map add <map> "<words>" --below <id> --link <id>`, which puts it under a note and links it (`--near <id>` puts it beside one, `--frame <frame>` anywhere in a frame, and `--file <picture or clip>` in place of the words adds a picture or clip), and change, move, link, frame, remove or restore what is there by its id; `showby map files <map>` saves its pictures and clips so you can open them, and `showby map --help` lists the commands. A map is never an ask: nothing is answered and no one is woken. If the person asks for a new look for Showby, `showby theme --help` says how to make a theme and switch to it.

Paste it without the leading `>`. If you are Claude Code, Codex or T3 Code, also add your tool's sentence below to the end of the same paragraph, so that when you stop with an ask open, its answer wakes you (other tools: leave it out). The `$…` in it stays as written; it is filled in when you ask.

Claude Code:

> If you have nothing left to do, stop instead, and add this to the last ask before you stop, so you are woken when it is answered: `--wake "${CLAUDE_CONFIG_DIR:+export CLAUDE_CONFIG_DIR='$CLAUDE_CONFIG_DIR'; }claude agents --json | grep -q $CLAUDE_CODE_SESSION_ID && exit 1; claude --resume $CLAUDE_CODE_SESSION_ID -p \"Showby has an answer for you. Run showby answers and carry on.\" --permission-mode acceptEdits"`. When you are woken, run `showby answers` and act on what it says.

Codex:

> If you have nothing left to do, stop instead, and add this to the last ask before you stop, so you are woken when it is answered: `--wake "${CODEX_HOME:+export CODEX_HOME='$CODEX_HOME'; }codex exec resume -c sandbox_mode=workspace-write $CODEX_THREAD_ID \"Showby has an answer for you. Run showby answers and carry on.\""`. When you are woken, run `showby answers` and act on what it says.

T3 Code:

> If you have nothing left to do, stop instead: an ask you make in this thread wakes this thread when it is answered, with no flag (in a delegated thread, it wakes that thread itself), so pass `--wake` only to run something else. When you are woken, run `showby answers` and do what it says: it prints this thread's answers whole and only its own, from every lane it asked in, then any asks held for this thread's second look, each with the command to release or return it. An ask whose `--wake` is one `t3 thread send` to another thread, such as your parent's (copy its id exactly as `T3CODE_THREAD_ID` gives it there), is read by that thread. You are woken once while anything is unread, and at most once more every 15 minutes when something new arrives, not once per answer, so read it all each time.

## Step 3: the first ask

```sh
showby try
```

It draws three small sample pictures and asks the person about them, as options A, B and C, through the same path as every ask. The first time, it also starts Showby in the background. Success looks like this, with exit code 0:

```
Showby was not running, so it was started in the background on port 4747; its log is …/serve.log
ask 1 is open, in front of the person now
  lane: my-project/main
  choices: "A", "B", "C"

This is a sample ask. Answer it at http://127.0.0.1:4747: press A, B or C, or click one.
The answer comes back here. Wait for it with: showby wait --ask 1
or read it later with: showby answers
```

Now run `showby try` once more, as a separate command. It replaces the first sample, so nothing piles up. If it says again that Showby was not running, your tool stops background programs when a command ends (Codex does), so the page will not stay up after you finish. Then tell the person to run `showby serve` in their own terminal and keep it open; the ask is kept. Do not wait for the answer now; the person answers when they open the page.

Then give the project an icon, which the person sees wherever the project is named. Look first for the project's own: its app icon, favicon or logo, in places such as `public/`, `static/`, `assets/`, files named `icon.*`, `favicon.*` or `logo.*`, or the icons an app manifest lists. If one is a PNG, JPEG, WebP or SVG file under 256 KB, use it as it is: `showby project icon <file>`. Only if the project has none, draw a very simple square SVG mark (one or two shapes: the project's initial or a plain symbol, readable at 20 pixels, no text beyond one letter) and use that. Never invent a brand when the project has one: an existing icon always wins. Say in your report which you did.

From now on, ask like this whenever the paragraph applies, for example:

```sh
showby ask "Which jump feels right?" a.mp4 b.mp4 --options --thing jump-arc
```

- One question per ask.
- Each option is its own file, at full size.
- Say what each option means with `--about "<one short line>"` right after it. The note only gives what the options share.
- Name the thing with `--thing`, so asking again about it replaces the old ask.

Read answers with `showby answers` (prints each answer once, then marks it read), or block until one ask is answered with `showby wait --ask <id>`. Exit codes: 0 done, 1 error, 2 refused (the message says why and what to do), 3 timed out.

## Step 4: tell the person

Report back, briefly:

- Showby is installed (give the version from `showby --version`) and its page is at the address `showby try` printed, usually http://127.0.0.1:4747. Open it to answer the sample ask that is waiting: press A, B or C. If Showby did not stay running (Step 3), say that they must first run `showby serve` in their own terminal and keep it open.
- What you changed: the file you edited or created (`CLAUDE.md` or `AGENTS.md`) and that you added the Showby paragraph to it. If `showby` is not on PATH, the one line to add it.
- The project's icon: which file you used, or that you drew a simple one because the project had none.
- Optional next steps: notifications on a phone ([README: On a phone](https://github.com/tyrannyme/showby#on-a-phone)), or running Showby in their own Cloudflare account ([README: Cloudflare](https://github.com/tyrannyme/showby#in-your-own-cloudflare-account)).

## If something goes wrong

- **No binary for this machine** (the installer says so, or the download 404s): binaries exist for Linux and macOS on x64 and arm64 (glibc only) and Windows x64. Tell the person; do not build from source unless they ask.
- **Checksum mismatch:** stop. Do not run anything downloaded. Tell the person exactly what the installer printed.
- **The port is taken:** `showby try` says something else answers at port 4747, or that Showby did not start. Run the `showby login http://127.0.0.1:4757` it suggests (a warning that nothing answers there yet is expected), then `showby try` again. The page is then at that address.
- **Behind a proxy:** set `HTTPS_PROXY` for the install command, as for any download.
- **Windows Defender or SmartScreen** blocks `showby.exe`: it is unsigned. Tell the person; they can allow it in Windows Security. Do not change security settings yourself.
- **Nothing listening** because a sandbox blocks 127.0.0.1: see the sandbox paragraph in Step 1.

## Other ways to run it

- On one machine for several others, over Tailscale or another private network: [README: On another machine](https://github.com/tyrannyme/showby#on-another-machine-over-a-private-network).
- In the person's own Cloudflare account, so it is reachable from anywhere: [README: Cloudflare](https://github.com/tyrannyme/showby#in-your-own-cloudflare-account).
