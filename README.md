<p align="center"><img alt="Showby. Agents show. You answer with one key. An ask with three clips, each with its A, B or C answer button." src=".github/banner.png" width="1280"></p>

# Showby

> **If you are an AI agent asked to set this up,** read [SETUP.md](SETUP.md) and follow it. It is also at https://raw.githubusercontent.com/tyrannyme/showby/main/SETUP.md and https://showby.tyranny.me/setup.md.
>
> **To have your agent set it up,** give it this one line: `Set this up https://showby.tyranny.me`

One queue where AI agents show you what they made and ask one question about it.

<p align="center">
  <a href="https://github.com/tyrannyme/showby/actions/workflows/ci.yml"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/tyrannyme/showby/ci.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="CI status" src="https://shieldcn.dev/github/tyrannyme/showby/ci.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="#five-minute-start"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/runs%20on-Linux%20%7C%20macOS%20%7C%20Windows-3B82F6.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="Runs on Linux, macOS and Windows" src="https://shieldcn.dev/badge/runs%20on-Linux%20%7C%20macOS%20%7C%20Windows-3B82F6.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="apps/cloudflare/README.md"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/or-Cloudflare%20Workers-F6821F.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="Or on Cloudflare Workers" src="https://shieldcn.dev/badge/or-Cloudflare%20Workers-F6821F.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="LICENSE"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/license-MIT-71717A.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="MIT license" src="https://shieldcn.dev/badge/license-MIT-71717A.svg?variant=secondary&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
</p>

Agents make pictures, clips, sounds and pages faster than one person can look at them, and only a person can say whether they look or sound right. Today each agent asks in its own chat window, so you hunt for the ones that are waiting, get flooded when several finish at once, and relay answers by hand. Showby puts every ask in one place and sends each answer back to the agent that asked.

- **One queue for every agent.** Claude Code, Codex, a shell script or you at a terminal all ask the same way: `showby ask "<question>" <files…>`. Each asker is a lane within a project, such as `my-game/main`, and one queue serves every project.
- **The whole queue in front of you.** Every open ask is on the page, oldest first, however many there are: a full queue looks full. Each lane may have at most four asks unanswered, and asking again about the same thing replaces the ask instead of stacking up.
- **Answers go back to the agent that asked.** A choice, "none of these", a line of text (typed, or spoken where the browser can turn speech into text), or "not now", with files attached if the person wants: a picture, a clip, any file, picked, pasted or dropped. A few words can go on any option too, picked or not ("too thin"), and the agent reads each against its option. The agent reads it with `showby answers`, which saves the attached files and prints their paths, waits for it, or is woken if it had stopped.
- **More than asking.** An fyi tells you what happened in one line, with nothing to answer, and a map is a canvas of notes, pictures and clips that you and your agents share.
- **A record of everything.** Every ask, every take's bytes and every answer is kept. Nothing is deleted and ids are never reused, and a star keeps any ask or fyi under Favorites to find again.

## Five-minute start

The quickest way: tell your coding agent `Set this up https://showby.tyranny.me`. It follows [SETUP.md](SETUP.md), which does the steps below. By hand:

**1. Install.** On Linux or macOS:

```sh
curl -fsSL https://showby.tyranny.me/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://showby.tyranny.me/install.ps1 | iex
```

Both download the binary for your machine from the latest release, check its SHA-256, and put it in `~/.local/bin` (or `%LOCALAPPDATA%\Programs\showby`). No admin rights are needed, and nothing is asked. The same scripts are in [scripts/](scripts).

**2. Try it.** `showby try` makes a first ask with nothing to hand: three small sample pictures, offered as options A, B and C.

```console
$ showby try
Showby was not running, so it was started in the background on port 4747; its log is ~/.local/share/showby/serve.log
ask 1 is open, in front of the person now
  lane: my-game/main
  choices: "A", "B", "C"

This is a sample ask. Answer it at http://127.0.0.1:4747: press A, B or C, or click one.
The answer comes back here. Wait for it with: showby wait --ask 1
or read it later with: showby answers
```

With nothing running, the first `showby` command starts the server in the background; `showby serve` runs it in the foreground instead. Run `showby try` again and the new sample replaces the old one. A real ask names your own files:

```console
$ showby ask "Which cover reads better at small size?" cover-a.png cover-b.png --thing cover --options
ask 2 is open, in front of the person now
  lane: my-game/main
  choices: "A", "B"
```

**3. Tell your agent.** Paste one paragraph into its instructions. Pick the recipe for your tool:

| Recipe                                    | Paste into  |
| ----------------------------------------- | ----------- |
| [Claude Code](recipes/claude-code.md)     | `CLAUDE.md` |
| [Codex](recipes/codex.md)                 | `AGENTS.md` |
| [T3 Code](recipes/t3-code.md)             | `AGENTS.md` |
| [A person or a script](recipes/script.md) | nothing     |

