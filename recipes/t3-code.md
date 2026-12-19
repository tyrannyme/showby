# T3 Code

Checked with T3 Code (`t3` v0.1.16-nightly.20261211.6068) and Showby 0.4.20 on Linux, 2026-12-13. The wake Showby builds by itself (section 2) was checked on 2026-12-19 against `t3` v0.1.17-nightly.20261219.6451's help and this machine's wake records, and run against a stand-in `t3` that records what it is sent, not a real thread.

## 1. Paste this into the agent's instructions

> When you have made something a person must judge by eye or ear (a picture, a clip, a sound, a page), or need a decision only they can make, ask through Showby instead of in chat: `showby ask "<one question>" <files…> --thing <name>`, adding `--options` when each file is one choice. Ask one question per ask, in one short sentence, and give each option as its own file at full size; for a yes-or-no question add `--choice Yes --choice No`, which needs no file. Say what each option means in its own `--about "<one short line>"` right after its file, `--label` or `--choice`, where the person reads it under the option's label; keep `--note` for what the options share and what the answer decides, and never describe the options one by one in the note. When the person can answer at a glance, in a second or two (is this icon readable? keep this take?), add `--quick`: the ask goes to a page they swipe through, and takes a question of at most 100 characters, at most one picture or a clip or sound of at most 15 s, and two `--choice`, the first meaning yes (Yes and No when you give none); anything that needs a close look stays an ordinary ask. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`), never a run of quick asks: quick is for one standalone yes-or-no gut check. Never send the same files twice; to change an ask, replace it with `--after <id>`. Use the same `--thing` when you redo it, so the new ask replaces the old one. Then carry on with other work and check with `showby answers`, which prints your answers and marks them read, or wait for one with `showby wait --ask <id>`. An answer may come with files the person attached (a picture, a clip, any file): both commands save them and print each one's path on an `attached:` line, so open and use them. An answer may also carry friends' views the person chose to send with it, each on its own line starting `friend` under the answer (`friend Aris picked "Not yet": "…"`): weigh them as input the person passed on, never as the answer; the person's own answer decides. To tell the person what you did without asking anything (merged, deployed, blocked, done), send `showby fyi "<what happened>: <the one fact that matters>"` instead of a long message, leading with a few words before the colon, such as `showby fyi "Title screen merged: loads in 0.4 s"`; they glance at it in their FYI list, and nothing comes back. Showby takes the project from the repository and the lane from the branch; when you work for another project, add `--project <name>` to every `showby` command or set `SHOWBY_PROJECT`. If a project has no icon in the person's queue yet, you may give it one with `showby project icon <file>`, using the project's own icon or logo when it has one. When the person tells you to put something on a map, a canvas of notes, pictures and clips they keep per project and see change, use `showby map`: read it first with `showby map show <map>`, then add a note with `showby map add <map> "<words>" --below <id> --link <id>`, which puts it under a note and links it (`--near <id>` puts it beside one, `--frame <frame>` anywhere in a frame, and `--file <picture or clip>` in place of the words adds a picture or clip), and change, move, link, frame, remove or restore what is there by its id; `showby map files <map>` saves its pictures and clips so you can open them, and `showby map --help` lists the commands. A map is never an ask: nothing is answered and no one is woken. If the person asks for a new look for Showby, `showby theme --help` says how to make a theme and switch to it. If you have nothing left to do, stop instead: an ask you make in this thread wakes this thread when it is answered, with no flag (in a delegated thread, it wakes that thread itself), so pass `--wake` only to run something else. When you are woken, run `showby answers`, which prints this thread's answers whole and only its own, and act on what it says.

T3 Code runs the woken turn in the thread's own runtime mode, so the wake carries no permission flags.

## 2. How it is woken

