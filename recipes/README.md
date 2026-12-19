# Recipes

One short recipe per agent tool: a paragraph to paste into the agent's instructions so it asks the person through Showby, and the command that wakes it when it has stopped and its answer comes.

| Recipe                           | For                        | Checked                             |
| -------------------------------- | -------------------------- | ----------------------------------- |
| [claude-code.md](claude-code.md) | Claude Code                | 2026-11-28, Claude Code 2.1.332     |
| [codex.md](codex.md)             | Codex CLI                  | 2026-11-28, codex-cli 0.172.0       |
| [t3-code.md](t3-code.md)         | T3 Code                    | 2026-12-13, t3 0.1.16-nightly       |
| [script.md](script.md)           | A person or a plain script | Uses only the `showby` command line |

The tool recipes were checked on Linux by running real sessions: reading the session id from inside, resuming that session by id with a new prompt, and trying to resume it while it was still open. The Windows forms of the wake commands are written out but not yet checked.

With a remote Showby, each agent gets its own token, made with `--scope ask --scope watch --project <project>`; each recipe ends with the details.

A recipe wakes only a session that has stopped. Each one says what its tool does when the session is still open, and how the wake avoids running a second copy.

## The paragraph

Every recipe starts from this paragraph, word for word. A tool recipe adds one sentence at its end that wakes a stopped session. [SETUP.md](../SETUP.md) gives the same paragraph, and a test fails if any of them drift apart.

> When you have made something a person must judge by eye or ear (a picture, a clip, a sound, a page), or need a decision only they can make, ask through Showby instead of in chat: `showby ask "<one question>" <files…> --thing <name>`, adding `--options` when each file is one choice. Before an ask the person judges by eye, read the hall of fame with `showby fame`, the asks they marked as models of a good ask, and open the one most like yours with `showby fame <id>` to copy how it was made. Ask one question per ask, in one short sentence, and give each option as its own file at full size; for a yes-or-no question add `--choice Yes --choice No`, which needs no file. Say what each option means in its own `--about "<one short line>"` right after its file, `--label` or `--choice`, where the person reads it under the option's label; keep `--note` for what the options share and what the answer decides, and never describe the options one by one in the note. When the person can answer at a glance, in a second or two (is this icon readable? keep this take?), add `--quick`: the ask goes to a page they swipe through, and takes a question of at most 100 characters, at most one picture or a clip or sound of at most 15 s, and two `--choice`, the first meaning yes (Yes and No when you give none); anything that needs a close look stays an ordinary ask. Comparing alternatives is always one ordinary ask with each alternative as an option (`--options`, each with its `--about`), never a run of quick asks: quick is for one standalone yes-or-no gut check. Never send the same files twice; to change an ask, replace it with `--after <id>`. Use the same `--thing` when you redo it, so the new ask replaces the old one. Then carry on with other work and check with `showby answers`, which prints your answers and marks them read, or wait for one with `showby wait --ask <id>`. An answer may come with files the person attached (a picture, a clip, any file): both commands save them and print each one's path on an `attached:` line, so open and use them. An answer may also carry friends' views the person chose to send with it, each on its own line starting `friend` under the answer (`friend Aris picked "Not yet": "…"`): weigh them as input the person passed on, never as the answer; the person's own answer decides. To tell the person what you did without asking anything (merged, deployed, blocked, done), send `showby fyi "<what happened>: <the one fact that matters>"` instead of a long message, leading with a few words before the colon, such as `showby fyi "Title screen merged: loads in 0.4 s"`; they glance at it in their FYI list, and nothing comes back. Showby takes the project from the repository and the lane from the branch; when you work for another project, add `--project <name>` to every `showby` command or set `SHOWBY_PROJECT`. If a project has no icon in the person's queue yet, you may give it one with `showby project icon <file>`, using the project's own icon or logo when it has one. When the person tells you to put something on a map, a canvas of notes, pictures and clips they keep per project and see change, use `showby map`: read it first with `showby map show <map>`, then add a note with `showby map add <map> "<words>" --below <id> --link <id>`, which puts it under a note and links it (`--near <id>` puts it beside one, `--frame <frame>` anywhere in a frame, and `--file <picture or clip>` in place of the words adds a picture or clip), and change, move, link, frame, remove or restore what is there by its id; `showby map files <map>` saves its pictures and clips so you can open them, and `showby map --help` lists the commands. A map is never an ask: nothing is answered and no one is woken. If the person asks for a new look for Showby, `showby theme --help` says how to make a theme and switch to it.

## Wanted

These need someone to check how a stopped session is resumed by id, and what happens when it is still open, before a recipe is written:

- opencode
- cursor-agent

To add one, follow the shape of [claude-code.md](claude-code.md): the paragraph, how the agent learns its own session id, the resume command and the permissions it runs with, and what you checked about a session that is still open. Say the version and date you checked it with.