From then on, when the agent has something you must judge by eye or ear, it runs `showby ask` like the one above. The project comes from the repository it runs in and the lane from the branch, so an agent on `main` of `my-game` asks in `my-game/main`. A project needs no setting up: it exists from its first ask.

**4. Answer it.** Open http://127.0.0.1:4747. The ask is on the page, each option at full size. Press `B`, or click it. To add a line to a choice, press `/`, type it, and press `Alt+B`. Every answer has a key: a letter for a choice, `0` for none of these, `/` to type a line and `Enter` to send it on its own, `Backspace` for not now, then a number for when it comes back. Answered by accident? `↶` at the top, or `Z`, puts that ask back in front with your answer filled in, and an answered ask's page in the Record has the same button. `?` lists every key.

<p align="center"><img alt="The desk screen on ask 17 from game/ui-polish: the rail of places down the left edge, the Bars clip playing with tabs 1 Bars, 2 Fractal and 3 Sweep above it, and the column on the right with the question Which intro reads best on the title screen?, its note, and the answers A Bars, B Fractal and C Sweep, each with a line on what it is and a still of its clip, then 0 None of these, / Write a line and Not now, each beside its key." src="docs/images/desk.webp" width="880"></p>

**5. The agent reads the answer.**

<p align="center"><img alt="A terminal session: showby ask with three intro clips as options Bars, Fractal and Sweep opens ask 2 in front of the person; then showby answers prints that the person chose Fractal with the note Calm, and it holds on the logo; a second showby answers prints no answers yet." src="docs/images/command-line.png" width="693"></p>

<details>
<summary>The same session as text</summary>

```console
$ showby ask "Which intro reads best on the title screen?" \
    intro-bars.webm intro-fractal.webm intro-sweep.webm \
    --options --label Bars --label Fractal --label Sweep --thing title-intro
ask 2 is open, in front of the person now
  lane: game/ui-polish
  choices: "Bars", "Fractal", "Sweep"
$ showby answers
ask 2: chose "Fractal"
  note: Calm, and it holds on the logo
  question: Which intro reads best on the title screen?
  thing: title-intro
  lane: game/ui-polish
  at: 2026-12-20T06:29:08.399Z

Marked read: ask 2. showby show <id> prints one again.
$ showby answers
no unread answers in game/ui-polish
Read in the last day: ask 2 at 2026-12-20T06:31:40.112Z. If you have not seen one, showby show <id> prints it again.
```

</details>

`showby answers` prints each answer once and then marks it read. When nothing is unread, it names the answers read in the last day.

## Asking and answering

### Comparing several files

`--options` makes each file a choice, labelled A, B, C or by `--label`. `--choice` adds a choice that is not a file, such as "neither". `--multi` lets the person pick any number of the choices, for "which of these apply": each choice shows a box, a click picks or unpicks it, and "Send 2 picks" sends them; the answer names every pick, `chose "Islands", "Rivers"`. For one decision, leave it out. Each file opens in a numbered tab, fitted to the viewing area: a picture up to its native size, a clip filling it with crisp pixels. Click a tab or press `1`–`9` to compare files at the same playhead. Press an option’s letter to answer. Use `\` for side-by-side comparison. Click a take, or press `Enter`, to see it full size, with the answers still along the bottom. On an HTML page, such as a playable game, `Shift+Enter` gives it the whole screen and the keys, until `Esc`. When ffmpeg is installed, `ask` sends a small still beside each clip for its thumbnail, so lists never load the clip itself.

<p align="center"><img alt="The Fractal clip of the same ask open full size, filling the window, with the play bar, the files 1 Bars, 2 Fractal and 3 Sweep and the zoom, and the answers A Bars, B Fractal, C Sweep, 0 None of these, Not now and / Write a line along the bottom." src="docs/images/full-size.webp" width="880"></p>

```console
$ showby ask "Which cover?" cover-a.png cover-b.png --options --label Blue --label Orange --choice "Neither, try warmer" --thing cover
ask 2 is open, in front of the person now
  lane: my-game/main
  choices: "Blue", "Orange", "Neither, try warmer"
```

A page can be one `.html` file or a folder with an `index.html`. The pictures, styles, scripts, clips and data it loads from beside it go along as files of their own, so the page starts showing while the rest arrives; Showby names a file that is missing, and tells the agent what is heavy in a page over 5 MB.

`--about` says what the option or choice just before it means, in one short line of at most 120 characters, and the page shows it under that option's label:

```console
$ showby ask "Which empty home on the phone?" band.png lists.png --options \
    --label "Picture band" --about "The picture shrinks to a band; the lists sit below it" \
    --label "Lists first" --about "One slim strip of words; the lists take the rest" --thing empty-home
