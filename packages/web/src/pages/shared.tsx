// A friend's page, /shared#<secret>: one ask the person shared, and the friend's view of it, or an
// fyi only to look at. It holds a guest cookie, never a session: it reads only this ask and its
// files, and gives one opinion. Only built-in viewers: a plugin's module runs with the viewer's access, so none loads.
import {
  type Ask,
  createClient,
  type Opinion,
  type OpinionChoice,
  pickAll,
  togglePick,
  SHARE,
  SHARED_PATH,
  type Shared,
  ShowbyError,
} from "@showby/protocol";
import { cn } from "cn";
import { Ban, Maximize2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ColumnFile, useColumnPlay } from "@/components/column-files";
import { FullView } from "@/components/full-view";
import { Note } from "@/components/note";
import { pickedWords } from "@/components/opinions";
import { PickAll, PickBox } from "@/components/pick-box";
import { behind, useKeys, useStage } from "@/components/stage";
import { FullScreenButton } from "@/components/take";
import { BuiltinViewer } from "@/components/viewers";
import { Waiting } from "@/components/waiting";
import { describe } from "@/lib/data";
import { actionFor, choiceKey } from "@/lib/keys";
import { shareLink } from "@/lib/pair-capture";
import { hasFullView } from "@/lib/zoom";
import { useDeck } from "@/lib/use-layout";
import { useTheme } from "@/lib/use-theme";

/** Its own client: a guest's refusals say nothing about any signed-in device on this browser. */
const guest = createClient({ baseUrl: "" });

type State =
  | { kind: "loading" }
  | { kind: "shown"; shared: Shared }
  | { kind: "ended"; message: string; hint?: string }
  | { kind: "unreachable"; message: string };

/** How often an open page asks again whether its question still stands. */
const RECHECK_MS = 60_000;

/** The link this tab was opened with: kept in the address, so a reload asks about it alone. */
function linkInAddress(): number | undefined {
  const link = Number(new URLSearchParams(location.search).get("link"));
  return Number.isInteger(link) && link > 0 ? link : undefined;
}

