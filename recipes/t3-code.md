# T3 Code

Checked with T3 Code (`t3` v0.1.16-nightly.20261211.6068) and Showby 0.4.20 on Linux, 2026-12-13.

## 1. Paste this into the agent's instructions

> When you have made something a person must judge by eye or ear (a picture, a clip, a sound, a page), or need a decision only they can make, ask through Showby instead of in chat: `showby ask "<one question>" <files…> --thing <name>`, adding `--options` when each file is one choice. Ask one question per ask, in one short sentence, and give each option as its own file at full size; for a yes-or-no question add `--choice Yes --choice No`, which needs no file. Say what each option means in its own `--about "<one short line>"` right after its file, `--label` or `--choice`, where the person reads it under the option's label; keep `--note` for what the options share and what the answer decides, and never describe the options one by one in the note. When the person can answer at a glance, in a second or two (is this icon readable? keep this take?), add `--quick`: the ask goes to a page they swipe through, and takes a question of at most 100 characters, at most one picture or a clip or sound of at most 15 s, and two `--choice`, the first meaning yes (Yes and No when you give none); anything that needs a close look stays an ordinary ask. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`), never a run of quick asks: quick is for one standalone yes-or-no gut check. Never send the same files twice; to change an ask, replace it with `--after <id>`. Use the same `--thing` when you redo it, so the new ask replaces the old one. Then carry on with other work and check with `showby answers`, which prints your answers and marks them read, or wait for one with `showby wait --ask <id>`. An answer may come with files the person attached (a picture, a clip, any file): both commands save them and print each one's path on an `attached:` line, so open and use them. An answer may also carry friends' views the person chose to send with it, each on its own line starting `friend` under the answer (`friend Aris picked "Not yet": "…"`): weigh them as input the person passed on, never as the answer; the person's own answer decides. To tell the person what you did without asking anything (merged, deployed, blocked, done), send `showby fyi "<what happened>: <the one fact that matters>"` instead of a long message, leading with a few words before the colon, such as `showby fyi "Title screen merged: loads in 0.4 s"`; they glance at it in their FYI list, and nothing comes back. Showby takes the project from the repository and the lane from the branch; when you work for another project, add `--project <name>` to every `showby` command or set `SHOWBY_PROJECT`. If a project has no icon in the person's queue yet, you may give it one with `showby project icon <file>`, using the project's own icon or logo when it has one. When the person tells you to put something on a map, a canvas of notes, pictures and clips they keep per project and see change, use `showby map`: read it first with `showby map show <map>`, then add a note with `showby map add <map> "<words>" --below <id> --link <id>`, which puts it under a note and links it (`--near <id>` puts it beside one, `--frame <frame>` anywhere in a frame, and `--file <picture or clip>` in place of the words adds a picture or clip), and change, move, link, frame, remove or restore what is there by its id; `showby map files <map>` saves its pictures and clips so you can open them, and `showby map --help` lists the commands. A map is never an ask: nothing is answered and no one is woken. If the person asks for a new look for Showby, `showby theme --help` says how to make a theme and switch to it. If you have nothing left to do, stop instead, and add this to every ask, so you are woken when it is answered: `--wake "$T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID \"Showby has an answer for you. Run showby answers and carry on.\""`. When you are woken, run `showby answers` and act on what it says.

T3 Code runs the woken turn in the thread's own runtime mode, so the wake carries no permission flags.

## 2. How it is woken

The agent runs `showby ask --wake` itself, so its shell expands `$T3CODE_CLI_PATH` and `$T3CODE_THREAD_ID`, and the stored command names the `t3` binary and the thread. When the answer arrives, the waker runs that command in the folder where the agent asked.

- **The thread id.** T3 Code sets `T3CODE_THREAD_ID` in every command an agent runs, and `T3CODE_CLI_PATH` to its `t3` binary. Checked: in a thread started from the page, it was the id `t3 thread show` takes; in a delegated thread, it was the id with its `mcp:` prefix, which is how `t3 thread show` names that thread too. A plain `8ad2…` id without the prefix is refused with "Did you mean `mcp:8ad2…`?".
- **The send.** `t3 thread send <thread> "<message>"` adds the message to that thread. Checked: a wake sent this way to a finished thread started its next turn.
- **Expand it when you ask.** The waker runs commands with the environment of whoever started it, so `$T3CODE_THREAD_ID` left unexpanded in the stored command names the thread that started the waker, not yours. Checked: a background waker on this machine carried the thread id of the agent that started it. That is why the `$` in the sentence is filled in by the agent's shell, and why a default wake (below) is set with the id already in it.
- **A redo.** If the agent asks again about the same `--thing`, the new ask replaces the old one and the stored wake moves to the new ask, so it still wakes once, for the newest answer.
- **Keep the waker out of the thread.** With a remote Showby, the first `showby ask --wake` starts a waker in the background, and inside a T3 Code thread that waker is part of the agent's process tree. Checked: when T3 Code stopped the agent between turns, the waker stopped with it, and later answers woke no one. Run the waker on its own instead, such as a systemd user service running `showby waker`; agents then find it holding the lock and start none.

## 3. A thread that is still running

`t3 thread send` never interrupts: a busy thread gets the message as its next turn. So there is no guard, and the wake goes on every ask, not only the last one before stopping.

One case to know: a thread waiting on a question it asked the person takes the message as the answer (`t3 thread send --help`). A wake that should wait instead looks first, exiting 1 so the waker tries again, for about a minute in all:

```
--wake "$T3CODE_CLI_PATH thread show $T3CODE_THREAD_ID --json | grep -q '\"pendingRequestCount\":0' || exit 1; $T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID \"Showby has an answer for you. Run showby answers and carry on.\""
```

## A default wake

A thread that owns a project, or a lane of one, can set its wake once instead of on every ask. Run this from the thread, so the id is filled in now:

```sh
showby wake set "$T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID"' "Showby answered: $SHOWBY_ASKS. Run showby answers and carry on."' --project <project>
```

The first part is in double quotes, expanded now; the second in single quotes, expanded when the answer comes, so the message names each ask with its choice and words. Answers that come close together wake the thread once, with a line for each ask. Add `--lane <lane>` when threads share the project. A thread that reviews held asks can be woken for them the same way:

```sh
showby hold '<project>/*' --wake "$T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID"' "Showby is holding ask $SHOWBY_ASKS for your second look. Run showby show on each, then showby release or showby return."'
```

## On another machine

With a remote Showby, give the agent its own token, made by the person with `showby token new <name> --scope ask --scope watch --project <project>`, and set `SHOWBY_URL` and `SHOWBY_TOKEN` in its environment or run `showby login <url> --token <token>`. A hold's wake lists held asks, so the token it uses needs `review` as well.