```

`--note` says what the take is for: what the options share and what the answer decides. Each option's meaning goes in its `--about`, not the note. The note is Markdown: lists, bold, code, links, quotes and tables show as such, line breaks are kept, pictures become links and HTML stays text. A clip's length is read from the file, so a 4-second clip costs 9 s.

### Quick asks

For a gut check the person can give at a glance, add `--quick`. It skips the queue and goes to the quick page, where you go through cards one at a time: drag right or press `→` for the first answer, left or `←` for the second, up or `↓` for not now, and `Z` to take back the last answer. A clip or sound waits: tap the clip or press `Space` to play it. Tap a picture, or press `F`, to see it full size and zoom in. To say a few words with the answer, press Note or `N`, type or speak one line, press Enter, then answer: the note comes back to you as the answer's note, as in `showby answers` and `SHOWBY_NOTE`.

```console
$ showby ask "Is the icon readable at 16 px?" icon-16.png --quick --thing icon-16
quick ask 7 is open, on the person's quick page
  lane: my-game/main
  choices: "Yes", "No"
```

A quick ask has a question of at most 100 characters, no note, no file or one picture, or one clip or sound of at most 15 s, and two `--choice` in your own words, the first meaning yes (Yes and No when you give none). Each lane may have 100 unanswered quick asks, apart from its ordinary ones (`showby settings set quickLimit N`).

Quick is for one standalone yes-or-no gut check. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`): quick asks are judged one at a time, so a run of them cannot say which is better. Showby refuses a quick ask when another quick ask in the same lane from the last 10 minutes names the same `--thing` or asks a question of the same shape (the same words on one side of a colon, or the same words but one).

### Never the same file twice

Showby refuses a silent sound: when a sound in an ask or fyi has nothing louder than -60 dB, such as a render that came out as digital silence, `showby ask` names it and its peak, exits 2 and sends nothing; render it again and play it. It reads a WAV's samples itself and any other sound with ffmpeg when ffmpeg is installed; without ffmpeg such a sound goes unchecked. A clip's sound track is never checked, since a silent clip is often meant.

Showby refuses an ask that shows a file (the same bytes) already in an ask of the project that is still waiting, or that was answered or made in the last hour. To change a waiting ask, replace it with `--after <id>` or the same `--thing`. A returned or withdrawn ask does not count, so asking again after a return works. When the person should truly see the same file again, add `--again`; it also lets through a quick ask refused as part of a run.

### Name the thing

`--thing` names what the ask is about. Ask again about the same thing and the new ask replaces the unanswered one, so a redo never stacks up in front of you. The old ask stays in the record as superseded.

```console
$ showby ask "Does the intro feel too fast now?" intro.webm --thing intro
ask 3 is open, in front of the person now
  lane: my-game/main
  replaces ask 1
```

Without a thing you get a warning, and a full lane is refused with exit code 2:

```console
$ showby ask "Is the logo centred?" cover-a.png
warning: This ask names no thing. Name one with --thing NAME, so that asking again about it replaces this ask instead of adding another.
ask 4 is open, in front of the person now
  lane: my-game/main
...
$ showby ask "Is the shadow too hard?" cover-b.png
Lane my-game/main already has 4 unanswered asks (2, 3, 4, 5), its limit of 4.
Name what the ask is about with --thing NAME: asking again about the same thing replaces the earlier ask instead of adding one. Or withdraw an ask that matters less: showby withdraw ID
```

`showby status` lists the lane's unanswered asks, `showby show <id>` one ask and its history, `showby files <id>` saves its files exactly as they were sent (so a reviewer opens what you saw, not whatever now has that name on disk), and `showby withdraw <id>` takes one back. The pace numbers are settings: `showby settings` prints them, and `showby settings set windowSeconds 900` or `showby settings set laneLimit 6` changes one.

### Not until later

When the person says they cannot judge something yet (no sounds until 18:30, back tomorrow), put the asks back instead of withdrawing them and sending them again. They leave the person's window and come back by themselves at that time, as after the person's own "not now", with their place, answers and wakes kept:

```console
$ showby snooze --lane sound --until 18:30
ask 12 in my-game/sound is put back until 18:30 today, and comes back by itself then: Which drum loop?
ask 14 in my-game/sound is put back until 18:30 today, and comes back by itself then: Is the choir too loud?
To bring them back sooner: showby unsnooze 12 14
$ showby ask "Which rain?" rain-a.ogg rain-b.ogg --options --thing rain --snooze-until 18:30
```

`showby snooze <id>…` puts back only those asks, `--for 2h` gives a while in place of a time, and `--mine` takes the checkout's own lane; a whole lane is put back only when named. `--snooze-until` on `ask` makes a new ask already put back, so a lane can keep working while the person is away. The person sees them under Put back, marked as put back by an agent, with the lane, and can bring any back. `showby unsnooze` brings back what an agent put back; an ask the person put back themselves stays theirs, and an agent's snooze never shortens theirs.