export default function SharedPage() {
  useTheme(false);
  const [state, setState] = useState<State>({ kind: "loading" });
  const ended = (error: unknown) => {
    if (error instanceof ShowbyError && error.status < 500) {
      setState({ kind: "ended", message: error.message, hint: error.hint });
      return true;
    }
    return false;
  };
  const shown = (shared: Shared) => {
    history.replaceState(null, "", `${SHARED_PATH}?link=${shared.share}`);
    // Unchanged, the page keeps what it has, so nothing on it starts again.
    setState((now) =>
      now.kind === "shown" && JSON.stringify(now.shared) === JSON.stringify(shared)
        ? now
        : { kind: "shown", shared },
    );
  };
  const load = () => {
    setState({ kind: "loading" });
    // The link's secret is spent once on a guest cookie for that link; a reload reads with it.
    const read =
      shareLink.send((secret) => guest.openShare(secret)) ??
      guest.sharedAsk({ share: linkInAddress() });
    read.then(shown, (error: unknown) => {
      if (!ended(error)) setState({ kind: "unreachable", message: describe(error).message });
    });
  };
  useEffect(load, []);
  // While open, it checks again when looked at and now and then, so an ended question shows at
  // once. A failed check changes nothing: what the friend typed stays.
  const link = state.kind === "shown" ? state.shared.share : null;
  useEffect(() => {
    if (link === null) return;
    const check = () => {
      if (document.visibilityState === "visible")
        guest.sharedAsk({ share: link }).then(shown, ended);
    };
    const timer = setInterval(check, RECHECK_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [link]);

  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto flex max-w-3xl flex-col px-4 pt-6 pb-[calc(2rem+env(safe-area-inset-bottom))]">
        {state.kind === "loading" && <Waiting className="text-dim">Opening the link…</Waiting>}
        {state.kind === "ended" && (
          <div className="flex flex-col gap-2 pt-[20vh]">
            <h1 className="text-lg font-medium">{state.message}</h1>
            {state.hint && <p className="text-dim">{state.hint}</p>}
          </div>
        )}
        {state.kind === "unreachable" && (
          <div className="flex flex-col items-start gap-3 pt-[20vh]">
            <h1 className="text-lg font-medium">This link could not be opened.</h1>
            <p className="text-dim">{state.message}</p>
            <button
              type="button"
              onClick={load}
              className="min-h-11 rounded-lg border border-line bg-raised px-4"
            >
              Try again
            </button>
          </div>
        )}
        {state.kind === "shown" && (
          <SharedAsk
            shared={state.shared}
            onChange={(shared) => setState({ kind: "shown", shared })}
            onEnded={(error) => setState({ kind: "ended", ...error })}
          />
        )}
      </main>
    </div>
  );
}

/** The viewers take an ask; a friend sees only these parts of one. */
function asAsk(shared: Shared): Ask {
  return {
    id: shared.askId,
    kind: shared.fyi ? "fyi" : "ask",
    project: "",
    lane: "",
    question: shared.question,
    note: shared.note,
    choices: shared.choices,
    files: shared.files,
    state: "open",
    createdAt: "",
    queuedAt: "",
  };
}

/** What has become of the ask since the link was made. */
const SINCE: Record<NonNullable<Shared["since"]>, string> = {
  answered: "The person who sent this has answered it since.",
  replaced: "There is a newer version of this since. This is the one you were sent.",
  withdrawn: "This was taken back since.",
};

const FRAME: Record<string, string> = {
  picture: "h-[min(62vh,560px)]",
  page: "h-[70vh]",
};

export function SharedAsk({
  shared,
  onChange,
  onEnded,
}: {
  shared: Shared;
  onChange: (shared: Shared) => void;
  onEnded: (error: { message: string; hint?: string }) => void;
}) {
  // What was shared never changes, only the friend's view of it, so sending one stops no clip.
  const ask = useMemo(() => asAsk(shared), [shared.askId]);
  // The queue's own stage, for its full-size view; it holds the file in focus.
  const stage = useStage(ask, { column: true });
  // A clip or a sound loads and plays when it is tapped, one at a time, as in the FYI list.
  const play = useColumnPlay(stage);
  const deck = useDeck();
  const { transport, focus, setFocus } = stage;
  // Enter opens the full-size view, and the transport's keys work, as in the record.
  useKeys((event, inText) => {
    if (inText || stage.full !== null) return;
    const action = actionFor(event, {
      choices: 0,
      files: ask.files.length,
      inText,
      mode: "review",
    });
    if (!action || action.type === "layout") return;
    const done =
      action.type === "full"
        ? (play.openFull(stage.focus), true)
        : play.handle(action) || stage.handle(action);
    if (done) event.preventDefault();
  });
  // A picture fits its own shape once known, so a wide one leaves no bars on a phone.
  const [shapes, setShapes] = useState<Record<number, number>>({});
  const until = new Date(shared.expiresAt).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <>
      <p className="text-[13px] text-dim">
        {shared.fyi
          ? `${shared.label}, you were sent this to look at. The link works until ${until}.`
          : `${shared.label}, you were sent this for your view. The link works until ${until}.`}
      </p>
      {shared.since && (
        <p className="mt-2 text-[13px]">
          {SINCE[shared.since]}
          {!shared.fyi && " You can still say what you think: your view goes to them."}
        </p>
      )}
      <h1 className="mt-3 text-[21px] leading-[1.3] font-medium break-words">{ask.question}</h1>
      {ask.note && <Note text={ask.note} className="mt-1.5 leading-[1.45]" />}
      <div className="mt-4 flex flex-col gap-3">
        {ask.files.map((file, index) =>
          play.players[index] ? (
            <ColumnFile key={index} play={play} index={index} deck={deck} />
          ) : (
            <figure
              key={index}
              className="flex flex-col gap-1.5"
              onPointerDown={() => setFocus(index)}
            >
              <div
                className={cn(
                  "relative w-full overflow-hidden bg-stage",
                  shapes[index] ? "max-h-[min(62vh,560px)]" : (FRAME[file.kind] ?? "h-44"),
                )}
                style={shapes[index] ? { aspectRatio: shapes[index] } : undefined}
              >
                <BuiltinViewer
                  ask={ask}
                  file={file}
                  url={guest.fileUrl(ask.id, index)}
                  playback={transport}
                  focused={focus === index && stage.full === null}
                  visible={!behind(stage, index)}
                  onOpen={() => stage.openFull(index)}
                  onShape={(width, height) =>
                    width > 0 &&
                    height > 0 &&
                    file.kind === "picture" &&
                    setShapes((known) =>
                      known[index] === width / height
                        ? known
                        : { ...known, [index]: width / height },
                    )
                  }
                />
              </div>
              {(ask.files.length > 1 || hasFullView(file.kind)) && (
                <figcaption className="flex items-center gap-2 text-xs text-dim">
                  {ask.files.length > 1 && (
                    <span className="min-w-0 truncate">
                      <span className="font-mono">{index + 1}</span> {file.label ?? file.name}
                    </span>
                  )}
                  <FullScreenButton
                    ask={ask}
                    index={index}
                    className="-mb-2 ml-auto size-11 text-foreground"
                  />
                  {hasFullView(file.kind) && (
                    <button
                      type="button"
                      onClick={() => stage.openFull(index)}
                      className="-mb-2 not-first:ml-0 ml-auto flex min-h-11 shrink-0 items-center gap-1.5 px-1 text-foreground"
                    >
                      <Maximize2 className="size-4" /> Full size
                    </button>
                  )}
                </figcaption>
              )}
            </figure>
          ),
        )}
      </div>
      <FullView stage={stage} />
      {!shared.fyi && <OpinionForm shared={shared} onChange={onChange} onEnded={onEnded} />}
    </>
  );
}

