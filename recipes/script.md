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

Exit codes: 0 done, 1 error, 2 refused (the message says why), 3 timed out. Add `--json` to any of these to read the result from a program.

## 2. Be woken

`--wake` takes any command. When the answer arrives, the waker runs it in the folder where you asked, with these set:

| Variable        | What it holds               |
| --------------- | --------------------------- |
| `SHOWBY_ASK`    | The ask's id.               |
| `SHOWBY_LANE`   | The lane it was asked from. |
| `SHOWBY_URL`    | The Showby it was asked of. |
| `SHOWBY_LETTER` | The answer, as JSON.        |

```sh
showby ask "Approve the mix?" mix.wav --thing mix --wake "./after-review.sh"
```

Running the wake does not mark the answer read. Have the command run `showby answers` when it acts on the answer, or the answer is shown again next time. A command that exits with anything but 0 is tried up to 5 times in all over about a minute, then recorded under `wakes/failed` in Showby's data folder.

Wakes are kept on this machine and survive a restart. `showby serve` runs the waker; with a remote Showby, `showby ask --wake` starts one in the background, and `showby waker` runs one by hand.