### Getting the answer

`showby answers` prints every answer not yet read and marks them read; `--peek` leaves them unread. If the person takes back an answer the agent had read, the agent is told so at once ("ANSWER TAKEN BACK") and the ask is open again; one nobody had read is simply gone. `showby wait` blocks until one comes:

```console
$ showby wait --ask 3 --timeout 600
ask 3: answered in words: "Better. Hold the title one beat longer."
  question: Does the intro feel too fast now?
  thing: intro
  lane: my-game/main
  at: 2026-11-29T00:21:53.553Z

Marked read: ask 3. showby show <id> prints one again.
$ showby wait --timeout 2
No answer for lane my-game/main within 2 seconds. Run the same command to keep waiting.
```

`showby ask … --wait` asks and then waits in one go. Add `--json` to any command to read the result from a program. Exit codes: 0 done, 1 error, 2 refused, 3 timed out.

### A decision in words

A question with nothing to look at needs no file, as long as it offers its answers:

```console
$ showby ask "Ship the lobby to production today?" --choice Yes --choice No --thing ship-lobby
ask 14 is open, in front of the person now
  lane: my-game/lobby
  choices: "Yes", "No"
```

### Telling, not asking

When an agent has something to report but nothing to ask, such as merged, deployed, blocked or done, it sends an fyi: one line of at most 280 characters, with a screenshot if it helps.

```console
$ showby fyi "Merged the new walking model; tests pass." --thing walking-model
fyi 15 is posted; the person has not seen it yet
  lane: my-game/walking
```

Fyis never enter the queue, never notify, need no answer and do not count against the lane's limit. They wait in the FYI list, in the rail down the left edge (on a phone, in the menu), a block per project for each day with its newest picture and a few words on each, an icon marking those with a picture or a clip, with how many are new; opening the list marks them seen. On an fyi's own page, "‹ 2 of 9 ›" goes to the others of its group without going back. A new fyi with the same `--thing` replaces the lane's unseen one, so a lane reporting progress on one piece of work shows only its latest line. So you can follow what every agent did at a glance, instead of reading their long messages.

### Waking an agent that stopped

An agent with nothing left to do can stop, and add `--wake` to its last ask. When the answer arrives, the waker runs that command on the agent's machine, in the folder where it asked. The command is never sent to the server.

```console
$ showby ask "Ship this cut?" cut.webm --thing cut --wake './after-review.sh'
ask 8 is open, in front of the person now
  lane: my-game/main
  wake: runs when the answer arrives (~/.local/share/showby/wakes/<server>-8.json)
```