type Picked = OpinionChoice | number[] | undefined;

function OpinionForm({
  shared,
  onChange,
  onEnded,
}: {
  shared: Shared;
  onChange: (shared: Shared) => void;
  onEnded: (error: { message: string; hint?: string }) => void;
}) {
  const given = shared.opinion;
  // On an ask that takes several picks, the picks stand where one choice would.
  const [choice, setChoice] = useState<Picked>(given?.picks ?? given?.choice);
  const [text, setText] = useState(given?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const line = text.trim();
  const ready = (choice !== undefined || line !== "") && !busy;
  const changed =
    JSON.stringify(choice) !== JSON.stringify(given?.picks ?? given?.choice) ||
    line !== (given?.text ?? "");

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await guest.giveOpinion({
        share: shared.share,
        ...(Array.isArray(choice) ? { picks: choice } : { choice }),
        ...(line ? { text: line } : {}),
      });
      onChange(next);
      setSaid("Sent. You can change it or take it back while the link works.");
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  const failed = (error: unknown) => {
    if (error instanceof ShowbyError && error.code === "unauthorized") {
      onEnded({ message: error.message, hint: error.hint });
    } else setProblem(describe(error).message);
  };

  const takeBack = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await guest.takeBackOpinion({ share: shared.share }));
      setChoice(undefined);
      setText("");
      setSaid("Taken back. The person no longer sees your view; you can send a new one.");
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  const pick = (value: OpinionChoice) => {
    setChoice((current) => {
      if (!shared.multi || value === "none") return current === value ? undefined : value;
      const next = togglePick(Array.isArray(current) ? current : [], value);
      return next.length > 0 ? next : undefined;
    });
    setSaid(null);
  };
  const isPicked = (value: OpinionChoice) =>
    Array.isArray(choice) ? typeof value === "number" && choice.includes(value) : choice === value;
  const row =
    "answer press flex w-full min-h-[52px] items-center gap-3 rounded-lg border bg-raised px-3 text-left";
  return (
    <form
      className="mt-6 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[15px] font-medium">
          What would you pick?
          {shared.multi && <span className="font-normal text-dim"> Pick any that apply.</span>}
        </h2>
        {shared.multi && shared.choices.length > 1 && (
          <PickAll
            all={Array.isArray(choice) && choice.length === shared.choices.length}
            className="-my-3 -mr-2.5"
            onClick={() => {
              const next = pickAll(Array.isArray(choice) ? choice : [], shared.choices.length);
              setChoice(next.length > 0 ? next : undefined);
              setSaid(null);
            }}
          />
        )}
      </div>
      {shared.choices.length > 0 && (
        <div
          role={shared.multi ? "group" : "radiogroup"}
          aria-label="Choices"
          className="flex flex-col gap-2"
        >
          {shared.choices.map((each, index) => (
            <button
              key={index}
              type="button"
              role={shared.multi ? "checkbox" : "radio"}
              aria-checked={isPicked(index)}
              onClick={() => pick(index)}
              className={cn(
                row,
                isPicked(index) ? "border-foreground" : "border-line hover:border-dim",
              )}
            >
              <span className="w-3 shrink-0 font-mono text-[15px] font-semibold text-key">
                {choiceKey(index)}
              </span>
              {shared.multi && <PickBox picked={isPicked(index)} />}
              <span className="min-w-0 flex-1 py-2.5 leading-snug [overflow-wrap:anywhere]">
                {each.label}
                {each.description && (
                  <span className="mt-0.5 block text-[13px] text-dim">{each.description}</span>
                )}
              </span>
            </button>
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={isPicked("none")}
            onClick={() => pick("none")}
            className={cn(
              row,
              "min-h-11",
              isPicked("none") ? "border-foreground" : "border-line hover:border-dim",
            )}
          >
            <Ban className="size-4 text-dim" />
            None of these
          </button>
        </div>
      )}
      <label className="mt-1 flex flex-col gap-1">
        <span className="sr-only">A line, if you like</span>
        <textarea
          rows={2}
          maxLength={SHARE.lineMax}
          value={text}
          placeholder={shared.choices.length > 0 ? "A line, if you like" : "Your view, in a line"}
          onChange={(event) => {
            setText(event.target.value);
            setSaid(null);
          }}
          className="min-h-[52px] resize-none rounded-lg border border-line bg-raised px-3 py-2.5 text-base outline-none placeholder:text-dim focus:border-key"
        />
        {text.length > SHARE.lineMax - 40 && (
          <span className="self-end font-mono text-xs text-dim tabular">
            {text.length}/{SHARE.lineMax}
          </span>
        )}
      </label>
      <button
        type="submit"
        disabled={!ready || (!!given && !changed)}
        className="min-h-[52px] rounded-lg bg-key px-4 font-semibold text-key-foreground disabled:opacity-40"
      >
        {given ? "Change my view" : "Send my view"}
      </button>
      {given && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void takeBack()}
          className="min-h-11 rounded-lg border border-line bg-raised px-4 text-[15px] hover:border-dim disabled:opacity-40"
        >
          Take back my view
        </button>
      )}
      {given && !said && (
        <p className="text-[13px] text-dim">You said: {sentWords(shared, given)}</p>
      )}
      {said && <p className="text-[13px] text-dim">{said}</p>}
      {problem && <p className="text-[13px] text-danger">{problem}</p>}
      <p className="mt-2 text-xs text-dim">
        Your view goes to the person who sent this link, with your name. They decide.
      </p>
    </form>
  );
}

function sentWords(shared: Shared, opinion: Opinion): string {
  const picked = pickedWords({ choices: shared.choices, files: shared.files }, opinion);
  const line = opinion.text ? `“${opinion.text}”` : null;
  return [picked, line].filter(Boolean).join(", ");
}
