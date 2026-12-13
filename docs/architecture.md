# Architecture

Showby is a queue. Agents put asks in, a person answers them, and each answer goes back to the lane that asked. This page says how the code is arranged to do that on a person's own machine and in their own Cloudflare account with the same rules.

## The parts

```
          agents, scripts                    the person, a reviewer
               │                                      │
        ┌──────▼──────┐                        ┌──────▼──────┐
        │  showby CLI │                        │  the page   │
        │  + waker    │                        │ (web)       │
        └──────┬──────┘                        └──────┬──────┘
               │            HTTP: /api/<operation>    │
               └──────────────────┬───────────────────┘
                           ┌──────▼──────┐
                           │   server    │  auth, uploads, files, waiting
                           └──────┬──────┘
                           ┌──────▼──────┐
                           │    core     │  the rules, in SQL transactions
                           └───┬─────┬───┘
                        Sql ───┘     └─── Blobs
              local: bun:sqlite + disk │ cloudflare: Durable Object + R2
```

- **protocol** defines every shape and every operation as data (`OPERATIONS`). The core implements each operation, the server exposes each at `POST /api/<name>`, and the client has one method for each.
- **core** holds the rules. It talks to a synchronous SQLite interface (`Sql`) and nothing else, so an operation is one transaction with no awaits inside. That is what makes twenty simultaneous asks safe.
- **server** turns HTTP into core calls. It owns what the core cannot: tokens on requests, streaming uploads into `Blobs`, serving files with Range, and holding a request open for `wait`.
- **hosts** supply `Sql`, `Blobs`, a clock and the WebSocket at `/api/live`. There are two: `apps/cli` (the local host, inside the binary) and `apps/cloudflare`.
- **web** is a client like any other. It has no private API.

## Rules that are fixed

Change one only on purpose, together with this page and the tests that hold it.

### Ids and the record

- An ask's id is an integer that only grows. Nothing is deleted; states change.
- Every change appends an event to the feed. The feed is the history of an ask and what outside programs follow.
- A take's bytes are stored by SHA-256 when uploaded, before the ask exists, so the record never depends on the original files.
- A clip may carry a poster: a still uploaded beside it like any blob and named by the file's `poster`, a PNG, JPEG or WebP (by its sniffed type) of at most 256 KB. It is the clip's thumbnail, served at `/api/files/<ask>/<index>/poster` under the same protections as a take's file, so a list never loads a clip to draw one. `showby ask` makes it with ffmpeg when ffmpeg is installed: one frame half a second in, at most 320 pixels wide. A clip without one (sent before posters, or from a machine without ffmpeg) shows a mark in its place, and nothing is downloaded for it.
- A file over 32 MiB goes up in parts of 32 MiB, so no request comes near Cloudflare's body limit. Each part is stored under its own SHA-256 with `PUT /api/blobs/<sha256>?part` and not registered, then `POST /api/blobs/<sha256>/join` streams them together, checks the whole against its name and registers it. The server keeps no upload state, so an upload resumes by sending only the missing parts.

### Projects

- An ask belongs to a project and to a lane within it. A lane's identity is the pair, printed `<project>/<lane>`: everything per lane (the limit, replacement, letters, the inbox) is per lane within its project. A project name is 1 to 100 characters with no `/` and no `*`. An ask that names no project goes to `default`, so a script that names only a lane still works.
- A project needs no setting up: the first ask that names it creates it. None is ever deleted.
- One queue and one window serve every project. Pace numbers, themes and plugins are shared by all of them.
- The person can pause a project. Its asks are still accepted, with the lane limit, and wait with place `paused`, out of the window, until it is resumed.
- The person can focus on one project. Only its asks enter the window; the others' wait with place `paused` until the focus is lifted.
- Pause and focus never change an ask's `queuedAt`: when they end, each ask rejoins the line where its age puts it.
- The last of the two wins, so they never empty the window between them: pausing the focused project lifts the focus, and focusing a paused project resumes it.
- Pause and focus hold back what the person sees, never what the agent receives: an answer or a return writes its letter as always.
- A project can have an icon: a PNG, JPEG, WebP or SVG of at most 256 KB, its type always sniffed from its bytes by the server (never the declared type or the name), stored as a blob like any other bytes and never resized or re-encoded. `setProjectIcon { project, blob, by? }` takes `ask` or `answer`; the blob must already be uploaded and the project must exist. An icon is the person's choice when the caller holds `answer`, unless it says `by: "agent"`, as `showby project icon` does because on the person's own machine every request is the person. An agent cannot replace the person's icon (`conflict`); any agent that may ask in the project, or the person, can replace an agent's. `clearProjectIcon` takes `answer`; afterwards agents may set one again, but are no longer reminded to. Every change is a row in `project_icons` and a `project.icon` event, so old icons' bytes stay in the record.
- The empty queue has a backdrop for each scheme: a PNG, JPEG, WebP, AVIF or GIF of at most 8 MB, its type sniffed from its bytes by the server (never SVG), stored as a blob and never resized or re-encoded, with its options (`fit` cover or contain, `anchor`, `pixels` auto, crisp or smooth, `scrim` 0 to 1 or null for the page to work out). `emptyPage` reads them and the person's words (`answer` or `watch`); `setBackdrop` (`scheme` dark, light or both, where both sets the dark one and lets the light scheme use it), `clearBackdrop` and `setEmptyWords` take `answer`, since it is the person's page. Every change is a row in `backdrops` or `empty_words` and an `empty.changed` event, so replaced pictures stay in the record. A backdrop is served at `/api/backdrop/<scheme>?v=<version>` to any caller holding `answer`, `review` or `watch`, under the same protections as an icon. `lastAnswers` (`watch`) gives the latest answered asks, the latest answer first. Uploading a blob takes `ask`, `answer` or `admin`, so the person's paired devices can upload a backdrop.
- A project summary carries `icon: { url, setBy, at }`, or `iconRemovedAt` after the person removed it. The `url` is `/api/projects/<project>/icon?v=<version>`; the version changes with the icon, so the current address is cached for a year and an old one is checked again. It is served to any signed-in caller who may read the project's name (every scope but `ask` reads every name; `ask` reads those it may ask in), under the same protections as a take's file: the sniffed image type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, and `Content-Disposition: attachment` for a top-level navigation. So an SVG icon cannot run script or be a page at Showby's address; the page shows it only through `<img>`.
- `ask` answers with `projectIcon` (`agent`, `person`, `none` or `removed`), so the command line can remind an agent, once a day per project and server, that the project has no icon. It says nothing when an icon is set or the person removed it.
- Existing data from before projects was moved by splitting each lane at its first slash: `showby/main` became project `showby`, lane `main`. A lane with no slash went to `default`. Tokens' lane patterns split the same way; one with no slash was kept to `default`, so no token gained access.