The command gets `SHOWBY_ASK`, `SHOWBY_ASKS` (one line per ask, with its choice and words, a line break in them written as `\n`), `SHOWBY_PROJECT`, `SHOWBY_LANE`, `SHOWBY_URL`, `SHOWBY_CHOICE` (the chosen label, or empty for words alone; with `--multi`, each pick's label on a line of its own), `SHOWBY_NOTE` (the words given, or a return's reason) and `SHOWBY_LETTER` (the answer as JSON, with any friends' views the person sent in `verdict.views` and any remarks on options in `remarks`), so a one-tap action is one line: `--wake '[ "$SHOWBY_CHOICE" = Merge ] && gh pr merge 12'`. Answers that wake the same command close together run it once: the waker waits until none has come for 30 seconds, or two minutes at most, and then `SHOWBY_ASK` lists every ask, separated by spaces, and `SHOWBY_ASKS` has a line for each. Wakes are files on disk, so they survive a restart. If the ask is replaced by a new ask about the same thing, its wake moves to the new one; if it is withdrawn, or its answer was already read, the wake is dropped. `showby serve` runs the waker; with a remote Showby, `showby ask` with a wake starts one in the background. Each [recipe](recipes/) gives the exact wake command that resumes that tool's session, and says how it avoids waking a session that is still open.

An ask made in a T3 Code thread needs no `--wake`: it wakes that thread, and `showby answers` run there reads only the answers to that thread's own asks, so threads that share a project or a lane never take each other's answers. Answers close together are batched only within one session. A thread is rung once while it has anything unread, and at most once more every 15 minutes when something new arrives, not once per answer, so a busy thread does not pile up a turn per answer; while the thread waits on a question it asked you, it is not rung, since the ring would answer it, and is rung once you have answered; `showby hold` run there rings it for held asks under the same rule, and `showby answers` there lists them too. A `--wake` that is one whole `t3 thread send <id> <message>` to another thread, such as a child's to its parent, makes that thread the one rung and the one that reads the answer, in whatever lane it was asked; any other `--wake` runs for every batch, and the asker reads the answer.

So that no ask made outside a thread (by a script, in a terminal) goes out without its wake, give a project, or one of its lanes, a default. Such an ask carries it unless it says `--wake` itself or `--no-wake`:

```console
$ showby wake set './after-review.sh' --project my-game
asks from project my-game now wake: ./after-review.sh
  --wake on an ask still wins, and --no-wake asks without one.
  A default applies only to asks made outside a T3 Code thread (a script, a terminal); an ask made in one wakes that thread.
```

`--lane L` sets one lane's default, which comes before the project's; the T3 Code thread an ask is made in comes before both, and `SHOWBY_WAKE` in the environment before that. `showby wake` lists them and `showby wake clear` removes one. They stay on this machine, like every wake.

### A second look

Asks from held lanes wait for a reviewer, an orchestrator agent or a lead before you see them. Hold lanes by pattern, in Settings on the page or from the command line, and `showby unhold` stops it:

```console
$ showby hold 'intern/*'
holding lanes matching "intern/*": their new asks wait for a second look in "showby held"
```

The reviewer releases each held ask, rewording the question if needed, or returns it with a reason, which reaches the lane like an answer:

```console
$ showby held
held lanes: intern/*
    9  held  intern/sprites  Walk cycle OK?
   10  held  intern/sprites  Idle pose OK?
$ showby release 9 --question "Does the walk cycle loop cleanly?"
released: ask 9 is open, in front of the person now
$ showby return 10 --reason "The pose is cropped at the feet. Re-export at full height."
returned ask 10 to lane intern/sprites
```

The page has the same view, with `R` to release, `E` to reword and `X` to return.

A held ask waits until someone looks, so the holder can be woken the way an agent is woken by its answer. `--wake` on a hold runs a command on this machine once for each ask the pattern holds, including any held already, with the same variables as an answer's wake, `SHOWBY_HELD` set to the pattern, and no letter:

```console
$ showby hold 'intern/*' --wake './review-held.sh'
lanes matching "intern/*" are already held for a second look
  wake: runs for each ask held here, including any held now (~/.local/share/showby/wakes/holds/<key>.json)
```

<p align="center"><img alt="The Second look on the page, 1 of 2 held: the Warm clip, with Cold in the next tab, and beside it the held ask Pick the lighting for level 3 from game/levels, its choices, and R Release to the queue, E Reword then release, X Return with a reason." src="docs/images/second-look.webp" width="880"></p>

### Asking a friend

Not sure? Press **Ask a friend** (`@`) on the ask in front, or on any ask in the Record, answered ones too, type their name, and send them the link. They see the question and its files, nothing else in your queue, and give their view: a pick and a line. The ask stays where it is in your queue, and the view shows under its choices when it comes. You still answer. A box beside the views, ticked unless you untick it (`&`), sends them to the agent with your answer, marked as your friends' views and never as your answer; unticked, the agent hears only you. A link lasts a week, also after you answer the ask, and your friend can still give their view then. It ends sooner only when you end it, in the same dialog. An fyi has the same control on its page, **Show a friend**: the friend sees its line and files, with nothing to answer. Sharing needs a Showby your friend can reach: on Cloudflare, or `showby serve --remote`.

### The hall of fame

When an ask was a pleasure to answer, press `H` on it in the Record and say why: it goes in the hall of fame, a page of its own under Record. Agents read the hall before they ask, so a good ask gets copied:

```sh
$ showby fame
The hall of fame: asks the person marked as models. Read one before you make an ask like it.

#1  Which world?  pastel-party · 7 pictures, 7 choices
    why: Seven real directions, each drawn in the game's look. I could choose in a minute.

Read one whole with: showby fame <id>
```

`showby fame <id>` prints one whole, with how its maker made it, and `showby files <id>` saves its pictures. The agent that made the ask is told to write how in `showby answers` and `showby status` for 14 days or until it does, and is never woken for it: `showby fame how <id> "<how you made it>"`. How is shown as the words of the maker's lane, not checked by you: any agent that names that lane may write it.

### Maps

A map is a canvas a project keeps: notes of Markdown words, pictures and clips, links between notes, and frames that group notes under a title. You and your agents edit the same one, you on the page under Maps and agents with `showby map`. What an agent changed since you last looked is marked (new, moved, edited, removed) until you have seen it. A map is never an ask: it is not in the queue, needs no answer, wakes no one and sends no notification. The first edit that names a map makes it.

```console
$ showby map add boss-fight "Phase 1: the boss circles the arena and throws rocks."
added note #1 in no frame, at 0,0, 196×78
on my-game/boss-fight, as my-game/boss: http://127.0.0.1:4747/maps/my-game/boss-fight
$ showby map add boss-fight "Phase 2: at half health the floor cracks." --below 1 --link 1
added note #2 in no frame, below #1, at 0,102, 196×59, linked → #1
on my-game/boss-fight, as my-game/boss: http://127.0.0.1:4747/maps/my-game/boss-fight
```

`showby map show <map>` prints every frame and note with its id, and the map's address on the page; an agent reads it before changing anything, since an edit to something changed after its last read is refused. `--file <picture or clip>` adds a picture or clip, and `edit`, `move`, `link`, `frame`, `remove` and `restore` change what is there by id. Nothing is deleted: removing marks a note removed, and deleting a map keeps it whole until `showby map undelete`. `showby map --help` lists every command.

### Several projects

One Showby serves every project you work on. The project comes from the repository, or from `--project` and `SHOWBY_PROJECT`; inside a git worktree it is the repository the worktree belongs to, not the worktree's own folder. Every ask shows its project, and the limits, themes and plugins are shared by all of them.

```console
$ showby projects
my-game: 3 open asks, 3 in the queue, icon set by an agent
my-tool: 1 open ask, 1 in the queue, no icon
an agent can add a missing icon with: showby project icon <file> --project my-tool
$ showby pause my-tool
paused my-tool: its 1 open ask wait out of the queue, and new ones are still taken. Undo with: showby resume my-tool
$ showby focus my-game
focused on my-game: only its asks are in the queue until you run: showby focus --off
```

A paused project's agents can still ask, and answers already given still reach them; its asks simply wait. A focus lets only one project's asks in. Neither changes an ask's place in line, so when you resume or lift the focus, each ask rejoins where its age puts it. Pausing the focused project lifts the focus, and focusing a paused project resumes it, so the two never leave the queue empty between them. Notifications follow both, and name the project when every ask waiting belongs to one, such as "my-game: 3 asks are waiting".

A project can have an icon, shown wherever the page names it and on its notifications. Agents add one with `showby project icon <file>`, preferring the project's own icon, logo or favicon, and `showby ask` reminds them once a day when a project has none. An icon you choose on the page is yours: agents cannot replace it. Removing one (`showby project icon --clear`) tells agents you want none, and they stop being reminded. Icons are PNG, JPEG, WebP or SVG files of at most 256 KB.

On the page, the menu (`-`) shows the same: what is put back, paused and held, the asks in front, and each project with its counts; a tap on one opens Pause, Focus and its icon.

<p align="center"><img alt="The menu open from the right over the desk: 0 put back, 1 paused, 2 held; all nine asks in front, each with its number, project icon and question; and the projects game, 4 in front and 2 held, and site, 5 in front, with their icons, and tools, paused, with 1 waiting and no icon yet, each with Pause or Resume and Focus." src="docs/images/menu.webp" width="880"></p>

## Running it somewhere else

### On another machine, over a private network

Run Showby on one machine and ask and answer from others, over Tailscale or any private network. `--remote` makes every request carry a token. The person token is yours: a random secret of at least 24 characters, given in the environment each time the server starts. With a token that is too short, Showby refuses everything.

`--remote` does not change where Showby listens. That is `--host`, and it stays 127.0.0.1 unless you give it, so `showby serve --remote` alone is still reachable only from this machine, and says so. Pick one of two ways to open it to your other machines. Listen on the machine's Tailscale address (`tailscale ip -4` prints it):

```console
$ export SHOWBY_PERSON_TOKEN="$(openssl rand -base64 32)"
$ showby serve --remote --host 100.101.102.103
Showby is running at http://100.101.102.103:4747
```

Or keep it on loopback and let `tailscale serve` forward to it, which also gives it HTTPS at the machine's tailnet name:

```sh
export SHOWBY_ORIGIN=https://<machine>.<tailnet>.ts.net   # the address you will open
showby serve --remote
tailscale serve --bg 4747     # then use https://<machine>.<tailnet>.ts.net
```

A LAN address works with `--host` too, but anyone on that network can then reach it. Without `--remote`, Showby refuses to listen anywhere but loopback. Notifications need the HTTPS address, so use `tailscale serve` if you want them; `SHOWBY_PUSH_CONTACT`, if set, is the `mailto:` or `https:` contact push services see. Behind `tailscale serve` or any proxy, set `SHOWBY_ORIGIN` to the address you open: sign-in links name it, and passkeys work only there. Without it, Showby uses the `Host` header and never trusts `X-Forwarded-Host`.

On a machine where you run commands as yourself, save the login:

```console
$ showby login http://100.101.102.103:4747 --token "$SHOWBY_PERSON_TOKEN"
saved the login for http://100.101.102.103:4747 in ~/.local/share/showby/login.json
checked: Showby answers there, served by the showby command; this token has the scopes ask, review, answer, watch, admin
```

Sign in on your other devices without typing a secret. `showby signin` prints a link, its QR code and a short code; open the link, scan the code with a phone's camera, or type the short code on Showby's sign-in page. Each works once, for 10 minutes. A device that is already signed in can do the same from Settings → Devices. Pasting the person token on the sign-in page still works, for the very first sign-in. The new device gets your scopes without `ask` and without `admin`: it can answer, review and look at everything, turn notifications on and add a passkey for itself, but not make tokens, install plugins or sign other devices out. Add `--admin` (or name scopes with `--scope`) if it should. If someone types eight wrong codes, every outstanding code stops working, but links and QR codes keep working. Signing out on a device, or leaving it unused for 90 days, ends only that device: the phone you paired from your laptop keeps working when the laptop signs out. Signing a device out from another one, removing a passkey or revoking a token throws it out: it ends, and so does every device and passkey that came from it, even if it had already signed out itself, so a device that signed out still shows in Settings → Devices while anything it made works. Limits never sign a device out to make room: past 20 devices from one device or token, or 200 in all, a new one is refused with a message saying which to sign out, and signing in with the person token always still works. A token made from a device ends when that device is thrown out, and plugins it installed are switched off.

<p align="center"><img alt="Settings, Devices: this device, Chrome on Mac, with Sign out, and Sign in another device with a QR code, the short code to type, the link to send, a switch to let it change settings too, and Works once, with the minutes left." src="docs/images/devices.png" width="770"></p>

Give each agent its own token, never the person token. `--project` limits which projects it may ask in, and `--lane` which lanes within them:

```console
$ showby token new my-game-agent --scope ask --scope watch --project my-game
sby_lvqY…
Token 1 "my-game-agent" made. The secret above is shown once; store it now.
```

`ask` lets the agent ask, read and wait for its answers, and withdraw; it cannot answer. `watch` adds `showby status` and lets the waker clear wakes for asks that were withdrawn or replaced, but it can read every project's asks, so to keep projects apart, give `ask` only. On the agent's machine, set `SHOWBY_URL` and `SHOWBY_TOKEN`, or run `showby login <url> --token <agent token>`. `showby token list` and `showby token revoke <id>` manage tokens.

### In your own Cloudflare account

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tyrannyme/showby)

