import { DESCRIPTION_MAX_CHARS, FYI_MAX_CHARS, ShowbyError } from "@showby/protocol";
import { EXIT, Exit, line, type Context } from "./context.ts";
import { describeError, exitCodeFor } from "./session.ts";
import { ask, fyi } from "./commands/ask.ts";
import { answers, wait } from "./commands/letters.ts";
import { files, held, release, returnAsk, show, status, withdraw } from "./commands/asks.ts";
import { plugin, token } from "./commands/admin.ts";
import { theme, THEME_HELP } from "./commands/theme.ts";
import { hold, notify, settings, unhold } from "./commands/settings.ts";
import { login, open, serve, VERSION, waker } from "./commands/local.ts";
import { focus, pause, projects, resume } from "./commands/projects.ts";
import { devices, signin } from "./commands/devices.ts";
import { tryCommand } from "./commands/try.ts";
import { ICON_ADVICE, projectCommand } from "./commands/icon.ts";
import { backdrop, BACKDROP_HELP } from "./commands/backdrop.ts";
import { wake } from "./commands/wake.ts";
import { fame, FAME_DETAILS, FAME_USAGE } from "./commands/fame.ts";
import { MAP_DETAILS, MAP_HELP, MAP_USAGE, mapCommand } from "./commands/map.ts";
import { snooze, unsnooze } from "./commands/snooze.ts";
import { FOR_FORMS, UNTIL_FORMS } from "./when.ts";

interface Command {
  usage: string;
  about: string;
  /** Lines before the usage: what to do first. */
  lead?: string;
  /** Extra lines under the usage. */
  details?: string;
  run(argv: string[], ctx: Context): Promise<number>;
}

