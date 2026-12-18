// A friend's page, /shared#<secret>: one ask the person shared, and the friend's view of it. It
// holds a guest cookie, never a session: it reads only this ask and its files, and gives one
// opinion. Only built-in viewers: a plugin's module runs with the viewer's access, so none loads.
import {
  type Ask,
  createClient,
  type Opinion,
  type OpinionChoice,
  SHARE,
  type Shared,
  ShowbyError,
} from "@showby/protocol";
import { cn } from "cn";
import { Ban } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Note } from "@/components/note";
import { pickedWords } from "@/components/opinions";
import { TransportBar } from "@/components/take";
import { BuiltinViewer } from "@/components/viewers";
import { Waiting } from "@/components/waiting";
import { describe } from "@/lib/data";
import { choiceKey } from "@/lib/keys";
import { shareLink } from "@/lib/pair-capture";
import { Transport } from "@/lib/playback";
import { useTheme } from "@/lib/use-theme";

/** Its own client: a guest's refusals say nothing about any signed-in device on this browser. */
const guest = createClient({ baseUrl: "" });

type State =
  | { kind: "loading" }
  | { kind: "shown"; shared: Shared }
  | { kind: "ended"; message: string; hint?: string }
  | { kind: "unreachable"; message: string };

export default function SharedPage() {
  useTheme(false);
  const [state, setState] = useState<State>({ kind: "loading" });
  const load = () => {
    setState({ kind: "loading" });
    // The link's secret is spent once on a guest cookie; a reload reads with the cookie.
    const read = shareLink.send((secret) => guest.openShare(secret)) ?? guest.sharedAsk();
    read.then(
      (shared) => setState({ kind: "shown", shared }),
      (error: unknown) => {
        if (error instanceof ShowbyError && error.status < 500) {
          setState({ kind: "ended", message: error.message, hint: error.hint });
        } else setState({ kind: "unreachable", message: describe(error).message });
      },
    );
  };
  useEffect(load, []);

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
    kind: "ask",
    project: "",
    lane: "",
    question: shared.question,
    note: shared.note,
    choices: shared.choices,
    files: shared.files,
    state: "open",
    price: 0,
    createdAt: "",
    queuedAt: "",
  };
}

const FRAME: Record<string, string> = {
  picture: "h-[min(62vh,560px)]",
  clip: "h-[min(62vh,560px)]",
  page: "h-[70vh]",
  sound: "h-44",
};

function SharedAsk({
  shared,
  onChange,
  onEnded,
}: {
  shared: Shared;
  onChange: (shared: Shared) => void;
  onEnded: (error: { message: string; hint?: string }) => void;
}) {
  const ask = useMemo(() => asAsk(shared), [shared]);
  const transport = useMemo(() => new Transport(), []);
  useEffect(() => () => transport.dispose(), [transport]);
  const [focus, setFocus] = useState(0);
  // A picture or clip fits its own shape once known, so a wide one leaves no bars on a phone.
  const [shapes, setShapes] = useState<Record<number, number>>({});
  const clocked = ask.files.some((file) => file.kind === "clip" || file.kind === "sound");
  const until = new Date(shared.expiresAt).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <>
      <p className="text-[13px] text-dim">
        {shared.label}, you were sent this for your view. The link works until {until}, or until the
        question is answered.
      </p>
      <h1 className="mt-3 text-[21px] leading-[1.3] font-medium break-words">{ask.question}</h1>
      {ask.note && <Note text={ask.note} className="mt-1.5 leading-[1.45]" />}
      <div className="mt-4 flex flex-col gap-3">
        {ask.files.map((file, index) => (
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
                focused={focus === index}
                visible
                onShape={(width, height) =>
                  width > 0 &&
                  height > 0 &&
                  (file.kind === "picture" || file.kind === "clip") &&
                  setShapes((known) =>
                    known[index] === width / height ? known : { ...known, [index]: width / height },
                  )
                }
              />
            </div>
            {ask.files.length > 1 && (
              <figcaption className="text-xs text-dim">
                <span className="font-mono">{index + 1}</span> {file.label ?? file.name}
              </figcaption>
            )}
          </figure>
        ))}
        {clocked && <TransportBar transport={transport} />}
      </div>
      <OpinionForm shared={shared} onChange={onChange} onEnded={onEnded} />
    </>
  );
}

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
  const [choice, setChoice] = useState<OpinionChoice | undefined>(given?.choice);
  const [text, setText] = useState(given?.text ?? "");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const line = text.trim();
  const ready = (choice !== undefined || line !== "") && !busy;
  const changed = choice !== given?.choice || line !== (given?.text ?? "");

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await guest.giveOpinion({ choice, ...(line ? { text: line } : {}) });
      onChange(next);
      setSaid("Sent. You can change it while the link works.");
    } catch (error) {
      if (error instanceof ShowbyError && error.code === "unauthorized") {
        onEnded({ message: error.message, hint: error.hint });
      } else setProblem(describe(error).message);
    } finally {
      setBusy(false);
    }
  };

  const pick = (value: OpinionChoice) => {
    setChoice((current) => (current === value ? undefined : value));
    setSaid(null);
  };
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
      <h2 className="text-[15px] font-medium">What would you pick?</h2>
      {shared.choices.length > 0 && (
        <div role="radiogroup" aria-label="Choices" className="flex flex-col gap-2">
          {shared.choices.map((each, index) => (
            <button
              key={index}
              type="button"
              role="radio"
              aria-checked={choice === index}
              onClick={() => pick(index)}
              className={cn(
                row,
                choice === index ? "border-foreground" : "border-line hover:border-dim",
              )}
            >
              <span className="w-3 shrink-0 font-mono text-[15px] font-semibold text-key">
                {choiceKey(index)}
              </span>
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
            aria-checked={choice === "none"}
            onClick={() => pick("none")}
            className={cn(
              row,
              "min-h-11",
              choice === "none" ? "border-foreground" : "border-line hover:border-dim",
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
  const picked = pickedWords({ choices: shared.choices, files: shared.files }, opinion.choice);
  const line = opinion.text ? `“${opinion.text}”` : null;
  return [picked, line].filter(Boolean).join(", ");
}