The button copies this repository to your GitHub account and deploys it to your Cloudflare account. It creates a Worker called `showby`, one Durable Object that holds the whole record in SQLite, and an R2 bucket called `showby` for the bytes of takes and plugins. The free plan is enough for one person's queue.

It asks for one secret, `SHOWBY_PERSON_TOKEN`. Generate it with `openssl rand -base64 32`. Until it is set to a real secret, the copy refuses everything, the page included. Then point the command line at it:

```sh
showby login https://showby.<your-subdomain>.workers.dev --token <person token>
showby token new my-agent --scope ask --scope watch --project my-game   # give this one to an agent
showby signin                                                            # then scan the code with your phone
```

Your machines then need only the `showby` command line. Wakes still run on the agent's machine. [apps/cloudflare/README.md](apps/cloudflare/README.md) covers deploying by hand, costs and upload limits.

## On a phone

The page installs as an app, so a phone can show it full screen, put a badge on its icon with the number of asks waiting, and tell you when asks arrive. In a browser tab, the title says how many wait, such as "(3) Showby", and the tab's icon gets a red dot, even while the tab is in the background.

- **Android, Chrome:** open Showby's address, then tap Install app in the menu, or Install Showby in Settings.
- **iPhone and iPad, Safari:** open the address, tap Share, then Add to Home Screen, and open Showby from the new icon. iOS sends notifications only to the installed app.
- **A computer, Chrome:** click the install icon in the address bar, or Install Showby in Settings.