### Asking

- An ask names its project and lane. A lane may have `laneLimit` unanswered asks (4). One more is refused with `lane_full` and a hint.
- Unanswered means `held` or `open`, snoozed or not.
- An ask replaces an unanswered ask in the same lane when it names the same `thing`, or names that ask with `after`. The replaced ask becomes `superseded` and both point at each other. A replacement is free against the limit, joins the back of the line, and inherits `snoozedUntil`.
- An ask with no `thing` succeeds with a warning.
- A lane whose `<project>/<lane>` matches `heldLanes` has its asks created `held`: `game/*` holds a whole project and `game/art*` some of its lanes. A held ask is not in the queue. Release puts it at the back of the line, counted from the release. Return sends a letter to the lane.

- An ask with no files is accepted when it offers choices: a decision in words. It costs `price.picture`, the time to read it. One with neither files nor choices is refused, with the ways out.

### Fyis

- An fyi is an ask of kind `fyi`: one line of at most 280 characters and up to 8 files, with no note and no choices. `ask { kind: "fyi" }` makes one; `showby fyi` is the command line's way.
- It is created `unseen` and becomes `seen` when the person looks (`seeFyis { through?, project?, lane? }`, `answer` scope, one `ask.seen` event each). It is never held, never in the window, never answered and never notified, writes no letter, costs nothing and does not count against the lane's limit. Its lane may withdraw it while unseen.
- A new fyi with the same `thing`, or naming one with `after`, replaces the lane's unseen fyi about it, which becomes `superseded`. Fyis and asks never replace each other.
- `queue` counts the unseen fyis (`fyi`), and `listAsks { kind }` lists only fyis or only asks. The page's FYI list shows unseen and seen fyis newest first and marks them seen up to the newest it shows, while it is visible. It can show only one project (`/fyi?project=P`) or one lane (`&lane=L`, picked by a run's name), and then marks only those seen.
- `listAsks { search }` finds asks by words, case ignored: each word must appear in the question, note, thing, `project/lane`, a choice, a file's name or label, the return reason or an answer's words, and a number (`1104` or `#1104`) also finds that ask. The Record page has one search box (`/record?q=…`, beside `project` and `state`) that lists as you type; there are no exact-match boxes for a thing or a lane, because nobody remembers slugs. An ask's Back returns to the list it was opened from, Record's or FYI's, with its filters.
- The command line refuses a line over 280 characters before sending. A Showby from before fyis would take one as an ask, so the command line withdraws it at once and says the server needs updating.

### Quick asks

- A quick ask is an ask of kind `quick`: a gut check the person decides at a glance. `ask { kind: "quick" }` makes one; `showby ask --quick` is the command line's way. An old server refuses the kind, so it never becomes an ordinary ask by mistake.
- It has a question of at most 100 characters, no note, no file or one picture, or one clip or sound of at most 15 s whose length is known, and exactly two choices of at most 24 characters with no file, or none, which the core makes Yes and No (`QUICK` in `packages/protocol`). Anything else is refused with `invalid` and the way out: ask without `--quick`.
- A lane may have `quickLimit` unanswered quick asks (100). They and ordinary asks never count against each other's limit and never replace each other.
- It is held, snoozed, paused, released, returned, withdrawn and answered like any ask, and its answer writes a letter like any other. It has a price but no window: `quick` (`answer` scope) lists the quick asks that are candidates, oldest first, with no price limit, and `queue` counts them (`quick`). They are never in the queue's window.
- The page's quick page shows them one card at a time. Right, `→`, is the first choice; left, `←`, the second; up, `↓` or `Backspace`, not now, for `notNowMinutes`. Each answer waits 4 s on the page, where `Z` or Undo takes the newest back, before it is sent; leaving the page sends what is waiting. So an answer taken back never reaches the record or the agent, and one sent stands, as in the queue.
- A note goes with a quick answer: Note, or `N`, opens one line of at most 280 characters (`NOTE_MAX` in `lib/quick.ts`), with the mic where the browser has it. Enter or Esc leaves the line and keeps it, and the next answer carries it as the choice's `text`, so it reaches the agent as any verdict's words do. The line is the ask's draft (`lib/drafts.ts`) until the answer is sent: Undo brings it back with the card, and not now, which writes no letter, keeps it on that device for when the ask comes back. In the line the arrows move the caret, so a note never answers by accident.
- A tap on the card's picture or clip, Zoom, or `F` opens it in the queue's full-size view (`components/full-view.tsx`): a clip fills the window with crisp pixels and zooms like a picture, Ctrl and the wheel or a pinch zooms, the wheel or a drag pans, and Esc, `F` or a tap beside the picture closes it. A clip plays there with sound. While it is open the answer keys do nothing, and a drag in it never moves the card.

### The queue

- Each file has a price: a clip's or sound's length plus the extra, a picture's and a page's flat price, a plugin kind's declared price, and `price.unknown` when a length is not known. A length over a week counts as not known: only a corrupt header claims one. An ask's price is the sum of its files'.
- Candidates are the open asks that are not snoozed, from projects that are not paused and, with a focus, only from the focused project. A lane's asks compete like any others: nothing keeps a lane's second ask out while there is room. They are ordered by `queuedAt`, oldest first. The window takes candidates in order while the total price stays within `windowSeconds`. It never skips ahead to fit a cheaper one.
- If the first candidate alone costs more than the window, it enters an empty window by itself.
- "Not now" sets `snoozedUntil`, `minutes` from now, or `notNowMinutes` when it names none. When that time passes the ask is a candidate again, with `queuedAt` set to that time.
- The page asks how long, with T3 Code's snooze presets (`lib/put-back.ts`): first `notNowMinutes`, then in 1 hour, in 3 hours, today at 18:00, tomorrow at 09:00 and Monday at 09:00, in local time, soonest first, one per minute, leaving out a time already past. Each says when the ask comes back. `1` to `9` pick one, `/` opens a time of the person's own (for a while, or until a day and time, at most a year), and Esc goes back. A set time keeps the time shown; a time from now starts when it is picked.