const COMMANDS: Record<string, Command> = {
  serve: {
    usage: "showby serve [--port 4747] [--host 127.0.0.1] [--remote] [--data DIR]",
    about: "run Showby on this machine, with a waker in the same process",
    details: `--remote requires a token on every request; the person's token comes from SHOWBY_PERSON_TOKEN.
SHOWBY_PUSH_CONTACT, if set, is the mailto: or https: contact push services see for notifications.
--host is the address to listen on, 127.0.0.1 unless given. Without --remote it must be loopback.
With --remote, other machines reach it only if --host is this machine's Tailscale or LAN
address, or if tailscale serve forwards to it.
--data defaults to the data folder in the state directory.`,
    run: serve,
  },
  ask: {
    usage:
      'showby ask "<question>" [<file>...] [--project P] [--lane L] [--thing T] [--after ID]\n           [--choice LABEL]... [--options] [--label LABEL]... [--about TEXT]... [--note TEXT]\n           [--multi] [--quick] [--again] [--snooze-until TIME | --snooze-for WHILE]\n           [--wake COMMAND | --no-wake] [--wait] [--json]',
    about: "show the person files and ask one question about them",
    details: `A page is an .html file, which takes along what it loads from beside it (pictures, styles,
scripts, clips, data), or a folder with an index.html, taken whole. Leave the files as files:
one packed into the page keeps the person waiting for all of it.

--project P      the project; see the end of showby --help for where it comes from otherwise
--lane L         the lane within the project
--thing T        names what this is about; asking again with the same thing replaces the earlier ask
--after ID       replace that exact earlier ask
--options        make each file a choice, labelled A, B, C… or by --label in order
--label LABEL    a label per file, in order
--choice LABEL   add a named choice not tied to a file (repeatable). Never "None": the
                 person can always press "None of these".
--about TEXT     what picking the option just before it means, shown under its label: put it
                 right after a --choice, or after a file or its --label with --options.
                 One short line, at most ${DESCRIPTION_MAX_CHARS} characters. Each option's meaning goes here.
--multi          let the person pick any number of the choices, for "which of these apply".
                 Needs two choices or more (--choice or --options); not with --quick. For one
                 decision leave it out. A limit, such as "pick up to two", goes in the question.
                 The answer names every pick: chose "Islands", "Rivers".
--note TEXT      the context the options share and what the answer decides. Do not describe
                 the options one by one in the note ("A: …, B: …"); give each its --about.
                 Markdown works: lists, **bold**, code, links, tables. Line breaks are kept.
--quick          a gut check, decided at a glance on the person's quick page: a question of
                 at most 100 characters, no note, no file or one picture, or a clip or sound
                 of at most 15 s (no pages), and two --choice in your own words, the first
                 meaning yes (Yes and No when none). --thing, --after and --wake work as usual.
                 A lane may have 100 unanswered quick asks, apart from its ordinary ones.
                 Quick is for one standalone yes-or-no gut check. To compare alternatives, send
                 one ask with each as an option (--options and --about), never a run of quick
                 asks: a quick ask in a lane where one from the last 10 minutes names the same
                 --thing or asks a question of the same shape is refused.
--again          ask even though it repeats a recent ask. Without it, an ask that shows a file
                 already in an ask of the project still waiting, or answered or made in the last
                 hour, is refused: never send the same files twice; replace with --after ID.
--snooze-until TIME, --snooze-for WHILE
                 make the ask already put back, as showby snooze does: it waits out of the
                 queue until then and comes back by itself. For a lane the person cannot judge
                 yet, such as sounds until 18:30. TIME and WHILE as for showby snooze.
--wake COMMAND   run COMMAND on this machine when the answer arrives; it is never sent to the
                 server. Without it, the ask takes SHOWBY_WAKE, then in a T3 Code thread that
                 thread, then the default from showby wake, if any.
                 The command sees SHOWBY_ASK, SHOWBY_ASKS (a line per ask), SHOWBY_PROJECT,
                 SHOWBY_LANE, SHOWBY_URL, SHOWBY_CHOICE (the chosen label, with --multi each
                 pick's on a line of its own, or empty), SHOWBY_NOTE (the words) and
                 SHOWBY_LETTER (JSON).
                 Answers close together to one session run the same command once, for all.
                 A wake that is one whole t3 thread send <id> <message>, as the one Showby
                 builds in a thread, rings that thread once while it has anything unread, and at
                 most once more every 15 minutes when something new arrives, and that thread
                 reads the answer. Any other command runs for every batch.
--no-wake        ask without the default wake
--wait           then wait for the answer, like: showby wait --ask <id>
A silent sound (nothing louder than -60 dB) is refused: render it again and play it.
Files are needed unless the ask names its choices: a decision in words, such as
  showby ask "Ship it today?" --choice Yes --choice No
Options described, each under its own label:
  showby ask "Which empty home on the phone?" band.png lists.png --options \\
    --label "Picture band" --about "The picture shrinks to a band; the lists sit below it" \\
    --label "Lists first" --about "One slim strip of words; the lists take the rest" \\
    --note "The home page when nothing is waiting. The pick becomes the default."
Before an ask the person judges by eye, read the hall of fame, asks they marked as models:
showby fame
To report something with nothing to answer, use showby fyi instead.
Exits 2 when refused, such as when the lane already has its limit of asks.`,
    run: ask,
  },
  fyi: {
    usage:
      'showby fyi "<line>" [<file>...] [--project P] [--lane L] [--thing T] [--after ID]\n           [--label LABEL]... [--json]',
    about: "tell the person what happened, in one line, with nothing to answer",
    details: `An fyi is a heads-up: the person sees it in the FYI list and glances at it. It never enters
the queue, nothing comes back, and it does not count against the lane's limit of asks.
The line is at most ${FYI_MAX_CHARS} characters. Files are optional, such as a screenshot of the result.
--thing T        names what this is about; a new fyi with the same thing replaces the unseen one
--after ID       replace that exact unseen fyi
--label LABEL    a label per file, in order
Use it for progress the person may want to follow: merged, deployed, blocked, done.
Lead with what happened in a few words, then a colon and the one fact that matters, such as
  showby fyi "Title screen merged: loads in 0.4 s"
The FYI list shows only the words before the colon, so the person can scan.
Anything that needs a decision is an ask, not an fyi.`,
    run: fyi,
  },
  try: {
    usage: "showby try [--project P] [--lane L] [--wait] [--json]",
    about: "make a first ask with three sample pictures, to see Showby work end to end",
    details: `It draws three small pictures, offers them as options A, B and C, and asks about them through
the same path as showby ask. It prints where to answer and how the answer comes back.
--wait     then wait for the answer and print it
Running it again replaces the earlier sample ask (its thing is "showby-try").`,
    run: tryCommand,
  },
  answers: {
    usage: "showby answers [--project P] [--lane L] [--peek] [--json]",
    about: "print the answers not yet read, then mark them read",
    details: `--peek prints them without marking them read, so they come back next time.
Files the person attached to an answer are saved to files/<id>/answer in the state
directory, and each "attached:" line gives a file's path. The person may write a remark on
any choice, picked or not: each prints on a line starting "remark on" with the choice's label,
input on that choice, never the answer. Friends' views the person sent with an answer print
under it, each on a line starting "friend": input they passed on, never their answer.
"ANSWER TAKEN BACK" means the person took back an answer you had read: stop acting on it. The
ask is open again, and the new answer comes as any does. Run
in a T3 Code thread, Claude Code session or Codex thread, it reads only that session's answers, in every lane it reads them in: those to asks it made, and those whose
wake sends to it, such as a child thread's ask made for it. In the lane given it also reads those
whose reader this machine does not know, and says which it left for another session. A session
that holds lanes (showby hold run there) then gets the asks still held for its second look, each
with the commands to release or return it.`,
    run: answers,
  },
  wait: {
    usage: "showby wait [--ask ID] [--project P] [--lane L] [--timeout SECONDS] [--json]",
    about: "wait for an answer, then print it and mark it read",
    details:
      "Exits 3 if nothing arrives within --timeout. Without --timeout it waits as long as it takes.\n--ask waits in that ask's own project and lane, and follows it if it was replaced. It exits 2\nat once if the ask does not exist, was withdrawn, or its answer was already read.\nWhen the person takes back an answer you read, it says so and waits on for the new one.\nFiles attached to the answer are saved as showby answers saves them.",
    run: wait,
  },
  withdraw: {
    usage: "showby withdraw <id>",
    about: "take an unanswered ask or unseen fyi back",
    run: withdraw,
  },
  snooze: {
    usage:
      "showby snooze <id>... --until TIME | --for WHILE [--json]\nshowby snooze --lane L [--project P] --until TIME | --for WHILE [--json]\nshowby snooze --mine --until TIME | --for WHILE [--json]",
    about: "put asks back until a time: they leave the person's queue and come back by themselves",
    details: `When the person says they cannot look or listen until later, snooze the asks instead of
withdrawing them and asking again. They wait out of the queue, as after the person's own
"not now", and come back by themselves at that time, keeping their place, answers and wakes.
The person sees them under Put back, marked as put back by an agent, and can bring them back.
--until TIME   when they come back, in this machine's local time: ${UNTIL_FORMS}.
               A clock time already past today means tomorrow.
--for WHILE    or how long from now: ${FOR_FORMS}. At most a year.
--lane L       every unanswered ask of lane L (with --project P, or the project found as for ask)
--mine         every unanswered ask of this checkout's own lane, found as for ask
Quick asks and held asks are put back too. An ask the person put back for longer stays theirs.
To ask something new while the lane is quiet: showby ask ... --snooze-until TIME
Bring them back sooner with showby unsnooze. Exits 2 when nothing was put back.`,
    run: snooze,
  },
  unsnooze: {
    usage:
      "showby unsnooze <id>... [--json]\nshowby unsnooze --lane L [--project P] [--json]\nshowby unsnooze --mine [--json]",
    about: "bring back now the asks an agent put back with showby snooze",
    details: `They join the back of the queue at once. An ask the person put back themselves stays put
back: only the person brings it back early. Exits 2 when nothing was brought back.`,
    run: unsnooze,
  },
  status: {
    usage: "showby status [--project P] [--lane L] [--json]",
    about: "list the lane's unanswered asks and where they stand",
    details: 'With a token, this needs the "watch" scope as well as "ask".',
    run: status,
  },
  show: { usage: "showby show <id> [--json]", about: "show one ask and its history", run: show },
  files: {
    usage: "showby files <id> [--out DIR] [--force] [--json]",
    about: "save an ask's files exactly as they were sent, to open them",
    details: `Each file keeps its name, with its index in front when names match ignoring case.
Files the person attached to the answer go in answer/ inside the same folder.
--out DIR    where to save them; by default files/<id> in the state directory
--force      replace existing files. Without it, different bytes at a destination cause
             a refusal (exit 2). Files with the same bytes are left in place.
Use it to look at what the person was shown, not whatever now has the same name on disk.`,
    run: files,
  },
  fame: {
    usage: FAME_USAGE,
    about: "the hall of fame: asks the person marked as models; read one before an ask like it",
    details: FAME_DETAILS,
    run: fame,
  },
  map: {
    lead: MAP_HELP,
    usage: MAP_USAGE,
    about: "read and edit a map: a shared canvas of notes, pictures and clips the person sees",
    details: MAP_DETAILS,
    run: mapCommand,
  },
  projects: {
    usage: "showby projects [--json]",
    about: "list the projects with their asks, and which is paused or has the focus",
    details: "A project starts with its first ask; there is nothing to set up.",
    run: projects,
  },
  project: {
    usage:
      "showby project icon <file> [--project P] [--person] [--json]\nshowby project icon --clear [--project P] [--json]",
    about: "give a project the icon the person sees wherever it is named, or remove it",
    details: [
      ...ICON_ADVICE,
      "--project P   the project, found as showby ask finds it otherwise",
      '--person      set it as the person\'s choice, which agents may not replace; needs "answer"',
      '--clear       remove the icon; the person does this, so it needs the "answer" scope',
    ].join("\n"),
    run: projectCommand,
  },
  pause: {
    usage: "showby pause <project>",
    about: "keep a project's asks out of the queue until it is resumed",
    details: `Its agents can still ask, and answers already given still reach them.
Pausing the project that has the focus lifts the focus. Needs the "answer" scope.`,
    run: pause,
  },
  resume: {
    usage: "showby resume <project>",
    about: "let a paused project's asks back into the queue",
    details: "They rejoin the line where their age puts them.",
    run: resume,
  },
  focus: {
    usage: "showby focus <project>\nshowby focus --off",
    about: "let only one project's asks into the queue, or lift the focus",
    details: `Focusing a paused project resumes it. Asks from the other projects wait, and answers
already given still reach them. Needs the "answer" scope.`,
    run: focus,
  },
  held: {
    usage: "showby held [--json]",
    about: "list the held lane patterns and the asks waiting for a second look",
    run: held,
  },
  release: {
    usage: "showby release <id> [--question TEXT]",
    about: "release a held ask into the queue, optionally rewording its question",
    run: release,
  },
  return: {
    usage: "showby return <id> --reason TEXT",
    about: "send a held ask back to its lane with a reason",
    run: returnAsk,
  },
  hold: {
    usage: "showby hold <project>/<lane pattern> [--wake COMMAND | --no-wake]",
    about: "hold new asks from matching lanes for a second look",
    details: `A pattern is matched against <project>/<lane>, and * matches anything: "intern/*" holds every lane
of the project intern, and "game/art*" some lanes of game. Quote it so the shell leaves the * alone.
--wake runs COMMAND on this machine once for each ask the pattern holds, so the holder knows to
release or return it. It sees the variables of an ask's wake, with SHOWBY_HELD set to the pattern
and no SHOWBY_LETTER. Run it on a pattern already held to add or change its wake. Run in a
T3 Code thread without --wake, it rings that thread as the thread's own asks do: once while it
has anything unread, and showby answers there lists the asks still held. --no-wake keeps no wake.`,
    run: hold,
  },
  unhold: {
    usage: "showby unhold <project>/<lane pattern>",
    about: "stop holding a lane pattern; asks already held stay held",
    run: unhold,
  },
  settings: {
    usage: "showby settings [--json]\nshowby settings set <key> <value>",
    about: "print the settings, or change one of the numbers",
    details: `Keys: laneLimit and quickLimit, the unanswered asks and quick asks one lane may have, and
notNowMinutes, how long the first "not now" puts an ask back.
Held lanes change with "showby hold" and "showby unhold"; themes with "showby theme use".`,
    run: settings,
  },
  notify: {
    usage:
      "showby notify [--json]\nshowby notify on|off\nshowby notify held on|off\nshowby notify gap <minutes>\nshowby notify test\nshowby notify log [--json]",
    about: "print or change push notifications, and send a test to every device",
    details: `Devices turn notifications on from the page. One notification says asks are waiting, another
tells reviewers about held asks, and a third says a friend gave their view on an ask you shared;
none comes while the page is open.
gap is the least time between two of one kind. "on", "off" and "gap" need the "admin" scope.
log shows the last 200 notifications sent or tried, and why any was not sent; it needs "admin".`,
    run: notify,
  },
  wake: {
    usage:
      'showby wake [--json]\nshowby wake set "<command>" [--project P] [--lane L]\nshowby wake clear [--project P] [--lane L]',
    about: "the wake an ask carries when it names none, per project or lane",
    details: `set makes asks from the project, or with --lane from that one lane, carry the command
as if they said --wake. The project comes from --project, SHOWBY_PROJECT or the checkout; the lane
only from --lane. An ask takes --wake first, then SHOWBY_WAKE, then the T3 Code thread it was made
in, then its lane's default, then its project's; --no-wake skips them all. So a default applies
only to asks made outside a T3 Code thread (a script, a terminal). Defaults stay on this machine,
in default-wakes.json.`,
    run: wake,
  },
  waker: {
    usage: "showby waker [--once]",
    about: "run stored wake commands when their answers arrive",
    details:
      "--once checks every stored wake once. It exits 1 if an inbox check fails or a wake runs out of tries.",
    run: waker,
  },
  login: {
    usage: "showby login <url> [--token T]",
    about: "remember a remote Showby and its token",
    run: login,
  },
  signin: {
    usage: "showby signin [--label NAME] [--scope S]... [--admin] [--no-qr] [--json]",
    about: "sign in another device, such as a phone, with a link, a picture or a short code",
    details: `Prints a link, its QR code and a short code. Each works once, for 10 minutes.
The device gets your scopes without ask and without admin, unless --scope names others you hold.
--admin adds admin, which lets it make tokens, install plugins and sign other devices out;
a phone rarely needs it, and a stolen phone is worse with it.
--label names the device; it can also name itself when it signs in.`,
    run: signin,
  },
  devices: {
    usage:
      "showby devices [--json]\nshowby devices revoke <id>\nshowby devices remove-passkey <id>",
    about: "list signed-in devices and passkeys, and sign a device out",
    details:
      'Listing needs the "admin" scope. Removing a passkey signs out every device that used it.',
    run: devices,
  },
  token: {
    usage:
      "showby token new <name> --scope S... [--project PATTERN] [--lane PATTERN] [--json]\nshowby token list [--json]\nshowby token revoke <id>",
    about: "make, list and revoke tokens",
    details: `Scopes: ask (ask, read and wait for answers, withdraw, snooze), review (held asks), answer (the queue),
watch (read every project's asks and the settings; needed by status and to clear stale wakes),
admin (settings, tokens, plugins, themes). An agent usually gets --scope ask --project NAME.
--project limits asking, answers and withdrawing to projects matching PATTERN (* matches anything).
--lane limits them to lanes, within the project, matching PATTERN.
The limits do nothing for review, answer, watch and admin: those reach every project.`,
    run: token,
  },
  plugin: {
    usage:
      "showby plugin add <dir> [--enable]\nshowby plugin list [--json]\nshowby plugin enable <id>\nshowby plugin disable <id>\nshowby plugin remove <id>",
    about: "install and manage plugins",
    details:
      "add reads <dir>/showby.json and uploads every other file in the folder. A plugin is installed\nturned off, because its module runs in the page with your access; --enable turns it on as well.",
    run: plugin,
  },
  theme: {
    lead: THEME_HELP,
    usage: `showby theme new <id> --scheme light|dark [--name NAME] [<file> | -]
showby theme tokens [--json]
showby theme check <file> [--scheme light|dark]
showby theme add <file> [--scheme light|dark] [--json]
showby theme use <id>
showby theme preview <id | file> [--out FILE | --out -]
showby theme list [--json]
showby theme show <id> [--json]
showby theme remove <id>`,
    about: "give the page a new look: make, check, add and choose themes",
    details: `tokens   every token, what it colours, its kind, and its value in room (dark) and paper (light)
new      writes <id>.json with every token at the built-in value for the scheme, ready to edit
check    validates a file without adding it, and warns about text that would be hard to read
add      refuses a token that does not exist or a value of the wrong kind (exit 2); else adds it
use      switches the page to the theme for its scheme, at once
preview  writes a page showing the theme, to ask the person about
remove   deletes a theme; if it was in use, its scheme goes back to the built-in theme
A file is JSON as new writes it, or CSS custom properties under :root (the file name gives the id,
and --scheme is required).`,
    run: theme,
  },
  backdrop: {
    lead: BACKDROP_HELP,
    usage: `showby backdrop set <file> [--scheme dark|light|both] [--fit cover|contain] [--anchor A]
                    [--pixels crisp|smooth|auto] [--scrim 0..1] [--json]
showby backdrop show [--json]
showby backdrop clear [--scheme dark|light|both] [--json]`,
    about:
      "give the empty queue a picture of the person's choosing; it only appears when nothing waits",
    details: `set      a PNG, JPEG, WebP, AVIF or GIF of at most 8 MB, its type read from its bytes. Without
         a file, changes the options of the current picture.
--scheme both (the default) uses one picture in the dark and the light scheme; light or dark
         sets that scheme's own. With only the dark one set, the light scheme uses it too.
--fit    cover (the default) fills the area and crops; contain shows the whole picture.
--anchor where it is held when cropped: center (the default), top, bottom, left, right,
         top-left, top-right, bottom-left or bottom-right.
--pixels crisp for pixel art, smooth for photographs; auto (the default) decides from the
         picture's size and the area it fills.
--scrim  how strongly the room's colour is laid under the words, from 0 to 1. Leave it out and
         the page works it out from the picture, so the words read at 4.5:1.
show     what is set, for each scheme, and the words.
clear    removes the picture. Nothing is deleted: old pictures stay in the record.
The words themselves are changed on the page: Settings, Empty queue.`,
    run: backdrop,
  },
  open: { usage: "showby open", about: "open the page in a browser", run: open },
};