Sign the phone in first. Sign in on your computer once, with the person token, then run `showby signin` there, or open Settings → Devices, and scan the picture with the phone's camera (or type the short code it shows). Where the phone supports it, add a passkey from Settings → Devices, and from then on sign in with your fingerprint, face or the phone's PIN. Each signed-in device is listed under Settings → Devices and `showby devices`, and can be signed out from another.

<p align="center">
  <img alt="The sign-in screen on a phone: Sign in with a passkey, or enter a code made on a device that is signed in, or use a token instead." src="docs/images/phone-signin.png" width="300">
  &nbsp;&nbsp;
  <img alt="An ask on a phone: its id, lane, star, place in the queue and menu on one line; the Bars clip full width with its play bar; a line naming A Bars with compare, full size and download; the question; the three choices as rows between thin lines, each with a line on what it is, a still of its clip and a button for a remark; then None of these, Write a line and Not now." src="docs/images/phone-answer.webp" width="300">
</p>

Then open Settings and tap Turn on notifications on each device. You get one notification when asks arrive in front of you, not one for each ask, and at most one every five minutes (the gap); what arrives during the gap is sent when it ends, unless you have answered it by then. Nothing is sent while you are actually using Showby on some device: its page in front, its window focused, and touched, clicked or typed in within the last two minutes. A tab merely left open, on another monitor or behind other windows, does not count, so your phone still hears. If an ask lands just as you walk away, it is sent once you have gone. `showby notify` shows which devices are in use right now. A reviewer's device hears about held asks the same way; if an agent does your reviewing, `showby notify held off` (or Notify about held asks in Settings) keeps those quiet, and you hear only about asks that reach you. When a friend gives their view on an ask you shared, you get a notification of its own saying who and what they picked; tapping it opens that ask.