### Answering and answers back

- A verdict on a `superseded` ask is refused with `superseded` and `replacedBy`. A verdict on any ask that is not `open` is refused with `conflict`.
- Answering and returning each write a letter for the lane within its project. `inbox` returns unacked letters, and returns them again until `ack`. A program prints the letter first and acks second.
- "Not now" is not an answer and writes no letter.
- A line can be spoken. The page uses the browser's own speech recognition (`lib/dictation.ts`), offers the mic only where the browser has it, asks for the microphone on the first tap, and only fills the field: sending stays a separate act. `Ctrl+Shift+D` presses the mic wherever it is on screen, the quick page's note included, so it starts and stops dictation as a tap does; the page takes the combination from Chrome's "bookmark all tabs". Chrome sends the audio to Google to recognise it; Showby never receives audio.

### Wakes

- A wake command never leaves the agent's machine. `showby ask --wake` stores it as a file in `wakes/` in the local state directory, keyed by server and ask id. A waker claims a wake by renaming it into `wakes/running/`, so two wakers never run the same one, and afterwards moves it to `wakes/done/`, `wakes/failed/` or `wakes/dropped/`. Nothing is deleted.
- A wake belongs to the agent that asked, not to the waker. When the agent asked with `SHOWBY_TOKEN`, the wake file keeps that token, owner-only like the saved login, and the waker reads that wake's inbox, checks its ask and runs its command with it, as `SHOWBY_TOKEN` in place of the waker's own. A wake without one uses the waker's token for its server. An environment token belongs only to the server selected when the waker starts, for requests and for commands, even if the saved login changes. The token is removed when the wake moves to `done`, `failed` or `dropped`, since those are never deleted. A server and waker started in the background run in the state directory, without the starting agent's `SHOWBY_TOKEN`, so they hold no agent's folder open and act for no one agent.
- For each server with waiting wakes, the waker holds one WebSocket to `/api/live`. Every valid token hears every change on that socket, so it is opened with the waker's token, or any wake's when the waker has none. It reads the inbox of every lane, within its project, with a waiting wake, once for each token those wakes use, when the socket opens, when a message with a sequence number arrives, when a new wake file appears, and every five minutes. Between those it sends no requests, so a hosted Showby can sleep. Only if the socket cannot be opened at all, but the server answers, does it long-poll for five minutes, one held request for each waiting wake's ask (a lane's inbox answers at once while it holds any unread letter), and then try the socket again. A server that does not answer is tried again after a backoff of up to a minute.
- When a letter arrives for an ask with a waiting wake, the waker starts the command and does not wait for it, so a command that runs a whole agent turn, or hangs, holds up no other wake. It runs in the folder where the agent asked, with `SHOWBY_ASK`, `SHOWBY_PROJECT`, `SHOWBY_LANE`, `SHOWBY_URL`, `SHOWBY_LETTER`, `SHOWBY_CHOICE` (the letter's `choiceLabel`, or empty) and `SHOWBY_NOTE` (the verdict's text, or a return's reason, or empty) set, and never the waker's own `SHOWBY_WAKE`: `sh -c` on Linux and macOS, and on Windows `cmd /d /s /c` with the whole command wrapped in one pair of quotes, which `cmd` removes. Exit 0 moves the wake to `done`. Any other exit is retried with backoff (5 s, 10 s, 20 s, 40 s), using the letter it kept, and after 5 runs in all the wake moves to `failed`. The waker never acks the letter; the woken agent does that when it reads its answers.
- A wake file names its project and lane. One written before projects names only a lane, and is read by splitting it at its first slash, as the data was.
- Wakes are files, so they survive restarts. A waker that starts, and every five minutes after, looks up the ask of each waiting wake. A withdrawn ask's wake moves to `dropped`. A superseded ask's wake follows `replacedBy` to the newest ask and waits for that one, since the agent asked again about the same thing; if that ask has a wake of its own, the old one is dropped instead. An answered or returned ask whose letter was already read, as by `showby wait`, has its wake dropped. This check needs the `watch` scope; with a token that lacks it, the waker skips it, and only wakes whose letter arrives ever leave `wakes/`.
- One waker runs per state directory. It holds `wakes/waker.lock`, a lock the operating system drops when the process dies, so it is never stale; a waker that cannot take it says another waker is running and exits, `showby waker --once` included, and the one holding it is the only one that may move a claim left in `wakes/running/` back to waiting. A waker that is stopped waits for the commands it started, so each is settled once.
- An ask that names no wake takes a default: `SHOWBY_WAKE`, then its lane's, then its project's, from `default-wakes.json` in the state directory, which `showby wake set|clear` writes; `--no-wake` takes none. The default is resolved when the agent asks and stored in the wake file like any `--wake`, so the waker never reads it, and a background waker is started without `SHOWBY_WAKE`.
- `showby hold <pattern> --wake` stores a hold's wake in `wakes/holds/`, keyed by server and pattern, with the token rule of an ask's wake; `unhold` deletes it, since it is a setting and not a record. While any exist, the waker follows their servers too, and on each check lists the held asks (`held`, the `review` scope) with each token they use. Each held ask a pattern matches gets an ordinary wake file once, keyed `<key>-held` so it never meets the asker's own wake, with `held` set to the pattern. It needs no letter, so it runs as soon as it is due, with the same claim, retries and `done` or `failed` record, with `SHOWBY_HELD` set to the pattern and `SHOWBY_LETTER`, `SHOWBY_CHOICE` and `SHOWBY_NOTE` empty. Cleanup leaves it alone. Every other wake runs with `SHOWBY_HELD` empty.
- `showby serve` runs a waker in the same process. With a remote Showby, `showby ask` with a wake, or `showby hold --wake`, starts one in the background if none holds the lock; `showby waker` runs one by hand, and `showby waker --once` checks every wake once and exits.

### Who may do what

- Scopes are `ask`, `review`, `answer`, `watch` and `admin`. Each operation needs one, or any one of a list, named in `OPERATIONS` and read with `permits`. The push operations take `answer` or `review`, except `removePushDevice`, which takes `admin`.
- **Open mode** is the person's own machine: the server listens on loopback, every request is the person, and requests whose `Host` is not a loopback name are refused. That stops a proxy or a rebinding page from borrowing the trust.
- **Remote mode** needs a token on every request. It does not change where the server listens: that is `--host`, loopback unless given. To serve other machines, listen on a private address such as the machine's Tailscale address, or keep loopback and put `tailscale serve` in front. The person's token comes from the environment (`SHOWBY_PERSON_TOKEN`); other tokens are made with `createToken` and stored hashed. With no usable person token the server answers everything with `closed`.
- A token may carry a project pattern and a lane pattern, where `*` matches any run; the lane pattern matches the lane within the project. Such a token may ask, withdraw, read the inbox and ack letters only where both match. Anything outside looks as if it did not exist: withdrawing is `not_found`, acking skips the letter, and `--after` warns that there is no such ask.
- Pausing, resuming, focusing and removing a project's icon take `answer`; listing projects takes `watch`. Setting an icon takes `ask` or `answer`, and a token limited to a project may set only that project's icon: any other project is `not_found`, as if it did not exist.
- `Authorization: Bearer <token>` is how the command line, agents and scripts call. A bearer token never becomes a session.
- **Sessions.** A browser holds a session, one per device, in an HttpOnly cookie (SameSite=Lax, Secure over https or behind a proxy that says so), so `<video src>` works. The cookie holds the session's secret (256 bits, prefixed `sbs_`), never a token; the core keeps only its hash, with a label such as "Chrome on Android", its scopes and its project and lane limits, how it was made (`token`, `pairing` or `passkey`), and when it was made and last used. A session unused for 90 days stops working. The limits are below, under "Limits refuse". `me` names the caller's session. `listSessions` and `revokeSession` need `admin`, except that any session may end itself, and one holding `answer` or `review` may rename itself. Signing out (`DELETE /api/session`) ends the session.
- **What ends a session.** Every session, pairing, passkey and token records what really made it (the person token, a token, a session or a passkey), and that never changes. A token made by a device is part of that device's tree: it holds no more scopes, project or lane than its maker, and ends when its maker is thrown out. Tokens made before this have the person as their maker, so changing the person token ends them too: make new tokens for your agents then. There are two ways to end one. **Leaving** ends only that device: it signs itself out (`DELETE /api/session`, or `revokeSession` on its own session), or it lapses after 90 days unused. It stops working, its unused pairings end, and it stays in the tree as a node: what it made keeps working and still hangs from it. **Throwing out** ends a device and everything made from it, however deep, even if it had already signed out or lapsed: signing another device out, removing a passkey, revoking a token, or starting with a new person token. Something works only while it is itself live and nothing above it has been thrown out; a lapsed or departed maker never stops a live child from working.
- **What a device leaves outside the tree.** A thrown-out device must leave nothing working behind. Its push subscriptions are removed (also when it leaves, and a subscription whose session lapsed is told nothing), the plugins it installed or last changed are switched off (never deleted) with a `plugin.changed` event saying why, and the throw-out's result counts them in `pluginsOff`. Settings and held lanes it changed cannot be undone automatically, so every `settings.changed` event records who made the change (`by`).
- **Every check is atomic with its write.** The server checks the caller before reading a body and again after it has arrived, and the core checks once more inside each operation's transaction that the session or token is still live with nothing above it thrown out, refusing with `unauthorized` otherwise. Anything that makes access (a session from a token, a pairing, redeeming one, adding a passkey, signing in with one, the old-cookie exchange) checks inside its transaction that its maker still works. So a request held open by a slow body cannot outlast a sign-out or a revoked token. An upload refused once its body has arrived leaves nothing behind: its bytes are deleted unless they are a registered blob.
- **Limits refuse; they never push a device out.** One maker may have made at most 20 live devices, passkeys and tokens directly; a chain may be at most 6 devices, passkeys and tokens deep below the person token, and a passkey is refused where its sign-ins would be deeper; the whole copy may hold 200 live devices, 50 passkeys and 200 tokens made by devices; at most 20 sign-in links wait at once, one per maker (a maker's new one replaces its own, and never anyone else's). Past a limit the new one is refused (`conflict`) with a message that says signing in with the person token still works and what to throw out. The person is never refused: sessions made with the person token or with a passkey are outside the copy's count, and at their own limit of 20 their own least used session gives way, which only someone holding the same credential can cause; the person may make any number of tokens. An old token cookie arriving again within a minute gets the same session, and one that cannot be exchanged, as at a limit, is treated as signed out and cleared.
- **Listing.** `listSessions` lists live devices, and devices that left or lapsed while anything live still hangs from them, so they can be thrown out with what they made. Each row has `state` (`live`, `left` or `lapsed`), `madeBy` (`{ kind, id?, label?, state? }`, kind `person`, `token`, `session` or `passkey`, `state` for a session maker) and `descendants` (live devices and passkeys below it). `listPasskeys` rows have `madeBy` and `descendants`. `listTokens` rows have `madeBy` and `descendants` too. `revokeSession` answers `{ revoked, ended, pluginsOff }`, `removePasskey` `{ removed, ended, pluginsOff }` and `revokeToken` `{ revoked, ended, pluginsOff }`; `ended` counts the other sessions, passkeys and tokens that ended, and `pluginsOff` the plugins switched off. `listPlugins` rows have `madeBy`, who installed or last changed each. No session holds a scope its maker did not hold, or reaches a project or lane its maker could not.
- **Live sockets end too.** Each `/api/live` socket remembers the session or token that opened it (`accessKey`). When access may have ended (only the sessions that actually end), the app tells the host (`onAccessEnded`), and the host closes every socket whose access no longer works (`accessValid`), with code 4001. A socket counts as "the person is looking" only while its access works, and a socket whose session lapsed is closed when the lapse is noticed: before each broadcast and each check of who is looking. The Cloudflare host also checks its hibernated sockets when it starts.
- **The public origin.** `SHOWBY_ORIGIN`, when set (such as `https://showby.example`), is the only origin passkeys work at and the address sign-in links name. When it is not set, the `Host` header gives the address and `X-Forwarded-Host` is never trusted. Behind `tailscale serve` or any other proxy, set it to the address you open. A page whose `Origin` is the public origin is the page's own, so behind a proxy that rewrites `Host` it can still sign in, answer and open the live socket; any other site's page is still refused.
- **Pasting a token** is the first sign-in and the fallback: `POST /api/session` with `{ token, label? }` makes a session with that token's scopes and project and lane limits, or every scope for the person token. A cookie from before sessions, which holds a token, works once more: the server spends it on a session and replaces the cookie.
- **Pairing**. `startPairing` (for the person's own devices, so it needs `answer` or `review`; the terminal uses its bearer token) makes one sign-in with two secrets: a link, `<origin>/pair#<secret>`, whose 192-bit secret sits in the fragment so it never reaches a log or a Referer, and an 8-character code (`XXXX-XXXX`, no 0, O, 1, I or L) for typing. Both last 10 minutes, and using either spends both. The new device gets only scopes the caller holds: by default all of them but `ask` and `admin` (admin, which makes tokens, installs plugins and signs other devices out, must be asked for), and the caller's project and lane limits. A new pairing from the same caller replaces its unused one. `POST /api/pair` with `{ secret }` or `{ code }` needs no sign-in. Wrong codes are counted across all callers, and the 8th within 10 minutes voids every outstanding code. So a stranger can make codes useless, but cannot stop a link or its QR code from working. A wrong, spent, expired or voided code gets one answer. The feed records `device.paired` with the label and scopes. The link names `SHOWBY_ORIGIN`, or else the address the request came to: the page's Origin when it names the same host, or else the `Host` header with the scheme worked out as for the cookie. At most 20 pairings are outstanding at once.
- **Passkeys**. Web Authentication with discoverable credentials, so signing in asks for no name. A passkey is bound to the exact origin it was added at (inside a signed-in session, so the person's real one) and to that origin's host name as its relying party; signing in requires the same origin, and `SHOWBY_ORIGIN` when it is set. Adding one (`passkeyRegisterOptions`, `passkeyRegister`) needs a caller holding `answer` or `review`, and the passkey grants that caller's scopes and project and lane limits, never more. The page sends the public key as SPKI from `getPublicKey()`, so the server parses no CBOR; taking the browser's word for the key is safe because that browser is already signed in with those scopes and no attestation is asked for. Signing in (`POST /api/passkey/options`, then `POST /api/passkey/verify`) checks the challenge (single use, 5 minutes), the origin, the relying party hash, the user-present and user-verified flags, the signature (ES256, RS256 or Ed25519, with Web Crypto only) and that the sign counter went up. Every failure gets one answer. A challenge is stateless: a nonce and an expiry, signed with HMAC under a key in the core's private store. Making one writes nothing, so anyone may ask for as many as they like without pushing out a real one; a nonce is remembered as spent only when a verify call uses it, until it expires. `listPasskeys` and `removePasskey` need `admin`; removing one signs out the devices that used it.
- Open mode has no sessions: pairing and passkeys answer that nothing needs signing in. The `closed` state refuses the sign-in routes like everything else, and they read at most the JSON body cap.

### Notifications

- A device turns notifications on from the page with `subscribePush`. Turning on subscribes at most once (only when the browser holds nothing usable: nothing, one made for another key, or one the server found gone) and registers what the browser holds when the flow ends. The page remembers the endpoint it registered and, on every load, compares it with `getSubscription()`: a different one is registered and the old one removed, quietly; one the server marked failed is unsubscribed in the browser too, and the page offers to turn notifications on again instead of showing them as on (`lib/push-sync.ts`). It is told about what its subscriber's token may do: the queue for `answer`, held asks for `review`, or both. Devices are not part of the record; unsubscribing deletes one.
- The server sends Web Push itself, with Web Crypto and `fetch` only (RFC 8291 encryption, RFC 8292 VAPID), so it is the same on both hosts. The VAPID key pair is made the first time it is needed and kept in the core's private table, which no operation exposes; `pushKey` gives only the public half. VAPID's `sub` is `SHOWBY_PUSH_CONTACT` when set, otherwise the page's https address; no address is invented.
- The core stores and lists; it never sends. After every change, and on a tick, the server looks at the window and the held asks:
  - **Queue** (to `answer` devices): when an ask is in the window that was not there at the last notification, one message for the whole window, such as "3 asks are waiting", tag `showby-queue`, opening `/`. Pause and focus decide the window, so notifications follow them with no rule of their own: a paused or unfocused project's asks notify no one, and resuming brings them in as new.
  - When every ask in the message belongs to one project other than `default`, the title names it, such as "game: 3 asks are waiting". The held message does the same, and its body names the ask's `<project>/<lane>`.
  - When every ask in a message belongs to one project that has an icon, the payload's `icon` is that icon's address.
  - **Quick** (to `answer` devices): as the queue, for the quick asks, such as "5 quick asks are waiting", tag `showby-quick`, opening `/quick`.
  - **Held** (to `review` devices): when an ask is held that was not before, tag `showby-held`, opening `/review`. None while `notify.held` is false, for when an agent does the reviewing and the person should hear only about asks that reach them; the log records each as off.
  - No more than one of each kind per `notify.minGapMinutes`. What arrives during the gap is sent when it ends, unless it has left the window by then.
  - None while the person is looking, which means a person is actually at a page, not that one is open. A device counts only while its page is visible, its window has focus, and the person used it (a pointer move, a key, a touch, a scroll or a click) within the last two minutes. While all three hold, the page sends `{"type":"here","idle":<ms since its last input>}` on the live socket it already holds, at once and then every 30 seconds; when they stop holding it sends `{"type":"away","idle":<ms since its last input>}` once and then nothing, so an idle page never wakes the server (`PRESENCE` in `packages/protocol`). The host keeps each socket's last beat in memory (on Cloudflare, in the hibernating socket's attachment) and forgets it 75 seconds after that beat, two minutes after the input it reported, on "away", or when the socket closes. A socket that sends no beats is not looking, and only a browser's socket (one that sent `Origin`, which the waker's never does) counts at all. The live socket itself stays open whether the page is shown or hidden, so a page nobody is at still updates and a background tab's badge stays true; it closes only on `pagehide` or `freeze`, and the page opens it again and refetches on `pageshow`, `resume` or being shown. A hidden page sends no beats, so it never counts as looking, and on Cloudflare its socket sits hibernating at no cost until a change is broadcast.
  - While someone is looking, nothing of that kind is sent to any device, and everything in view counts as seen: looking away later does not send it. When nobody is, an arrival notifies every subscribed device with the scope, including one whose page is open but unattended. The gap still counts from the last message sent.
  - Walking away just as an ask lands: an ask that arrived (or was owed) while someone was looking is remembered as held back, with when. A beat whose input came after that time means the person used the page since, and it counts as seen. If any are still unanswered when presence ends (the last presence lapses, an "away", or the socket closes), they are due again, subject to the gap, as if they had just arrived. `nextTick()` includes the end of the current presence while anything is held back, so the host's timer or alarm looks again then.
  - An ask that leaves (answered, snoozed, released) is forgotten, so it notifies again if it comes back, as from "not now".
  - None while `notify.enabled` is false.
  - The open page shows the same count (`badgeCount`) on the app icon (`setAppBadge`) and on its browser tab: the title reads "(3) Showby", and the icon gets a red dot with a dark ring in its top right corner. A tab icon is drawn at 16 CSS pixels whatever sizes are offered, and a browser picks one of the icon links when they change at run time, so a digit there would be unreadable: the dot says something waits, the title says how many. Signed out, closed, offline or not yet known, the tab shows the plain icon and title, never a stale count. A hidden page refetches only these counts on each change (`keys.badge`); everything else is marked stale and refetched when it is shown, so a background tab loads no asks or media (`lib/tab-badge.ts`, `lib/stale.ts`).
  - Each message carries the number for the app icon's badge, counted as the open page counts it (`badgeCount`): the window, the asks waiting behind it and the quick asks for a device that answers, the held asks for one that only reviews.
- Deciding and sending are two steps. The decision is made inside the request that made the change, synchronously, after the core's transaction: it records in the core that a message is owed (or why none is) and tells the host. Nothing is sent from work left running after the response, because a host may drop it.
- Sending happens only from `tick()`. The server answers `tick()` and `nextTick()`: a message owed (often now), a retry, the end of a gap with something waiting, or the next `snoozedUntil`. The local host runs a timer to it; the Cloudflare host sets the Durable Object's alarm inside the request, so the response waits for that alarm to be stored, and the alarm runs `tick()` and sets itself again from `nextTick()`. There is one alarm for every reason, always worked out from the stored state, so a snooze cannot push back a retry or lose one.
- A message is never stale. Each try looks at the queue again when it goes: if every ask it was about has left, nothing is sent; otherwise it describes the window as it is then, with the badge count and the project icon as they are then. If the person is looking by then, it is dropped as seen.
- What was last told, and what is owed, is kept in the core, so a restart neither repeats nor loses a notification. A try is recorded as made before it is sent, so a host that stops during a send tries again at the backoff time.
- A push service's 404 or 410 marks the device failed and it is not used again until it subscribes again. A device that has never taken a message is not believed on the first one: FCM answers 410 for several seconds after Chrome subscribes, so the same message is tried again after 2, 4 and 8 seconds, within the same send, and only a 404 or 410 after that marks it failed. That is what made a test sent right after turning on fail. A 429, a 5xx, a failure to connect or no answer within 15 seconds is retried after 1, 2, 4 and 8 minutes (or the service's `Retry-After`), five tries in all. Messages are sent with `TTL`, `Urgency: high` (so a sleeping phone is woken for them at once) and a `Topic` from the tag, so a newer one replaces an older one still queued. On the device a newer one replaces an older one still in the tray by its tag, and buzzes again (`renotify`), unless a window of the app is focused.
- The notification log keeps the last 200 lines in the core: each message tried (when, kind, device id and label, try number, the push service's host name, its status or the error in a few words, how long it took, when the next try is) and each decision not to send (looking, with the device that was in use by its session's label, such as "Not sent: Showby was open and in use on Chrome on Linux"; inside the gap; nothing left to say; no devices; off). `pushLog` reads it with `admin`, and `showby notify log` prints it. It holds no endpoint beyond the host name and no keys.
- `showby notify` lists, after the devices, the devices in use right now (`listPushDevices` returns them as `looking`, from the host).
- For testing on one machine, a host given `SHOWBY_PUSH_TEST_TARGET` (an `http://127.0.0.1:<port>` address) sends every push there instead of to the device's push service. Only the hosts read it; no operation can set it. Likewise `SHOWBY_TEST_BEAT_SECONDS` and `SHOWBY_TEST_IDLE_SECONDS` shorten the host's presence limits, and a page built with `VITE_SHOWBY_BEAT_MS` and `VITE_SHOWBY_IDLE_MS` shortens its own.