The agent passes no `--wake`. When `showby ask` runs in a T3 Code thread, Showby reads `T3CODE_THREAD_ID` and `T3CODE_CLI_PATH` there and then, and stores the wake with both filled in: `'<t3>' thread send '<thread>' 'Showby has an answer for you. Run showby answers and carry on.'`. The ask prints `wake: this T3 Code thread (<thread>), runs when the answer arrives`, so a wrong one shows at once. When the answer arrives, the waker runs that command in the folder where the agent asked.

- **The order.** `--wake` comes first, then `SHOWBY_WAKE`, then the thread the ask was made in, then the lane's default, then the project's; `--no-wake` takes none. So a default (below) catches only asks made outside a thread.
- **Only its own answers.** The ask also remembers, on this machine, which thread made it. `showby answers` run in a thread prints, and marks read, only the answers to asks that thread made, and those whose asker this machine does not know; answers to another thread's asks stay unread for it, and it says so. Two threads in one lane no longer read each other's answers, and answers close together wake each thread once with its own, never another's.
- **The thread id.** T3 Code sets `T3CODE_THREAD_ID` in every command an agent runs, and `T3CODE_CLI_PATH` to its `t3` binary. Checked: in a thread started from the page, it was the id `t3 thread show` takes; in a delegated thread, it was that thread's own id (`thread:delegated-task:…`), which `t3 thread show` takes too.
- **A delegated thread.** Its ask wakes that thread itself, not the thread that started it: it made the ask and knows what it is for. Checked in this machine's wake records: a delegated thread that had finished ran a new turn when its wake came and acted on the answer. T3 Code gives a delegated thread no variable naming its starter (only `t3 thread show --json` has `parentThreadId`), and whether the starter hears of the new turn was not checked.
- **The send.** `t3 thread send <thread> "<message>"` adds the message to that thread. Checked: a wake sent this way to a finished thread started its next turn.
- **A redo.** If the agent asks again about the same `--thing`, the new ask replaces the old one and the stored wake moves to the new ask, so it still wakes once, for the newest answer.
- **Keep the waker out of the thread.** With a remote Showby, the first ask with a wake starts a waker in the background, and inside a T3 Code thread that waker is part of the agent's process tree. Checked: when T3 Code stopped the agent between turns, the waker stopped with it, and later answers woke no one. Run the waker on its own instead, such as a systemd user service running `showby waker`; agents then find it holding the lock and start none.

## 3. A thread that is still running

`t3 thread send` never interrupts: a busy thread gets the message as its next turn. So there is no guard, and the wake goes on every ask, not only the last one before stopping.

One case to know: a thread waiting on a question it asked the person takes the message as the answer (`t3 thread send --help`). A wake that should wait instead looks first, exiting 1 so the waker tries again, for about a minute in all:

```
--wake "$T3CODE_CLI_PATH thread show $T3CODE_THREAD_ID --json | grep -q '\"pendingRequestCount\":0' || exit 1; $T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID \"Showby has an answer for you. Run showby answers and carry on.\""
```

## A default wake

A default wake (`showby wake set`) is for asks made outside any thread, such as by a script or in a terminal; an ask made in a thread wakes that thread. Do not set a project's default to one thread to collect every thread's answers, and do not pass answers on with a script that reads `$SHOWBY_ASKS`: each thread is woken for its own asks, and reads them with `showby answers`.

A thread that reviews held asks can be woken for them. Run this from the thread, so the id is filled in now:

```sh
showby hold '<project>/*' --wake "$T3CODE_CLI_PATH thread send $T3CODE_THREAD_ID"' "Showby is holding ask $SHOWBY_ASKS for your second look. Run showby show on each, then showby release or showby return."'
```

The first part is in double quotes, expanded now; the second in single quotes, expanded when the ask is held.

## On another machine

With a remote Showby, give the agent its own token, made by the person with `showby token new <name> --scope ask --scope watch --project <project>`, and set `SHOWBY_URL` and `SHOWBY_TOKEN` in its environment or run `showby login <url> --token <token>`. A hold's wake lists held asks, so the token it uses needs `review` as well.