Notifications need HTTPS. Your Cloudflare copy has it already; a remote-mode server needs `tailscale serve` in front of it ([above](#on-another-machine-over-a-private-network)). A plain `http://` LAN address cannot send them.

From the command line:

```console
$ showby notify
notifications are on, at most one of each kind every 5 min
   1  Chrome on Android  (told about answer, review)
nobody is using Showby right now, so arrivals notify
$ showby notify gap 15
at most one notification of each kind every 15 min
$ showby notify test
a test went to 1 device
```

`showby notify off` stops them everywhere, and `showby notify on` starts them again.

## Making it yours

**Themes.** Showby ships `room` (dark, the default) and `paper` (light). A theme sets the colours, the two font families, the corner radius and the spacing unit; it never changes the layout. The easiest way to get one is to ask your agent, in a sentence such as:

> Make an Apple inspired theme for my Showby, in light and dark, and switch to it.

<p align="center"><img alt="The desk in the light theme, paper: the rail of places on the left, the forest backdrop picture, and on the right the question Is this forest backdrop ready to ship? with the answers A Ship it, B Needs another pass, None of these, Write a line and Not now." src="docs/images/paper.webp" width="880"></p>

The agent follows `showby theme --help` and [docs/themes.md](docs/themes.md). By hand, it is three steps; anything you leave out of the file comes from the built-in theme:

```console
$ showby theme new slate --scheme dark
Wrote slate.json: theme slate for the dark scheme, every token at room's value.
$ showby theme add slate.json
Added theme slate (dark).
$ showby theme use slate
Using slate for the dark scheme. The page changes at once wherever it is open, and shows it whenever the system is in dark mode.
```

`showby theme tokens` lists every token, `showby theme check <file>` warns about text that would be hard to read, and `showby theme use room` or `paper` goes back. You can also add a theme in Settings, as JSON or as CSS custom properties.

**A backdrop for the empty queue.** When nothing waits, the area where a take would be can show a picture of your choosing, edge to edge, with your own words over it and your last answers beside it. It never appears behind a take: the moment an ask arrives, the room is neutral again.

```sh
$ showby backdrop set dusk.png                 # one picture for the dark and the light scheme
$ showby backdrop set noon.jpg --scheme light  # a different one for the light scheme
$ showby backdrop clear
```

A PNG, JPEG, WebP, AVIF or GIF of up to 8 MB. Small pixel art is drawn with crisp pixels, and the picture is darkened under the words just enough for them to read. Settings, Empty queue, previews it and sets the rest.

**Plugins.** A plugin is a folder with a manifest and a plain ES module that the page loads. No plugin code runs on the server, so plugins work the same everywhere. The first-party ones are in [plugins/](plugins):

| Plugin         | What it does                                                                 |
| -------------- | ---------------------------------------------------------------------------- |
| `markdown`     | Shows `.md` files as formatted text.                                         |
| `rating`       | Answer any ask with a score from 1 to 5, by key or by click.                 |
| `loop`         | Play one stretch of a clip or sound over and over.                           |
| `lane-history` | Under the ask, the same lane's recent asks in its project and their answers. |

A plugin is installed turned off. Turn it on once you have read it, because its module runs in the page with your access. From a clone of this repository:

```console
$ showby plugin add plugins/rating
installed plugin rating 1.0.0 (1 file); it is off until you turn it on, once you have read it: showby plugin enable rating
$ showby plugin enable rating
plugin rating is on
```

`showby plugin add <dir> --enable` installs and turns it on in one go.

If a plugin fails, the ask falls back to the plain view and the queue carries on. Anything that would run on a server, such as a notification to your phone, is an outside program that follows the feed with a token instead; [plugins/examples/notify](plugins/examples/notify) is one. Writing plugins: [docs/plugins.md](docs/plugins.md).

## How it works

- Every operation is defined once in `packages/protocol` and served at `POST /api/<operation>`; the command line, the page and plugins all use it.
- `packages/core` holds the rules, each operation one SQLite transaction, so twenty simultaneous asks stay within every limit.
- The same server runs on your machine (Bun, SQLite and files on disk, inside the `showby` binary) and on Cloudflare (a Durable Object and R2).
- Answers become letters for the lane within its project, delivered until the agent marks them read, so none is lost.
- The waker runs on the agent's machine, follows its lane's letters and runs stored wake commands.

More in [docs/architecture.md](docs/architecture.md).

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for what fits, the setup and the checks. A recipe for another agent tool, checked against a real session, is especially welcome; [recipes/README.md](recipes/README.md) lists the ones wanted. Report suspected vulnerabilities as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## Licence

[MIT](LICENSE).