### Plugins and themes

- A plugin is a manifest (`showby.json`) plus files, uploaded into the record like any other bytes and served from `/plugins/<id>/`. This is the same on both hosts, because no host loads plugin code into the server.
- A plugin's manifest declares its kinds and their prices as data, so the core can price a file without running the plugin.
- The page loads a plugin's module and hands it a DOM element and a context (`packages/plugin`). If loading or mounting fails, the page shows the built-in view of the file and the queue carries on.
- Anything that would run on the server is an outside program instead: it follows `events` and calls operations with a token.
- A theme is a named set of CSS custom properties. It cannot change layout. The tokens it may set are one list, `THEME_TOKENS` in `packages/protocol`, with each token's kind and built-in values; `putTheme` refuses a new theme naming any other token or a value of the wrong kind, and a test holds the list to the built-in themes in `packages/web/src/styles.css`. Themes stored before that check stay readable.

## The command line

```
showby serve [--port 4747] [--host 127.0.0.1] [--remote] [--data DIR]
showby ask "<question>" [<file>...] [--project P] [--lane L] [--thing T] [--after ID]
           [--choice LABEL]... [--options] [--label LABEL]... [--note TEXT] [--quick]
           [--wake COMMAND | --no-wake] [--wait] [--json]
showby fyi "<line>" [<file>...] [--project P] [--lane L] [--thing T] [--after ID] [--label LABEL]... [--json]
                                                tell the person something in one line, with nothing to answer
showby try [--project P] [--lane L] [--wait] [--json]
                                                a first ask with three sample pictures as A, B, C;
                                                asking again replaces it (thing "showby-try")
showby answers [--project P] [--lane L] [--peek] [--json]   print undelivered letters, then ack them
showby wait [--ask ID] [--project P] [--lane L] [--timeout SECONDS] [--json]
showby withdraw <id>
showby status [--project P] [--lane L] [--json]
showby show <id> [--json]
showby files <id> [--out DIR] [--force] [--json]
                                                save an ask's files exactly as they were sent;
                                                refuses to replace a different file in DIR without --force
showby held [--json]                            the held lane patterns and the held asks
showby release <id> [--question TEXT]
showby return <id> --reason TEXT
showby projects [--json]                        each project, its counts, paused or focused
showby project icon <file> [--project P] [--person] | project icon --clear [--project P]
                                                give the project an icon, or (the person) remove it
showby pause <project> | resume <project>
showby focus <project> | focus --off
showby hold <project>/<lane pattern> [--wake COMMAND]
                                                hold new asks from matching lanes, and wake the holder
showby unhold <project>/<lane pattern>
showby settings [--json]                        print every setting
showby settings set <key> <value>               windowSeconds, laneLimit, quickLimit, notNowMinutes,
                                                price.clipExtra, price.soundExtra,
                                                price.picture, price.page, price.unknown
showby notify [--json]                          notification settings and devices
showby notify on|off | gap <minutes> | test     test sends to every device
showby notify held on|off                       whether held asks notify
showby notify log [--json]                      the last 200 notifications, and why any was not sent
showby wake [--json] | wake set "<command>" [--project P] [--lane L] | wake clear [--project P] [--lane L]
                                                the wake an ask carries when it names none
showby waker [--once]
showby login <url> [--token T]                  remember a remote Showby
showby signin [--label NAME] [--scope S]... [--admin] [--no-qr]
                                                a link, its QR code and a short code that sign in
                                                another device once, within 10 minutes
showby devices [--json] | revoke <id> | remove-passkey <id>
showby token new <name> --scope S... [--project PATTERN] [--lane PATTERN] | list | revoke <id>
showby plugin add <dir> [--enable] | list | enable <id> | disable <id> | remove <id>
showby theme tokens [--json]                    every theme token, what it colours, its built-in values
showby theme new <id> --scheme light|dark [--name N] [<file> | -]
                                                a complete theme file at the built-in values
showby theme check <file> | add <file> | use <id> | preview <id|file> | list | show <id> | remove <id>
showby backdrop set <file> [--scheme dark|light|both] [--fit cover|contain] [--anchor A]
                [--pixels crisp|smooth|auto] [--scrim 0..1] | show | clear [--scheme S]
                                                the empty queue's picture; it only appears when nothing waits
showby open                                     open the page in a browser
```

