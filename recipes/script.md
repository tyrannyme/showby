# A person or a script

For asking from a terminal or a plain script, with no agent tool. It uses only the `showby` command line.

## 1. Ask

```sh
showby ask "Which cover?" a.png b.png --thing cover --options
```

Then either wait for the answer now:

```sh
showby ask "Ship this cut?" cut.mp4 --thing cut --wait   # prints the answer when it comes
showby wait --ask 12 --timeout 600                       # wait for an ask made earlier
```

or come back later:

```sh
showby answers         # prints every answer not yet read, then marks them read
showby answers --peek  # prints them and leaves them unread
```

Read the whole output rather than a `head` or `tail` of it. If some was cut, the last line still names every ask it marked read, `showby answers` names those read in the last day once nothing is unread, and `showby show <id>` prints one again.

The project is the repository's folder inside a git checkout (for a worktree, the repository it belongs to), otherwise the current folder's name; the lane is the branch, otherwise `main`. Name them with `--project` and `--lane`, or `SHOWBY_PROJECT` and `SHOWBY_LANE`. A script that calls the HTTP API and names only a lane asks in the project `default`.

Exit codes: 0 done, 1 error, 2 refused (the message says why), 3 timed out. Add `--json` to any of these to read the result from a program.

## 2. Be woken

`--wake` takes any command. When the answer arrives, the waker runs it in the folder where you asked, with these set:

| Variable         | What it holds                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `SHOWBY_ASK`     | The ask's id; for a batch, every id, space-separated.                                                          |
| `SHOWBY_ASKS`    | One line per ask: id, project/lane, choice and words.                                                          |
| `SHOWBY_PROJECT` | The project it was asked in.                                                                                   |
| `SHOWBY_LANE`    | The lane, within the project, it was asked from.                                                               |
| `SHOWBY_URL`     | The Showby it was asked of.                                                                                    |
| `SHOWBY_CHOICE`  | The chosen label, or empty for words alone or a batch. With `--multi`, each pick's label on a line of its own. |
| `SHOWBY_NOTE`    | The words given, or a return's reason; empty for a batch.                                                      |
| `SHOWBY_LETTER`  | The answer, as JSON; for a batch, an array of them.                                                            |
| `SHOWBY_TOKEN`   | The token you asked with, if it was `SHOWBY_TOKEN`.                                                            |

When the person writes remarks on options, they are in `SHOWBY_LETTER` as `remarks` (each with its option's `label`), and the ask's line in `SHOWBY_ASKS` names the options after the answer.

When the person sends friends' views with an answer, they are in `SHOWBY_LETTER` as `verdict.views`, and the ask's line in `SHOWBY_ASKS` names the friends after the answer. They are input the person chose to pass on; the person's own answer (`SHOWBY_CHOICE`, `SHOWBY_NOTE`) decides.

```sh
showby ask "Approve the mix?" mix.wav --thing mix --wake "./after-review.sh"
showby ask "Merge #12?" --choice Merge --choice Wait --wake '[ "$SHOWBY_CHOICE" = Merge ] && gh pr merge 12'
showby ask "Ship to which?" --choice Web --choice iOS --multi --wake 'echo "$SHOWBY_CHOICE" | grep -qx iOS && ./ship-ios.sh'
```

Answers that wake the same command, in the same folder, for the same session, close together are one batch: the command runs once, when no answer has joined it for 30 seconds, or two minutes after the first. `SHOWBY_PROJECT` and `SHOWBY_LANE` then list each distinct one. A batch of one reads exactly as above.

To wake the same command for every ask from a project, without `--wake` each time, set a default: `showby wake set "./after-review.sh"`, or with `--lane L` for one lane. `SHOWBY_WAKE` in the environment does the same for one shell. `--wake` on an ask still wins, and `--no-wake` asks without one. A default catches only asks made outside a T3 Code thread: an ask made in one wakes that thread.

On Windows the waker runs the command with `cmd /d /s /c`, wrapping it whole in one pair of quotes that `cmd` removes, so write it as you would at a `cmd` prompt, such as `--wake "after-review.cmd"`.

If you ask again about the same `--thing`, the new ask replaces the old one and the wake moves to the new ask. A wake whose ask is withdrawn, or whose answer was already read with `showby answers` or `showby wait`, is moved to `wakes/dropped` (on a remote Showby, that check needs the `watch` scope).

Running the wake does not mark the answer read. Have the command run `showby answers` when it acts on the answer, or the answer is shown again next time. A command that exits with anything but 0 is tried up to 5 times in all over about a minute, then recorded under `wakes/failed` in Showby's data folder.

Wakes are kept on this machine and survive a restart. `showby serve` runs the waker; with a remote Showby, `showby ask --wake` starts one in the background, and `showby waker` runs one by hand.

## 3. From another machine

With a remote Showby, ask the person for a token made with `showby token new <name> --scope ask --scope watch --project <project>`, then set `SHOWBY_URL` and `SHOWBY_TOKEN`, or run `showby login <url> --token <token>`. `ask` covers asking, answers and withdrawing, and `--project` keeps them to that project; `watch` adds `showby status` and lets the waker clear wakes for withdrawn or replaced asks, and can read every project's asks. To keep projects apart, the person gives `--scope ask` only.