function programHelp(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  const rows = Object.entries(COMMANDS).map(
    ([name, command]) => `  ${name.padEnd(width)}  ${command.about}`,
  );
  return [
    `showby ${VERSION}: one queue where agents show a person what they made and ask about it.`,
    "",
    "Usage: showby <command> [options]",
    "",
    "Commands:",
    ...rows,
    "",
    'Run "showby <command> --help" for a command\'s options.',
    "",
    "The server comes from SHOWBY_URL, then the saved login, then http://127.0.0.1:4747.",
    "The token comes from SHOWBY_TOKEN, then the saved login.",
    "The project comes from --project, then SHOWBY_PROJECT, then the repository's folder inside a git",
    "checkout (for a linked worktree, the repository it belongs to), then the current folder's name.",
    "The lane comes from --lane, then SHOWBY_LANE, then the branch inside a git checkout, then main.",
    "State lives in SHOWBY_HOME, or the platform's data directory.",
    "Exit codes: 0 done, 1 error, 2 refused, 3 timed out.",
  ].join("\n");
}

function commandHelp(name: string, command: Command): string {
  const about = command.about.charAt(0).toUpperCase() + command.about.slice(1);
  const usage = command.usage
    .split("\n")
    .map((each) => `  ${each}`)
    .join("\n");
  const parts = [`${about}.`, ""];
  if (command.lead) parts.push(command.lead, "");
  parts.push("Usage:", usage);
  if (command.details) parts.push("", command.details);
  return parts.join("\n");
}

export async function run(argv: string[], ctx: Context): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h" || name === "help") {
    const topic = name === "help" ? rest[0] : undefined;
    const command = topic ? COMMANDS[topic] : undefined;
    line(ctx.stdout, command && topic ? commandHelp(topic, command) : programHelp());
    return name ? EXIT.done : EXIT.error;
  }
  if (name === "--version" || name === "-v") {
    line(ctx.stdout, VERSION);
    return EXIT.done;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    line(ctx.stderr, `"${name}" is not a showby command. Run "showby --help" to see them.`);
    return EXIT.error;
  }
  for (const arg of rest) {
    if (arg === "--") break;
    if (arg === "--help" || arg === "-h") {
      line(ctx.stdout, commandHelp(name, command));
      return EXIT.done;
    }
  }
  try {
    return await command.run(rest, ctx);
  } catch (error) {
    if (error instanceof Exit) {
      line(ctx.stderr, error.message);
      return error.code;
    }
    if (error instanceof ShowbyError) {
      line(ctx.stderr, describeError(error, ctx));
      return exitCodeFor(error);
    }
    line(
      ctx.stderr,
      `showby ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return EXIT.error;
  }
}