- `--options` makes each file a choice, labelled A, B, C or by `--label`.
- `ask` warns on stderr when the question is over 140 characters, and when it offers no choices, since the person must then type.
- Commands that name an ask by id (`show`, `files`, `withdraw`, `release`, `return`, `wait --ask`) accept `--project` and `--lane` and ignore them, as they do `SHOWBY_PROJECT` and `SHOWBY_LANE`: the id already says where the ask is. (`wait --ask` with a token that lacks `watch` cannot look the ask up, so it waits where the flags and the checkout say.)
- `wait --ask` follows a replaced ask to the ask that replaced it, and says so on stderr. It exits 2 at once for an ask that does not exist, was withdrawn, is an fyi, or was answered or returned and its answer already read (`show` prints it).
- `token new` warns on stderr when `--project` or `--lane` comes with a scope other than `ask`: the limits hold only for asking, withdrawing and reading answers.
- `ask` and `fyi` refuse a clip whose video browsers cannot play, before anything is uploaded, with exit 2 and the ffmpeg command that fixes it. The codec comes from the container's header (an MP4's `stsd` sample entry, a Matroska CodecID), read by the core's probe: H.264, VP8, VP9 and AV1 go through; MPEG-4 Part 2 (what a plain `ffmpeg out.mp4` gives without libx264), HEVC, ProRes, Motion JPEG, MPEG-2 and Theora do not. HEVC is refused because Chrome plays it only where the device decodes it in hardware. A clip whose codec cannot be read or is not known goes through.
- They refuse a PNG whose every pixel has alpha 0 the same way, with the command that drops the alpha channel: a game screenshot can keep an unused framebuffer alpha and show nothing. The command line decodes the pixels with zlib (`apps/cli/src/png.ts`) as far as the first visible one, for grey or colour with alpha at 8 or 16 bits, and a palette whose every entry is transparent. An interlaced or unusual PNG, or one over 40 million pixels, is not judged.
- A check that the server answers gives up after 10 seconds, so something that takes the connection and never answers is an error, not a hang. Uploads and `wait` have no such limit.
- `showby serve --remote` without `--host` still listens only on 127.0.0.1, and says so on stderr.
- `status` needs the `watch` scope as well as `ask`; with an ask-only token it says so and counts the unread answers. `hold`, `unhold`, `settings set`, `notify on|off|held|gap` and `notify log` need `admin`.
- `theme add` and `theme check` refuse what cannot work with exit 2 and warn about contrast below WCAG's 4.5:1 for text and 3:1 for marks; `theme add`, `use` and `remove` need `admin`. The guide for agents is [themes.md](themes.md), served as `/themes.md`.
- `plugin add` installs a plugin turned off and prints the command that turns it on; `--enable` does both.
- The server comes from `SHOWBY_URL`, then the saved login, then `http://127.0.0.1:4747`. The token comes from `SHOWBY_TOKEN`, then the saved login.
- The project comes from `--project`, then `SHOWBY_PROJECT`, then the main repository's folder name inside a git checkout, then the current folder's name. In a linked worktree that is the repository the worktree belongs to, found as `git rev-parse --git-common-dir` finds it (the worktree's `commondir` file), not the worktree's own folder. A submodule is a project of its own.
- The lane comes from `--lane`, then `SHOWBY_LANE`, then the branch inside a git checkout, then `main`.
- Every command prints the pair as `<project>/<lane>`. `pause`, `resume` and `focus` need `answer`; `projects` needs `watch`.
- With a local server (an `http://127.0.0.1` or `http://localhost` address and no token, which is the default) and nothing listening, a command starts `showby serve` on that port in the background first, so asking works with nothing running.
- Exit codes: 0 done, 1 error, 2 refused (the message says why), 3 timed out.
- State lives in `SHOWBY_HOME`, or the platform's data directory: `~/.local/share/showby`, `~/Library/Application Support/showby`, `%LOCALAPPDATA%\showby`.

## The look of the page

The page is a viewing room. Its job is to let someone judge a picture, a clip or a sound without the tool getting in the way.

- **Neutral surround.** Greys with no tint, as in a grading suite, so the page never colours the judgement of a take. The default dark theme is `room`; the light one is `paper`.
- **The take at full size.** Chrome is thin and sits at the edges. Nothing overlaps the media.
- **One accent, for keys.** Colour marks what the keyboard does next: the choice keys, focus, the transport. It is not decoration.
- **The keys that answer, shown as keys.** The keys that answer (the choices, `0`, `/`, not now, and `Space` beside play) are always drawn beside what they do, because every answer can be given by keyboard alone. Every other action keeps its key and is listed in the keys sheet that `?` opens, built from the same keyboard map, so it cannot drift from the real keys. A touch device (`pointer: coarse`) shows no key caps: they mean nothing to a thumb.
- **Numbers in a mono face.** Ids, prices and times line up, and so do names that identify, such as `<project>/<lane>`. Projects get no colour of their own; they are told apart by name.

- **Quiet scrollbars.** Every scrollbar is thin, in the theme's dim grey, over no track. A page take runs in its own origin, out of the page's reach, so when its frame asks for it the server appends one zero-specificity style (`FRAME_STYLE` in `packages/server`) giving it thin grey scrollbars that sit on a light page or a dark one; any scrollbar the take styles itself wins. A download, a range and the stored bytes are never changed.

Avoid glows, gradient wordmarks, glass cards and pill chips.

**Decoration only where nothing is judged.** The page is a viewing room: nothing may colour the judgement of a take. So decoration is allowed only where nothing is being judged: the person's backdrop appears only when the window is empty, and the moment an ask is in front the room is neutral again, with no backdrop behind, around or near a take, in the full-size view, in the second look or in the record.

- The empty queue fills the area where a take would be with the backdrop for the page's scheme (the light scheme falls back to the dark picture), edge to edge, and puts the headline and its line at the bottom left over a plain bottom-up scrim of the theme's `stage` colour. Beside it (under it, on a phone, scrolling up over the picture) are the asks put back, the count held for a second look and the last eight answers. Whether to draw it at all is one pure decision, `emptyRoom` in `packages/web/src/lib/empty.ts`.
- The scrim is worked out on the page from the picture as it lands under the words: the least strength at which the words reach 4.5:1 over every sampled spot, plus a margin, never under 0.25; before the picture is read, the strength that works over white and black alike (`scrimNeeded`, `safeScrim` in `packages/protocol`). The person may set their own; below what this picture needs, Settings says so with the ratio.
- A picture at most 800 pixels on its long side, shown at two device pixels or more per pixel, is drawn with crisp pixels unless the person says otherwise (`pixelsDefault`).
- When a pause or a focus empties the window, the page says so in its own words with the way out; the person's words never replace that.

On a phone (a touch screen whose short side is under 600 px, or any window under 768 px wide) the page uses the deck layout instead of the desk. The take runs full width at its own shape, and every answer is a row at least 52 px tall at the bottom, under the thumb. There is no top bar: a menu button opens a sheet from the bottom with the counts, the projects and the places. Notices and the focus sit in a slim line above the take.

On the desk, a rail down the left edge holds the places (the queue, the second look, the FYI list, the record, plugin pages and settings) with their counts, so moving around is one click. It shows icons, with names from 1536 px wide (`deskRail`). The menu button at its top, or `-`, opens a sheet from the right with the counts, what is in front and the projects. The deck's menu and the rail list the same places, from `usePlaces`.

### Playback

One transport per ask plays every file with a clock in step: the transport bar and its keys drive it, and each clip and sound joins it.

- **A sound plays untouched.** While playing, the transport's time is the time of the file the person hears (the one in focus), so nothing seeks it or changes its rate to follow a clock. A browser time-stretches a sound whose rate changes, and that crackles. The playhead waits until the sound starts, then shows where it is.
- **The others follow it.** A file nobody hears is left to play on, some tens of milliseconds out of step, and is seeked back only when it falls more than 300 ms behind or ahead, as after a stall. Changing focus changes which file leads.
- **Its own clock only without one.** When no file can tell its time (a plugin's viewer may not), or the files that can have ended, the transport keeps time by the wall clock, carrying on from where they were.

### Motion

Motion is there to confirm a press, show where something came from, and keep a change from jarring. It is never decoration on the take.

- **The take never moves.** The next take, flipping files, holding to compare, the playhead and the frames change at once: a crossfade would blend two takes, and telling them apart is the judgement. The one exception is the quick page, where a finger drags the card and lets it fly off (`--motion-slow`) or spring back; its keys still change the card at once.
- **The keyboard path is instant.** Choice keys, moving along the window, `-`, `?`, Enter and Esc are pressed hundreds of times a day, so what they open, close or bring is there at once. Many changes move only when a pointer or a finger made them. One mechanism decides it: `lib/motion.ts` notes the last input (a key, a pointer, a touch; a click no pointer made, as from a screen reader or a switch, counts as a key) and `useChangedBy` reads it at the moment of a change. Whatever the keyboard opens carries `data-instant`.
- **The answers hold still.** Opening or leaving the line on the desk moves no answer: the keys for the line take the place of "? all keys" at the foot of the column, at the same height.
- **Nothing loops while a take is on screen.** No spinner, pulse, rolling number or zoom inertia. Waiting words appear only after 300 ms, and a stalled clip says "buffering" in words.
- **Tokens.** Three durations (`--motion-fast` 120 ms, `--motion-base` 160 ms, `--motion-slow` 240 ms) and two curves (`--ease-out`, `--ease-drawer`), in `styles.css` beside the theme tokens. Themes cannot change them. Exits take the next duration down. Only `transform` and `opacity` move, a fold's height excepted, and always as CSS transitions (or WAAPI where a measured rectangle is needed), so a change halfway reverses from where it is. No motion holds up input: the next key or tap is taken while anything still moves.
- **Reduced motion.** Under `prefers-reduced-motion: reduce` nothing moves or scales; what is left is a short fade, or nothing.
