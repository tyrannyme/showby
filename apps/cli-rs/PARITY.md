# Showby CLI parity

The Rust client implements all 35 client commands in Showby 0.4.79, with every flag. It builds separately and uses a running Showby server. The TypeScript CLI also includes `serve` and can start that host automatically; neither is in the Rust client. The Rust binary includes the reference help for all 36 commands.

## Commands and output

All human output ends with a newline. JSON is two-space indented, in insertion order, with a final newline. Diagnostics go to stderr even with `--json`. No generic JSON error envelope. Repeated options are marked with `…`.

- [x] No arguments prints program help on stdout with exit 1. `help [COMMAND]`, `--help`, `-h`, `COMMAND --help`, `COMMAND -h` print help with exit 0. `--version`, `-v` print the version. Unknown commands and option errors print usage hints. Supports interleaved operands, `--key=value` and `--`.
- [x] `ask QUESTION [FILE…] [--project P] [--lane L] [--thing T] [--after ID] [--choice LABEL[: DESCRIPTION]]… [--options] [--label LABEL]… [--about TEXT]… [--note TEXT] [--quick] [--again] [--wake COMMAND | --no-wake] [--wait] [--json]` prints state, lane, choices with descriptions, replacements and wake path (and where a default wake came from), or AskResult plus uploaded names, optional wake.file and wake.from and optional letters. With no `--wake` it takes `SHOWBY_WAKE`, then the lane's default wake, then the project's. Advice (including a note that lists options), upload progress, warnings, daily icon hint and background start go to stderr.
- [x] Every file sent (ask, fyi, try, `map add|edit --file`, `map apply` file paths) is read for its real type and length: MP4/MOV, WebM/Matroska, MP3, AAC, WAV, FLAC, Ogg (Opus, Vorbis, Theora), GIF, PNG, JPEG, WebP and the rest by name. A quick clip or sound over 15 s, a video browsers cannot play (MPEG-4 Part 2, HEVC, Theora), a PNG with no visible pixel and a silent sound (peak under -60 dB, from a PCM WAV's samples or ffmpeg's volumedetect within 10 s, skipped without ffmpeg) are refused before upload. A clip whose index (moov) is at the end is copied with it moved to the front, or sent as is with a warning when it cannot be moved. A clip heavier than a phone needs gets a bitrate warning. A still from ffmpeg goes up beside each clip as its poster, at 0.5 s and then 0 s, skipped when ffmpeg is missing, fails, takes over 15 s or makes more than 256 KiB. `map` sends a picture's or clip's width and height.
- [x] `wake [--project P] [--lane L] [--json]`, `wake set COMMAND [--project P] [--lane L]`, `wake clear [--project P] [--lane L]` list, set and clear default wakes in default-wakes.json, with the CLI's messages for each mistake.
- [x] `fyi LINE [FILE…] [--project P] [--lane L] [--thing T] [--after ID] [--label LABEL]… [--json]` prints fyi state and lane or the submission JSON. Refuses over 280 UTF-16 code units. Withdraws an accidental ask on old servers.
- [x] `try [--project P] [--lane L] [--wait] [--json]` adds three SVGs and instructions or submission JSON plus page URL and optional letters.
- [x] `answers [--project P] [--lane L] [--peek] [--json]` prints unread letters separated by blank lines, naming their asks on the first line (for several) and the last, or an empty notice that names what was read in the last day. JSON wraps letters with a summary per letter. Prints before ack, skips ack with peek.
- [x] `wait [--ask ID] [--project P] [--lane L] [--timeout SECONDS] [--json]` prints and acks letters, follows replacements, warns on stderr, times out with empty JSON letters if requested. An ask-only token uses the supplied or inferred lane.
- [x] `waker --once` prints ran and failed counts. Diagnostics and outcomes go to stderr. Commands inherit stdout and stderr. No ack. It makes a wake for each held ask a hold's wake matches, and runs every ready wake now.
- [x] `waker` follows waiting wakes and hold's wakes. Ready wakes for the same command, directory, token and kind wait together and run once as a batch, oldest ask first, 30 s after the last answer joined or 120 s after the first; a retry runs at once. A doorbell (one whole `t3 thread send`) first runs that `t3` as `thread show <thread> --json --messages 0`: while it reports an open question, the batch waits with `waitingFor` and is asked about again in 30 s (at once with `--once`); when it cannot say, it rings. Logs directory, live feed, held asks, failures, retries (naming the lane, or each ask and lane of a batch) and outcomes on stderr. Without a live feed it long-polls each wake's own ask.
- [x] `status [--project P] [--lane L] [--json]` reads only the waiting asks (open, then held, plus unseen fyis), each by state, and prints them oldest first, or project, lane, asks and unseenFyis. An ask put back is put back until a time, whatever an older server says of friends. Scope refusal includes unread count.
- [x] `show ID [--json]` prints AskDetail as JSON or state, lane, question or line, thing, note, choices with descriptions, files with their length, links, return, verdict (with a line written beside a choice), remarks on choices, friends' views, attached files, takes, history (sharing in plain words that name no friend) and files hint as applicable.
- [x] `files ID [--out DIR] [--force] [--json]` prints count and labelled paths or ask, dir and files with index, path, blob and kind, and saves the files attached to the answer under `answer/`. Saves original bytes. `map files` saves through the same code.
- [x] `answers` and `wait` print each remark on a choice and friends' views under an answer, never as it, and save the files attached to an answer under files/ASK/answer, saying which could not be saved.
- [x] `map list|show|files|add|edit|move|link|unlink|frame|remove|restore|apply|rename|delete|undelete` with `<map>` or `<project>/<map>`, ids as `7` or `#7`, `--frame`, `--near`, `--below`, `--link`…, `--at X,Y`, `--out`, `--file`, `--width W`, `--color C`, `--project`, `--lane` and `--json` prints maps, the map by frame in reading order (each frame's colour, captions, arrows out and in) with removed items, overlaps and its address on the page, or one line per edit, the overlap warnings on stderr and the address. `--json` adds `url` to show, edits and rename. `add --file F "<caption>"` and `edit <id> "<caption>"` caption a picture or clip, `--width` sizes it, `--color` colours a frame (`frame` and `edit`), and linking two notes the other way turns their arrow around. `apply` reads a file or `-`, uploads `file` paths and checks each edit as the protocol's MapEdit does (caption, w and color included), with the same messages. map-reads.json keeps the rev each lane read, by name and by the map's id, so a stale edit is refused (exit 2) even after a rename.
- [x] `map list --deleted`, `map delete <map>`, `map undelete <map>` list, put away and bring back maps, and `map list` says "No maps, but N deleted ones" when only deleted maps are left. `map rename <map> <new name>` refuses a missing, extra or malformed name; `show` under an old name says what the map is now called. `map files <map> [<id>…] [--out DIR] [--force] [--json]` saves pictures and clips byte for byte under `files/map-ID/` or `--out`, refusing a different file of the same name without `--force`.
- [x] `fame [ID] [--json]` lists the hall of fame (id, question, project, what it shows, why) or prints one entry whole: note, choices with descriptions, files by kind with lengths and size, what the person chose, why and how it was made, or its JSON. An id not in the hall exits 2. `fame how ID "<how>" [--project P] [--lane L] [--json]` and `fame how ID --clear` write, replace or clear how the lane made the ask. `answers` and `status` say, every time until how is written, that the lane's ask is in the hall, or add `hallOfFame` to their JSON; a server without the hall says nothing. `files ID` of an ask the token may not read falls back to its hall of fame entry. `show` says hall of fame changes in words.
- [x] `withdraw ID` prints kind, id and lane.
- [x] `snooze ID… | --lane L [--project P] | --mine --until TIME | --for WHILE [--json]` and `unsnooze ID… | --lane L [--project P] | --mine [--json]` print one line per ask put back (its time in local words: `18:30 today`, `09:00 tomorrow` or a date) or brought back, one per ask left as it was with why, and the `unsnooze` hint; or the result's JSON. `--until` reads `18:30`, `6:30pm`, `today`/`tomorrow` and a time, a local date and time, or an ISO time with its zone, in the machine's local time; `--for` reads `20m`, `2h`, `1h30m`, `1d` and is sent as minutes. Every mistake is refused before sending with the CLI's words; nothing changed exits 2; a server without the operation is named as too old. `ask --snooze-until TIME | --snooze-for WHILE` sends `snoozeUntil` or `snoozeMinutes` and withdraws the ask when the server ignores it. `status` and `show` say who put an ask back, and `show` writes snooze history in words.
- [x] `held [--json]` prints patterns if readable, each hold's wake, and held rows (fyis marked), or optional heldLanes, holdWakes and asks.
- [x] `release ID [--question TEXT]` prints released state.
- [x] `return ID --reason TEXT` prints returned id and lane.
- [x] ID commands show, files, withdraw, release and return also accept and ignore `--project P` and `--lane L`.
- [x] `projects [--json]` prints project counts, focus, pause, icon state and an icon hint or a projects array under projects.
- [x] `project icon [FILE] [--project P] [--person] [--clear] [--json]` prints set or removal confirmation or project and optional icon.
- [x] `pause PROJECT`, `resume PROJECT`, `focus PROJECT`, `focus --off` print the effect on the queue and any lifted focus.
- [x] `hold PATTERN [--wake COMMAND]`, `unhold PATTERN` print the held lane pattern and effect. `--wake` sets a hold's wake that runs for each ask the pattern holds; unhold removes it.
- [x] `settings [--json]` prints aligned values or Settings. `settings set KEY VALUE` prints new and old values even with `--json`. Keys are laneLimit, quickLimit and notNowMinutes.
- [x] `notify [--json]` prints settings, devices and presence or notification fields, devices and looking. `notify on|off`, `notify held on|off`, `notify gap MINUTES` print confirmation. `notify test` prints delivery counts. `notify log [--json]` prints dated outcomes of every kind (asks waiting, held asks, quick asks, friends' views, test, and any other by the name the server gave it) or entries. A test that reaches no device exits 1. Changes and test ignore `--json`.
- [x] `login URL [--token T]` prints saved path and connection, scopes and limits. Check failures warn on stderr after saving.
- [x] `signin [--label NAME] [--scope S]… [--admin] [--no-qr] [--json]` prints pairing URL, code, ANSI half-block QR, expiry, scopes and limits plus replacement warning on stderr, or pairing JSON.
- [x] `devices [--json]` lists sessions and passkeys as rows or JSON. `devices revoke ID` and `devices remove-passkey ID` report ended access and plugins disabled.
- [x] `token new NAME --scope S… [--project PATTERN] [--lane PATTERN] [--json]` prints the secret on stdout and notice on stderr or token and secret JSON. Warns for broader scopes. `token list [--json]` prints rows or tokens. `token revoke ID` reports revocation, descendants and disabled plugins.
- [x] `plugin add DIR [--enable] [--json]`, `plugin list [--json]`, `plugin enable|disable|remove ID` print installation, list, state or removal, or plugin JSON for add and plugins for list. All verbs parse both flags.
- [x] `theme tokens [--json]`, `theme new ID --scheme dark|light [--name NAME] [FILE|-] [--out FILE|-]`, `theme check|add FILE [--scheme S]`, `theme use ID`, `theme list`, `theme show ID`, `theme preview ID|FILE [--scheme S] [--out FILE|-]`, `theme remove ID`. All parse scheme, name, out and json. Tokens, add, list and show support JSON. Human output includes values, warnings and confirmations. New writes JSON and preview writes HTML, with - for stdout.
- [x] `backdrop set [FILE] [--scheme dark|light|both] [--fit cover|contain] [--anchor A] [--pixels crisp|smooth|auto] [--scrim 0..1] [--json]`, `backdrop show [--json]`, `backdrop clear [--scheme S] [--json]` print picture details, words or confirmations, or EmptyPage JSON. All parse the set flags. Low scrim warns on stderr.
- [x] `open` launches the browser and prints the URL.
- [ ] `serve [--port 4747] [--host 127.0.0.1] [--remote] [--data DIR]` prints listening URL, remote binding warning and waker logs. Embedded host, page, SQLite, push and automatic server start are out of scope.

## Environment, storage and exit codes

- [x] `SHOWBY_HOME` overrides the data directory. Otherwise use `HOME`, `USERPROFILE` or system home. Linux uses `$XDG_DATA_HOME/showby` or ~/.local/share/showby, macOS ~/Library/Application Support/showby, Windows %LOCALAPPDATA%/showby or ~/AppData/Local/showby.
- [x] `SHOWBY_URL` overrides login.json then http://127.0.0.1:4747. `SHOWBY_TOKEN` overrides the matching saved token. login.json stores url and optional token with Unix mode 0600. Ignore unreadable logins. Tokenless HTTP localhost and 127.0.0.1 use a me probe. `SHOWBY_VERSION` is a Bun compile-time define. The prototype reads the version from Cargo.toml.
- [x] `SHOWBY_PROJECT` and `SHOWBY_LANE` follow flags and precede Git detection. Read .git, HEAD and commondir, including worktrees, detached heads and the reftable git fallback via PATH. Fall back to folder and main.
- [x] icon-hints.json maps server and project to UTC timestamps. try/{picture,clip,sound}.svg holds samples. files/ID/ holds downloads.
- [x] `wakes/<first 12 hex of SHA-256 of server>-ID.json` stores command, cwd, identity, timestamp and optional agent token, mode 0600; a held ask's wake ends in `-held`, and keeps its letter and readyAt once its answer comes. wakes/holds/<digest of server>-<digest of pattern>.json holds a hold's wake. wakes/waker.lock, running/PID~KEY.json, done/, failed/, dropped/ and waker.log track claims, outcomes and background runs. default-wakes.json holds default wakes by project and project/lane. Read pre-project lanes. Strip tokens from finished files.
- [x] Wake children inherit the environment plus `SHOWBY_ASK` (ids, space-separated), `SHOWBY_ASKS` (one line per ask with its answer), `SHOWBY_PROJECT`, `SHOWBY_LANE`, `SHOWBY_URL`, compact JSON `SHOWBY_LETTER` (a batch's as an array), `SHOWBY_CHOICE`, `SHOWBY_NOTE`, `SHOWBY_HELD` and the wake's `SHOWBY_TOKEN` if present, without `SHOWBY_WAKE`. A process token is inherited only for the server selected at startup. Unix sh from PATH, Windows `ComSpec` or cmd.exe. Detached waker starts in state directory without agent token or `SHOWBY_WAKE`.
- [ ] Host only uses `SHOWBY_PERSON_TOKEN`, `SHOWBY_ORIGIN`, `SHOWBY_PUSH_CONTACT`, `SHOWBY_PUSH_TEST_TARGET`, `SHOWBY_TEST_BEAT_SECONDS` and `SHOWBY_TEST_IDLE_SECONDS`. serve.log records automatic startup. data/ or --data holds showby.lock, showby.db, -wal, -shm and `blobs/<prefix>/<hash>`.
- [x] Plugin input is DIR/showby.json plus non-hidden files. Theme inputs are JSON or CSS :root properties. Default outputs are ID.json and ID-preview.html. Queue settings live on the server.
- [x] 0 means success, including a saved login with a failed check and a wake scheduled to retry. 1 means usage, no arguments, IO, transport, invalid, not_found, internal, unreachable, a failed inbox check or exhausted retries in `waker --once`. 2 means refusal (lane_full, conflict, superseded, forbidden, unauthorized, missing_blob, closed), impossible waits and local refusals. 3 means wait timeout.

## Reproduce the comparison

Use the checkout's installed Bun workspace dependencies. From this directory run

```sh
cargo build --release --locked
bun parity.ts
bun bench.ts /path/to/compiled/showby-linux-x64
bun bench.ts /path/to/compiled/showby-linux-x64 --cold
```

The Rust executable is `target/release/showby-rs`. For a manual trial, use a separate temporary `SHOWBY_HOME`, an explicit loopback `SHOWBY_URL` and a running test server. The prototype uses the existing login and wake formats and would otherwise see real state. The test scripts set their own temporary homes and loopback URLs. `bun snapshots.ts` refreshes the package version, static help, sample SVGs, common extension mappings, input schemas, theme data and preview markup from the local CLI. After a version change, run `cargo build --release` once to update Cargo.lock. Building or running the Rust executable needs no Bun runtime.

On Linux x86-64, all 967 comparisons pass against the TypeScript CLI 0.4.79. `PARITY_ONLY=<regex>` runs only the cases whose arguments match; `PARITY_SHOW=1` prints what the reference did in each. `parity.ts` uses ephemeral servers on 127.0.0.1. Each ordinary case starts with a fresh home, working directory, fixed-clock core, in-memory SQLite, temporary blob storage and fake credentials. The harness compares stdout, stderr, exit code, method, path including query, Authorization, Content-Type, JSON body bytes and SHA-256 of uploaded bytes. It ignores generated transport headers. For `devices` and `notify` it allows the two concurrent reads to arrive in either order. For continuous wakers it compares distinct requests because open, sequence and scan events can coalesce, and their logs strictly. The `map` cases edit each fresh server through its API before they run, as the person and as another lane, and `apply -` reads stdin. CI runs the comparison on Linux in the `rust-parity` job of `.github/workflows/ci.yml`, after `cargo build --release --locked`, and fails on any difference or on snapshots left stale; the release workflow calls the same file, so it runs there too.

What the comparison covers, besides every command's `-h`, `--help` and `help COMMAND`:

- Snoozing: `snooze` and `unsnooze` by id, by lane and with `--mine`, on a server with an ask the person put back for longer (left as it was, by id and in a lane), `--json`, `show` and `status` of put-back asks, `ask --snooze-for` and an ask a server took without its snooze (withdrawn), a server without the operation, and every refusal said before sending (unreadable, past, over a year away, both or neither of the times, ids with a lane).
- Media: built files of every format the CLI reads (MP4, MOV, WebM, Matroska, MP3 with and without a Xing header, AAC, WAV, FLAC, Opus, Vorbis, Theora, GIF, PNG, JPEG, WebP) for quick-length refusals including a 15.25 s tie, codec refusals, index moves for `ask` and `fyi`, a clip whose index cannot move (fragmented, compressed, malformed chunk offsets), the bitrate warning, posters from a private ffmpeg on PATH (its arguments are compared) and every way a poster is skipped, PNG transparency for RGBA, 16-bit grey, palette tRNS and a truncated file, and `map add|edit --file` with each kind.
- Wakes: default wakes from `SHOWBY_WAKE`, the lane and the project, `--no-wake`, `--wake ""`, an unreadable default-wakes.json, every `wake` verb and mistake, `hold --wake` and `unhold`, and `held` with hold's wakes.
- The waker: `--once` with batches of several asks across lanes (their environment printed by the command), retries that keep a batch together and name each ask, held asks made into wakes by a hold's wake with and without a token of its own, refused and failed reads of held asks, letters of every kind (return, choice with words, text, friends' views, remarks, an answer with no words), and the continuous waker on a live socket, with no socket (long-polling), across a change of server, and waiting out the 30 s quiet before a batch runs; a doorbell whose `t3` reports an open question (alone, and joined by an answer already waiting on it), none, a failure or nonsense, and a wake of its own that asks `t3` nothing.
- The hall of fame: `fame` lists and entries of every kind of file, choice and answer, `fame how` and `--clear` with every refusal, the notice in `answers` and `status` (and none from a server without the hall), `files` of another project's ask through the hall, and the hall's words in `show`.
- Answers: remarks on choices, friends' views and attached files in `answers`, `wait`, `show` and `files`, including files that fail to download, and errors with no code, no message or a code the client does not know.
- Maps: delete, undelete and the deleted list, rename and its refusals, a read found by the map's id after a rename, `map files` with and without ids, `--out`, a file kept, refused or replaced with `--force` (the saved files compared by their bytes' hashes), a download that fails, captions and widths from `add`, `edit` and `apply` with every refusal, frame colours and a link turned around, and the map's address with a trailing slash on the server and a name that must be encoded.
- Malformed JSON in `map apply` (file and stdin), `plugin add` and theme files: a cut-off file, trailing commas, a missing quote, an empty file, a file that is not JSON, a byte order mark, bad escapes and numbers, and bytes that are not UTF-8.

The harness checks saved files, wake records, shell output, credential rotation, token removal, cross-runtime lock contention and graceful shutdown. It compares ANSI pairing codes at several sizes, plugin uploads and retries, theme warnings, generated JSON and HTML, and backdrop uploads. A private PATH gives `open` a test program that records the URL. A separate silent listener tests the ten-second loopback probe for all eight newly ported commands in parallel. The harness checks the probe requests, exit codes and diagnostics.

### Behavior from 0127846

- [x] `ask --wait` and `try --wait` follow replacements and exit 2 for a withdrawal or an already-read letter. Both preserve the submission in JSON. This matches fixed TS.
- [x] FYI rollback checks the withdrawn id and state. Both the success and recovery messages include the created id. This matches fixed TS.
- [x] Downloads reserve NFC-normalized, lower-case names, skip identical bytes and create new files exclusively, including in the default directory. Both collision messages and files help match the reference. This matches fixed TS.
- [x] Status walks every page with `before`, counts unseen fyis and lists unanswered asks oldest first. This matches fixed TS.
- [x] Waker ownership includes waiting, running, completed and failed commands, including intermediate replacements. Retries retain their letter. A changed saved login refreshes connections and watch checks. This matches fixed TS.
- [x] A failed inbox check or an exhausted retry budget makes `waker --once` exit 1. The count and updated help are included. This matches fixed TS.

### Protocol and remaining gaps

- [x] Bearer-authenticated POST /api/OPERATION, empty requests for no-argument operations, JSON otherwise. Error bodies use code, message, replacedBy and hint. A rejected token identifies the source without printing its value.
- [x] Stream a SHA-256 pass, HEAD each blob, PUT missing bytes as application/octet-stream. Over 32 MiB, HEAD and PUT individual 32 MiB parts with `?part`, then POST ordered hashes to `/join`. Retry once on missing_blob. Report progress from 64 MiB. GET /api/files/ID/INDEX streams the original bytes.
- [x] Inbox waits hold up to 55 seconds, with a shared deadline. Letters include choice, none, text, custom or reviewer return summaries and optional notes. Flush before ack. Wakes never ack.
- [x] Waker checks new files and holds every second, listens on /api/live, checks on sequence messages and every five minutes, falls back to a 25-second long-poll of each wake's own ask and backs off on connection failure. Failed commands (and their whole batch) retry after 5, 10, 20 and 40 seconds. A lock holder recovers abandoned claims before starting work.
- [ ] The local host and auto-start are omitted. A tokenless loopback connection failure reports the connection error. There is no embedded database or page.
- [ ] Only Linux x86-64 was exercised. Verify Windows and macOS shell quoting, locks, permissions, paths and detached startup. The Unix lock intentionally overlaps SQLite's byte-range lock. No SQLite dependency is needed.
- [ ] HTTPS and WSS are built in, but the harness exercises plain loopback HTTP and WS only. The prototype disables redirects and environment proxies. DNS, TLS and unusual filesystem errors may have different wording. JSON replies have a 64 MiB cap.
- [ ] Check uncommon MIME extensions beyond assets/mime.txt, unusual JavaScript numeric encodings, non-UTF-8 arguments and malformed responses. The client uses ordered JSON values. The plugin and theme readers use the subset of JSON Schema in the saved input schemas. Malformed JSON fails in JavaScriptCore's words, from a port of its JSON lexer and parser that agreed with Bun on 20,000 random inputs; one difference is left: a string holding a lone surrogate escape such as `"\ud800"`, which JavaScript reads and serde_json cannot, fails in the Rust client. Filesystem failures may be worded differently.
- [ ] Long-running waker scheduling still needs stress testing. Cleanup, initial reads and the reads of held asks are synchronous. Slow servers can delay other lanes or shutdown. The harness runs the foreground waker and holds the shared lock for submission tests. A separate Linux smoke test verified that an ask started a detached waker, the command ran in the original directory with the correct token, and neither the worker environment nor the completed record retained the token.

### Where the CLI was at fault

Two faults the comparison found are fixed in the CLI, and both clients now agree:

- With no live feed, the CLI's waker used to spin once it had nothing left to long-poll (every wake had its letter and waited for its batch, or none was left): it reconnected at once, the socket failed again, and it logged "answers but its live feed would not open" again, a tight loop of requests to /api/live and /api/inbox for up to 120 s. It now waits for a new wake or hold before connecting again, as the Rust waker does, and the harness compares the two wakers' logs strictly again.
- `notify log` printed a kind it did not know as "undefined". Both clients now print the kind as the server named it, so a newer server's kinds read sensibly.

### Ported but not run

These follow the CLI on Windows and macOS but were exercised only on Linux:

- ffmpeg for posters is found as Bun.which finds it: on Windows through PATH with each PATHEXT extension.
- A clip's copy with its index moved is written in the system temp folder (`%TEMP%` on Windows, `$TMPDIR` on macOS) and removed after the upload.
- A batch's command and a hold's wake run through `ComSpec` or cmd.exe with `/d /s /c` on Windows, and the background waker starts detached without `SHOWBY_TOKEN` or `SHOWBY_WAKE` there as on Unix.

Both clients treat help flags after `--` as text. The harness checks that `ask --choice Yes -- --help` sends the question `--help`.

The harness also compares a manually launched waker with `SHOWBY_TOKEN` and no `SHOWBY_URL`. Neither requests nor commands for a different stored server receive that token, even if a later login selects that server.

## Dependency choices

The eight remaining commands add no dependencies; reading media adds one. Pairing uses a byte-mode QR encoder with medium error correction. Theme checks use the protocol’s colour names, token table and contrast pairs from the snapshots.

- `serde_json` preserves server field order for pretty output and compact request and letter JSON. Float round-tripping avoids changing media durations.
- `ureq` provides synchronous HTTP, streaming response bodies and connection reuse without an async runtime.
- `tungstenite` handles WebSocket handshakes, frames and control messages for the live waker.
- `rustls` selects a single TLS provider for both clients with bundled WebPKI roots. Using ring saved about 0.7 MiB over the default provider in a trial build. Its provider entry point is deprecated for lack of post-quantum support, a tradeoff to revisit before release.
- `ring` reuses the TLS implementation's SHA-256 for files, parts and wake keys.
- `chrono` with only std parses and writes UTC timestamps at millisecond precision, without time-zone data.
- `ctrlc` handles termination and interrupt signals so active wake commands can finish.
- `rustix` on Unix supplies fcntl locks and setsid for detached workers.
- `unicode-normalization` supplies NFC matching for names such as composed and decomposed accented file names.
- `miniz_oxide` (pure Rust, no default features, with its `adler2` checksum) inflates a PNG's image data to find whether any pixel is visible, as the CLI does with zlib. This work added 149,592 bytes to the release binary: 2,538,544 before, 2,688,136 after.

## Original prototype measurements

Linux x86-64, Bun 1.4.1 and Rust 1.100.0. The Bun build ran in a temporary copy of apps/cli at `0f4075e` using its own build script with 24 built page files. Rust used the locked release profile. Bun includes the server and web app. These numbers describe the 22-command Rust build at `9dd184b`, before the remaining commands were added.

| Binary |      Bytes |   MiB |
| ------ | ---------: | ----: |
| Bun    | 82,925,024 | 79.08 |
| Rust   |  2,257,488 |  2.15 |

| Command          | Executable cache | Bun median / p95 (ms) | Rust median / p95 (ms) |
| ---------------- | ---------------- | --------------------: | ---------------------: |
| `--version`      | Cold             |     117.355 / 133.100 |          2.138 / 2.668 |
| `answers --peek` | Cold             |     123.417 / 139.325 |          2.758 / 3.536 |
| `--version`      | Warm             |       79.817 / 92.715 |          0.851 / 1.229 |
| `answers --peek` | Warm             |       77.438 / 93.834 |          1.259 / 1.674 |

The timer covers spawn through exit and pipe collection. Each sample uses a fresh process and identical arguments and output. The inbox fixture answers immediately on loopback. After three warm-up pairs the script alternates order for 25 cold or 101 warm runs per binary per command. Cold runs use Linux sync, dd with iflag=nocache and fincore on private executable copies only. Each executable must have zero resident bytes before timing. Shared libraries, the server and device caches stay warm. Timings are machine-specific.
