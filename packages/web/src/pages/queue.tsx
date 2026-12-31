import {
  ShowbyError,
  type Ask,
  type ShowbyClient,
  pickAll,
  togglePick,
  type VerdictInput,
} from "@showby/protocol";
import { cn } from "cn";
import { useQuery } from "@tanstack/react-query";
import {
  Ban,
  ListChecks,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  Megaphone,
  PauseCircle,
  MessageSquareText,
  PenLine,
  Send,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import {
  Along,
  bringBack,
  DeckNotice,
  type NoticeTone,
  FocusBar,
  DeckStage,
  MenuButton,
  useOwnMenu,
  PutBackList,
  Question,
  setDeck,
  Thumb,
  useDeckField,
  useSnoozed,
} from "@/components/deck";
import {
  ColumnQuestion,
  ColumnTop,
  DeskFrame,
  DeskRow,
  DeskTake,
  KeysFoot,
} from "@/components/desk";
import {
  AttachButton,
  AttachedList,
  dropKept,
  filesOf,
  keepAttachments,
  useAttachments,
} from "@/components/attach";
import { AskId } from "@/components/ask-id";
import { FavoriteStar } from "@/components/favorite";
import { Key } from "@/components/key";
import { ProjectIcon } from "@/components/project-icon";
import { PickedBy } from "@/components/opinions";
import { PickAll, PickBox } from "@/components/pick-box";
import { DictationProblem, keepFocus, MicButton } from "@/components/mic";
import {
  FirstRun,
  FirstRunScreen,
  PasskeyOffer,
  useFirstRunScreen,
} from "@/components/this-device";
import { FullView } from "@/components/full-view";
import { PutBack } from "@/components/put-back";
import { openShare, ShareButton, SharedBefore, ShareIcon } from "@/components/share";
import { useArriving, useKeys, useStage } from "@/components/stage";
import { hasFullScreen } from "@/components/take";
import { PluginControls, PluginPanels } from "@/plugins";
import { followingAsk, warmAhead } from "@/lib/ahead";
import { client, onEvent } from "@/lib/client";
import {
  can,
  changeProjects,
  describe,
  keys,
  queryClient,
  readAgain,
  refreshAnswered,
  useMe,
  useProjects,
} from "@/lib/data";
import { relative } from "@/lib/format";
import {
  filesAreChoices,
  FULL,
  measure,
  moveOpen,
  nextFit,
  openFor,
  ownFile,
  settled,
  thumbTap,
} from "@/lib/unfold";
import { returnsWords } from "@/lib/put-back";
import {
  draftOf,
  dropDraft,
  keepDraft,
  keepRemark,
  refillRemarks,
  remarksOf,
  remarksToSend,
} from "@/lib/drafts";
import { useDictation } from "@/lib/dictation";
import {
  afterChange,
  answers,
  goneWords,
  notSentWords,
  QUIET_MS,
  requestedMove,
  type Cause,
} from "@/lib/front";
import { actionFor, choiceKey, choiceName, KEYS, pickWords, picksOf, remarksIn } from "@/lib/keys";
import {
  answerLineGone,
  eligible,
  moveFocus,
  noticeShows,
  replacedWords,
  shapeQueue,
  shouldReportDuration,
  withoutGone,
  type QueueScreen,
} from "@/lib/queue-view";
import { holds, releaseHolds, useGiven, useHeld } from "@/lib/hold";
import { toggleSendViews, withViews } from "@/lib/send-views";
import { replacementLookup } from "@/lib/replacements";
import { lastInput, motionMs, type InputKind } from "@/lib/motion";
import { useChangedBy, useDelayed, useLine } from "@/lib/use-motion";
import { Failed, PageShape } from "@/components/waiting";
import type { LayoutMode } from "@/lib/layout";
import { useLayout, useSize } from "@/lib/use-layout";
import { usePushState } from "@/lib/push";
import {
  type PutLastBack,
  PutLastBackButton,
  PutLastBackRow,
  TakenBackLine,
  textOf,
} from "@/components/put-answer-back";
import { rememberAnswer, takeBackLast, tellNews, useLastAnswered, useNews } from "@/lib/take-back";
import { verdictText } from "@/lib/verdict-text";
import { emptyWords, lanePath, type WayOut } from "@/lib/projects";
import { emptyRoom } from "@/lib/empty";
import { closeShownNotifications, useShownAsk } from "@/lib/pwa";
import {
  EmptyPanels,
  EmptyScene,
  LastAnswers,
  ListHead,
  personWords,
  type SceneWords,
  useBackdrop,
} from "@/components/empty";

/** How long the ask on screen has its files to itself before the next one's are fetched. */
const AHEAD_MS = 300;

/** The events that take an ask out of the queue. */
const GONE = new Set([
  "ask.shared",
  "ask.withdrawn",
  "ask.answered",
  "ask.snoozed",
  "ask.superseded",
  "ask.held",
  "ask.returned",
]);

// `after` is the ask the line is about: the line waits for the ask that follows it.
type Notice = {
  id: number;
  tone: NoticeTone;
  text: string;
  back?: number;
  after?: number;
  /** The ask whose answer the line tells of, held: Undo takes it back. */
  undo?: number;
};

function verdictWords(ask: Ask, verdict: VerdictInput): string {
  const files = "files" in verdict && verdict.files ? verdict.files.length : 0;
  const line =
    ("text" in verdict && verdict.text ? `, “${verdict.text}”` : "") +
    (files ? `, ${files === 1 ? "a file" : `${files} files`}` : "");
  const n = remarksIn(verdict).length;
  const remarks = n ? `, ${n === 1 ? "a remark" : `${n} remarks`}` : "";
  if (verdict.kind === "choice" || verdict.kind === "picks") {
    return `${pickWords(ask, picksOf(verdict))}${line}${remarks}`;
  }
  if (verdict.kind === "none") return `none of these${line}${remarks}`;
  if (verdict.kind === "text") return `${line.slice(2)}${remarks}`;
  if (verdict.kind === "custom") return `${verdict.control}${line}`;
  return "not now";
}

/** ", with Aris's view" or ", with 2 friends' views": what went to the agent beside the answer. */
function viewsWords(ask: Ask): string {
  const views = ask.opinions ?? [];
  return views.length === 1
    ? `, with ${views[0]!.label}'s view`
    : `, with ${views.length} friends' views`;
}

export function QueuePage() {
  const layout = useLayout();
  const deck = layout !== "desk";
  const firstRun = useFirstRunScreen();
  const queue = useQuery({ queryKey: keys.queue, queryFn: () => client.queue() });
  const [focusId, setFocusId] = useState<number | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const me = useMe().data;
  const watch = can(me?.scopes, "watch");
  const canAnswer = can(me?.scopes, "answer");
  // No friend can reach the person's own machine, so it offers no sharing.
  const sharable = me !== undefined && !me.open;
  const [lookup] = useState(() =>
    replacementLookup(
      (id) => client.getAsk({ id }),
      () => queryClient.getQueryData(keys.queue),
    ),
  );
  // A replacement can be behind a full window. Keep it as a live detail query
  // so a reconnect or a missed event also refreshes it.
  const [outsideId, setOutsideId] = useState<number | null>(null);
  const outsideQuery = useQuery({
    queryKey: keys.ask(outsideId ?? 0),
    queryFn: () => client.getAsk({ id: outsideId! }),
    enabled: watch && outsideId !== null,
  });
  const outside = watch && !outsideQuery.isError ? (outsideQuery.data?.ask ?? null) : null;
  const [notice, setNotice] = useState<Notice | null>(null);
  const lines = useRef(0);
  const say = (line: Omit<Notice, "id">) => setNotice({ ...line, id: ++lines.current });
  const warn = (error: unknown) => {
    const { message, hint } = describe(error);
    say({ tone: "warn", text: hint ? `${message} ${hint}` : message });
  };
  // The line every ask's screen uses, so the page can hand its focus to the next.
  const field = useRef<HTMLTextAreaElement>(null);
  const cause = useRef<Cause>(null);
  const leftTyping = useRef(false);
  const quietUntil = useRef(0);
  // How the last answer was given: after a click or a tap, the next ask's words come up in place.
  const arrival = useRef<{ from: number; by: InputKind } | null>(null);
  const emptyShown = useRef(false);

  // An ask answered here has left the queue, unless Undo brings it back while its answer is
  // held. It stays gone while the answer is on the way, until the queue is read without it.
  const held = useHeld();
  const heldIds = new Set(held.map((each) => each.ask.id));
  // Once an answer is sent, the line that offered Undo goes: nothing says it was sent.
  const answerSent = answerLineGone(notice, heldIds);
  useEffect(() => {
    if (answerSent) setNotice((was) => (answerLineGone(was, heldIds) ? null : was));
  });
  const given = useGiven();
  const screen = queue.data
    ? shapeQueue(withoutGone(queue.data, given), focusId, lastIndex, outside)
    : null;
  const current = screen?.current ?? null;
  useShownAsk(current?.id);

  // Forget the copy as soon as it enters the window or becomes ineligible.
  useLayoutEffect(() => {
    if (outsideId !== null && (current?.id !== outsideId || screen?.index !== -1))
      setOutsideId(null);
  }, [current?.id, screen?.index, outsideId]);

  const shown = useRef<number | undefined>(undefined);
  shown.current = current?.id;
  const goTo = useCallback(
    (id: number) => {
      if (!queue.data) return;
      const move = requestedMove(queue.data.window, shown.current, id);
      if (!move) return;
      lookup.cancel();
      arrival.current = null;
      cause.current = move.cause;
      setOutsideId(null);
      setFocusId(id);
      setLastIndex(move.index);
    },
    [queue.data, lookup],
  );
  // A friend's view's notification opens /?ask=<id>: that ask in front when it may be, else its page.
  const search = useSearch();
  const [, go] = useLocation();
  useLayoutEffect(() => {
    const id = Number(new URLSearchParams(search).get("ask"));
    const view = queue.data;
    if (!Number.isInteger(id) || id <= 0 || !view) return;
    go("/", { replace: true });
    if (view.window.some((ask) => ask.id === id)) return goTo(id);
    if (!watch) return;
    client
      .getAsk({ id })
      .then((detail) => {
        if (!eligible(detail.ask, view)) return go(`/record/${id}`);
        queryClient.setQueryData(keys.ask(id), detail);
        setOutsideId(id);
        setFocusId(id);
      })
      .catch(() => {});
  }, [search, queue.data, goTo, watch, go]);
  const wanted = useDeckField("focus");
  useLayoutEffect(() => {
    if (wanted === null || !queue.data) return;
    setDeck({ focus: null });
    goTo(wanted);
  }, [wanted, queue.data, goTo]);
  useEffect(() => {
    setDeck({ onScreen: current?.id ?? null });
  }, [current?.id]);
  useEffect(
    () => () => {
      lookup.cancel();
      setDeck({ onScreen: null });
    },
    [lookup],
  );

  const replaced = async (oldId: number, replacedBy?: number, answering = false) => {
    if (!watch) return;
    const result = await lookup.follow(oldId, replacedBy, answering);
    if (!result) return;
    const { answering: refused, detail } = result;
    const { ask } = detail;
    if (ask.id === oldId) {
      if (ask.state === "answered") dropDraft(ask.id);
      const text = goneWords(ask);
      if (text) say({ tone: "news", text });
      return;
    }
    arrival.current = null;
    if (shown.current !== undefined && shown.current !== ask.id)
      cause.current = { from: shown.current, by: "page" };
    queryClient.setQueryData(keys.ask(ask.id), detail);
    setFocusId(ask.id);
    setOutsideId(ask.id);
    say({ tone: "news", text: replacedWords(oldId, ask.id, refused) });
    void queryClient.invalidateQueries({ queryKey: keys.queue });
  };

  const replacedRef = useRef(replaced);
  replacedRef.current = replaced;
  useEffect(
    () =>
      onEvent((event) => {
        if (event.type.startsWith("project.") || event.type === "focus.changed") {
          lookup.changed();
          setOutsideId(null);
          return;
        }
        if (event.askId === undefined) return;
        lookup.changed(event.askId);
        if (GONE.has(event.type)) {
          setOutsideId((id) => (id === event.askId ? null : id));
        }
        const id = shown.current;
        const data = event.data as
          | { replacedBy?: unknown; replaced?: unknown; label?: unknown }
          | undefined;
        // A friend's view says so, unless the line offers Undo or warns: those wait to be read.
        const opinion = event.type === "ask.opinion" || event.type === "ask.opinion_removed";
        if (opinion && typeof data?.label === "string") {
          const text = `${data.label} ${event.type === "ask.opinion" ? "gave" : "took back"} their view on #${event.askId}.`;
          setNotice((was) =>
            was && (was.undo !== undefined || was.tone === "warn")
              ? was
              : { id: ++lines.current, tone: "news", text },
          );
        }
        if (event.type === "ask.superseded" && event.askId === id) {
          const by = typeof data?.replacedBy === "number" ? data.replacedBy : undefined;
          void replacedRef.current(id, by).catch(() => {});
        } else if (event.type === "ask.created" && Array.isArray(data?.replaced)) {
          for (const old of data.replaced) {
            if (typeof old !== "number") continue;
            lookup.changed(old);
            if (old === id) {
              setOutsideId(null);
              void replacedRef.current(id, event.askId).catch(() => {});
            }
          }
        }
      }),
    [lookup],
  );

  // When the ask in front changes without the person, typing must stay typing:
  // the line keeps the focus, the keys that answer rest a moment, and the line says why.
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const from = before.current;
    const to = current?.id ?? null;
    before.current = to;
    const change = afterChange({ from, to, cause: cause.current, typing: leftTyping.current });
    cause.current = null;
    leftTyping.current = false;
    // Whatever is in front stays in front until the person moves or it leaves.
    if (current && focusId !== current.id) {
      setFocusId(current.id);
      if (screen!.index >= 0) setLastIndex(screen!.index);
    }
    if (!change || from === null) return;
    quietUntil.current = performance.now() + QUIET_MS;
    const open = field.current;
    if (change.keepLine && open) {
      open.focus();
      open.setSelectionRange(open.value.length, open.value.length);
    }
    if (change.explain) void replacedRef.current(from).catch(() => {});
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- consume a focus request even if the displayed ask stayed put
  }, [current?.id, focusId]);

  // The answer is held for HOLD_MS, and the next ask comes up at once; it is sent after.
  const answer = (ask: Ask, verdict: VerdictInput) => {
    lookup.cancel();
    const back =
      verdict.kind === "not_now" && verdict.minutes !== undefined
        ? ` It returns ${returnsWords(new Date(Date.now() + verdict.minutes * 60_000), new Date())}.`
        : "";
    // The tick goes with the held answer: unticking after this changes nothing that was given.
    const views = withViews(ask, verdict);
    const label =
      verdict.kind === "not_now"
        ? `Put #${ask.id} back.${back}`
        : `Answered #${ask.id}: ${verdictWords(ask, verdict)}${views ? viewsWords(ask) : ""}.`;
    const send = (via: ShowbyClient) => sending.current(ask, verdict, views, via);
    if (!holds.hold({ ask, verdict, label, send })) return;
    arrival.current = { from: ask.id, by: lastInput() };
    cause.current = { from: ask.id, by: "answer" };
    setLastIndex(Math.max(0, screen?.index ?? 0));
    if (outside?.id === ask.id) {
      setOutsideId(null);
      setFocusId(null);
    }
    say({
      tone: "plain",
      text: label,
      undo: ask.id,
      ...(verdict.kind === "not_now" && { back: ask.id }),
    });
  };

  const send = async (ask: Ask, verdict: VerdictInput, views: boolean, via: ShowbyClient) => {
    let answered = false;
    let sent = true;
    try {
      const after = await via.answer({ id: ask.id, verdict, ...(views && { withViews: true }) });
      answered = after.state === "answered";
      rememberAnswer(after);
      closeShownNotifications();
      dropDraft(ask.id);
      dropKept(ask.id);
    } catch (error) {
      if (watch && error instanceof ShowbyError && error.code === "superseded") {
        await replaced(ask.id, error.replacedBy, true).catch(() => {});
        return;
      }
      // A conflict may mean an answer from elsewhere landed: look before saying.
      const now =
        watch && error instanceof ShowbyError && error.code === "conflict"
          ? await client.getAsk({ id: ask.id }).then(
              (detail) => detail.ask,
              () => undefined,
            )
          : undefined;
      sent = now?.state === "answered";
      if (sent) dropDraft(ask.id);
      say({ tone: "warn", text: notSentWords(ask.id, describe(error).message, now) });
    } finally {
      if (answered) await refreshAnswered(ask.id);
      else await queryClient.invalidateQueries({ queryKey: keys.queue });
      // One not sent brings its ask back at once, to answer again. One sent stays in the last
      // answers until they are read with it.
      if (sent)
        await Promise.all([
          readAgain(keys.queue),
          queryClient.invalidateQueries({ queryKey: keys.lastAnswers }),
        ]);
    }
  };
  // Sent after this render is gone, so it reads the page as it is then.
  const sending = useRef(send);
  sending.current = send;

  // What putting an ask back came to, from here or from its own page.
  const news = useNews();
  useEffect(() => {
    if (!news) return;
    tellNews(undefined);
    say({ tone: news.tone, text: news.text });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once for each
  }, [news]);

  /** Takes back the last answer: one still held was never sent, and one sent comes back from the
   * server. The ask comes back in front as it was. */
  const lastId = useLastAnswered();
  const undo = () => {
    if (undoHeld()) return true;
    if (!canAnswer || lastId === undefined) return false;
    void takeBackLast().then(({ href }) => href && go(href));
    return true;
  };
  const undoHeld = () => {
    const last = holds.undo();
    if (!last) return false;
    const { id } = last.ask;
    setNotice(null);
    arrival.current = null;
    if (shown.current !== undefined) cause.current = { from: shown.current, by: "person", to: id };
    if (!queue.data?.window.some((each) => each.id === id)) setOutsideId(id);
    setFocusId(id);
    return true;
  };

  // Here and not on the ask's screen, so Z works on the empty queue too.
  useKeys((event, inText) => {
    if (event.repeat) return;
    const choices = current?.choices.length ?? 0;
    const action = actionFor(event, { choices, files: 0, inText, mode: "queue" });
    if (action?.type === "undo" && undo()) event.preventDefault();
  });

  // Moving to another place in Showby sends what is held.
  useEffect(() => releaseHolds, []);

  const move = (by: number) => {
    if (!screen) return;
    const next = moveFocus(screen.strip, screen.index, by);
    if (next !== null) goTo(next);
  };

  // The line says what happened to the ask before: it waits while that ask is on screen,
  // keeping the line as it was, and arrives with the ask that follows.
  const onScreen = current?.id ?? null;
  const live = answerSent ? null : notice;
  const waitingLine = live !== null && !noticeShows(live, onScreen);
  const lastLine = useRef<Notice | null>(null);
  const shownLine = waitingLine ? lastLine.current : live;
  lastLine.current = shownLine;
  const line = useLine(shownLine);
  const arrivedBy =
    current && arrival.current && arrival.current.from !== current.id
      ? arrival.current.by
      : undefined;
  const fromEmpty = !!current && emptyShown.current;
  useEffect(() => {
    emptyShown.current = !!queue.data && !current;
    if (current && arrival.current && arrival.current.from !== current.id) arrival.current = null;
  });

  // The ask that comes up after this one is fetched while this one is looked
  // at, a moment after it is on screen so its own files go first.
  const following = screen ? followingAsk(screen.strip, screen.index) : null;
  const ahead = useRef({ following, current });
  ahead.current = { following, current };
  useEffect(() => {
    const timer = setTimeout(
      () => warmAhead(ahead.current.following, ahead.current.current, client.fileUrl),
      AHEAD_MS,
    );
    return () => clearTimeout(timer);
  }, [following?.id, current?.id]);
  useEffect(() => () => warmAhead(null, null, client.fileUrl), []);

  if (queue.isPending) return <PageShape />;
  if (!queue.data && queue.isError) return <Failed error={queue.error} />;

  if (deck && firstRun) return <FirstRunScreen />;
  const said = line.line && (
    <DeckNotice
      float={deck}
      tone={line.line.tone}
      steady={line.steady}
      sameWords={line.sameWords}
      textKey={line.line.id}
      action={
        line.line.undo !== undefined && heldIds.has(line.line.undo)
          ? "Undo"
          : line.line.back !== undefined
            ? "Bring back"
            : undefined
      }
      onAction={async () => {
        if (line.line!.undo !== undefined && heldIds.has(line.line!.undo)) {
          undo();
          return;
        }
        const id = line.line!.back!;
        try {
          await bringBack(id);
          say({ tone: "plain", text: `Brought #${id} back.` });
        } catch (error) {
          warn(error);
        }
      }}
      onDismiss={() => setNotice(null)}
    >
      {line.line.text}
    </DeckNotice>
  );
  const focusBar = <FocusBar focus={queue.data.focus} paused={queue.data.paused} />;
  const last = canAnswer && lastId !== undefined ? { id: lastId, act: undo } : undefined;
  const deskTop = !deck && (
    <>
      {focusBar}
      {said}
    </>
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {deck && (
        <>
          {said}
          <PasskeyOffer deck />
          <FirstRun deck />
          {focusBar}
        </>
      )}
      {current ? (
        <AskScreen
          key={current.id}
          ask={current}
          draft={draftOf(current.id, current.replaces, textOf(current.takenBack))}
          onDraft={(text) => keepDraft(current.id, text)}
          line={field}
          onLeave={(typing) => (leftTyping.current = typing)}
          quiet={() => performance.now() < quietUntil.current}
          onAnswer={(verdict) => answer(current, verdict)}
          onMove={move}
          onShare={sharable ? (again) => openShare(current, again) : undefined}
          screen={screen!}
          layout={layout}
          arrivedBy={arrivedBy}
          fromEmpty={fromEmpty}
          top={deskTop}
          last={last}
        />
      ) : (
        <DeckEmpty screen={screen!} desk={deskTop} last={last} />
      )}
    </div>
  );
}

async function takeWayOut(way: WayOut, openProjects: () => void) {
  if (way.kind === "unfocus") await changeProjects({ focus: null });
  else if (way.kind === "resume") await changeProjects({ resume: way.project });
  else openProjects();
}

function useEmptyWords(screen: QueueScreen) {
  const me = useMe();
  const watch = can(me.data?.scopes, "watch");
  const projects = useProjects(watch && screen.counts.paused > 0 && !screen.focus);
  return emptyWords(
    { window: screen.strip, paused: screen.counts.paused, focus: screen.focus },
    projects.data,
  );
}

function useAnswers(
  ask: Ask,
  input: React.RefObject<HTMLTextAreaElement | null>,
  draft: string,
  onDraft: (text: string) => void,
  onAnswer: (verdict: VerdictInput) => void,
) {
  const stage = useStage(ask);
  const [edited, setText] = useState<string>();
  const text = edited ?? draft;
  const [typing, setTypingNow] = useState(false);
  // "Write a line" opened with a tap eases into a field; with "/", it is one at once.
  const typingBy = useChangedBy(typing);
  // Leaving the field waits a moment, so a tap on Send or "or with A" lands
  // before the buttons under the thumb change back.
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(leaving.current), []);
  const [busy, setBusy] = useState(false);
  // "Not now" first asks how long.
  const [puttingBack, setPuttingBack] = useState(false);
  // The answer given looks pressed at once; the others dim only if it takes a while.
  const [pressed, setPressed] = useState<string | null>(null);
  const dictation = useDictation((value) => {
    setText(value);
    onDraft(value);
  });
  const attach = useAttachments(ask.id, ask.takenBack);
  // On an ask that takes several picks, a choice is picked or unpicked, and sent with the rest.
  // Undo, and an answer taken back, bring them back as they were.
  const [picks, setPicks] = useState<readonly number[]>(() => picksBefore(ask));
  useEffect(() => holds.forgetPicks(ask.id), [ask.id]);
  // Remarks on choices are drafts like the line: kept until the answer is sent, so Undo and a
  // reload bring them back. One is open for writing at a time; writing one picks nothing.
  const [remarks, setRemarks] = useState(() => {
    const { takenBack } = ask;
    if (takenBack) refillRemarks(ask.id, takenBack.id, remarksIn(takenBack.answer));
    return new Map(remarksOf(ask.id));
  });
  const [remarking, setRemarking] = useState<number | null>(null);
  const submit = async (verdict: VerdictInput, which?: string) => {
    if (busy) return;
    dictation.abort();
    setBusy(true);
    setPressed(which ?? null);
    try {
      // Remarks ride with any answer but Not now; on their own they answer nothing.
      const remarked = remarksToSend(ask.id);
      if (remarked.length > 0 && ["choice", "picks", "none", "text"].includes(verdict.kind))
        verdict = { ...verdict, remarks: remarked } as VerdictInput;
      // Attached files go with any answer but Not now, once they are all uploaded.
      if (verdict.kind !== "not_now" && attach.list.length > 0) {
        const files = await attach.files();
        if (!files) return;
        verdict = { ...verdict, files };
      }
      // Kept while the answer is held, so Undo brings the files back with the ask.
      keepAttachments(ask.id, attach.list);
      onAnswer(verdict);
    } finally {
      setBusy(false);
      setPressed(null);
    }
  };
  const line = text.trim() ? { text: text.trim() } : {};
  const sendPicks = () => {
    if (picks.length > 0) void submit({ kind: "picks", picks: [...picks], ...line }, "picks");
  };
  return {
    ask,
    picks,
    sendPicks,
    remarks,
    remarking,
    /** Opens the remark on a choice for writing, or closes it with null. */
    remarkOn: (choice: number | null) =>
      setRemarking(choice === null ? null : Math.max(0, Math.min(ask.choices.length - 1, choice))),
    /** Leaves this choice's remark, unless another is already open. */
    leaveRemark: (choice: number) => setRemarking((now) => (now === choice ? null : now)),
    onRemark: (choice: number, value: string) => {
      keepRemark(ask.id, choice, value);
      setRemarks(new Map(remarksOf(ask.id)));
    },
    stage,
    input,
    text,
    attach,
    busy,
    pressed,
    typing,
    puttingBack,
    submit,
    waiting: useDelayed(busy),
    tapped: typing && typingBy !== "keyboard",
    setTyping: (next: boolean) => {
      clearTimeout(leaving.current);
      if (next) setTypingNow(true);
      else leaving.current = setTimeout(() => setTypingNow(false), 150);
    },
    dictation,
    /** Tap to talk, tap again to stop. What is heard lands in the field; it never sends. */
    dictate: () => {
      if (!dictation.listening) input.current?.focus();
      dictation.toggle(text);
    },
    onText: (value: string) => {
      dictation.abort();
      setText(value);
      onDraft(value);
    },
    choose: (index: number) => {
      if (!ask.multi)
        return void submit({ kind: "choice", choice: index, ...line }, `choice:${index}`);
      setPicks((now) => togglePick(now, index));
    },
    /** Picks every choice, or unpicks them all once every one is picked. It never sends. */
    pickAll: () => setPicks((now) => pickAll(now, ask.choices.length)),
    unpick: () => setPicks([]),
    none: () => void submit({ kind: "none", ...line }, "none"),
    // From the full-size view too, which gives way to the sheet.
    notNow: () => {
      if (stage.full !== null) stage.closeFull();
      setPuttingBack(true);
    },
    stayNow: () => setPuttingBack(false),
    putBack: (minutes: number) => {
      setPuttingBack(false);
      void submit({ kind: "not_now", minutes }, "notNow");
    },
    // The line goes with the picks when there are any.
    sendText: () => {
      if (picks.length > 0) sendPicks();
      else if (text.trim() || attach.list.length > 0)
        void submit({ kind: "text", ...line }, "text");
    },
  };
}
type Answers = ReturnType<typeof useAnswers>;

/** The picks of the answer to this ask that was just undone, or taken back after it was sent. */
function picksBefore(ask: Ask): readonly number[] {
  const undone = holds.picksBack(ask.id);
  if (undone.length > 0) return undone;
  return ask.takenBack?.answer.kind === "picks" ? ask.takenBack.answer.picks : [];
}

/** Whether several of its choices could stand together: three or more, or two things shown. */
function couldTakeSeveral(ask: Ask): boolean {
  const { choices, kind, multi } = ask;
  return (
    kind === "ask" &&
    !multi &&
    (choices.length > 2 || (choices.length === 2 && choices.every((c) => c.file !== undefined)))
  );
}

/** One ask's screen. The person may say they want several choices of an ask that takes one; from
 * then on it is shown, and answered, as one that takes several. */
function AskScreen(props: Omit<React.ComponentProps<typeof AskView>, "several">) {
  const { ask } = props;
  const offered = couldTakeSeveral(ask);
  // Undo brings the picks back, so it brings this back too.
  const [several, setSeveral] = useState(() => offered && picksBefore(ask).length > 0);
  const shown = useMemo(() => (several ? { ...ask, multi: true } : ask), [ask, several]);
  return (
    <AskView
      {...props}
      ask={shown}
      several={offered ? { on: several, set: setSeveral } : undefined}
    />
  );
}

interface Several {
  on: boolean;
  set: (on: boolean) => void;
}

/** "Pick several" under the choices of an ask that takes one, and the way back. */
function SeveralButton({ a, several, desk }: { a: Answers; several?: Several; desk?: boolean }) {
  if (!several) return null;
  return (
    <button
      type="button"
      onMouseDown={keepFocus}
      onClick={() => {
        a.unpick();
        several.set(!several.on);
      }}
      disabled={a.busy}
      className={cn(
        "press flex items-center gap-2 self-end rounded-lg text-dim hover:text-foreground",
        desk ? "-my-1 h-8 px-2 text-[13px]" : "min-h-11 px-4 text-[14px]",
      )}
    >
      <ListChecks aria-hidden className="size-4" />
      {several.on ? "Pick just one" : "Pick several"}
      {desk && !several.on && <Key>{KEYS.pickAll}</Key>}
    </button>
  );
}

function AskView({
  ask,
  several,
  draft,
  onDraft,
  line,
  onLeave,
  quiet,
  onAnswer,
  onMove,
  onShare,
  screen,
  layout,
  arrivedBy,
  fromEmpty,
  top,
  last,
}: {
  ask: Ask;
  /** Absent where the ask itself takes several, or picking several makes no sense. */
  several?: Several;
  draft: string;
  onDraft: (text: string) => void;
  /** The page's line: it hands the focus on when the ask in front changes. */
  line: React.RefObject<HTMLTextAreaElement | null>;
  /** Called as this screen goes, with whether its line had the focus. */
  onLeave: (typing: boolean) => void;
  /** True for a moment after the ask in front changed without the person. */
  quiet: () => boolean;
  onAnswer: (verdict: VerdictInput) => void;
  onMove: (by: number) => void;
  /** Ask a friend: absent where no friend could reach this Showby. */
  onShare?: (again?: boolean) => void;
  screen: QueueScreen;
  layout: LayoutMode;
  /** How the answer before it was given: after a pointer, its words come up in place. */
  arrivedBy?: InputKind;
  /** It arrived into the empty room: the whole screen comes up. */
  fromEmpty: boolean;
  top: React.ReactNode;
  /** Puts the ask answered last back in the queue. */
  last?: PutLastBack;
}) {
  const a = useAnswers(ask, line, draft, onDraft, onAnswer);
  // Before the screen leaves the page, while its line can still say it had the focus.
  const leave = useRef(onLeave);
  leave.current = onLeave;
  // Read as it goes, not at mount: the deck and the desk draw the line in different
  // places, and a resize between them keeps this screen. Its line is still attached here.
  useLayoutEffect(
    () => () => {
      const field = line.current;
      leave.current(!!field && document.activeElement === field);
    },
    [line],
  );
  const { stage, input, text, choose, none, notNow, typing } = a;
  const [entry] = useState(() =>
    fromEmpty ? "room" : arrivedBy && arrivedBy !== "keyboard" ? "pointer" : null,
  );
  const arriving = useArriving(entry !== null, motionMs(entry === "room" ? "slow" : "fast"));
  const reported = useRef(new Set<number>());

  useKeys((event, inText) => {
    // The sheet that asks how long has the keys while it is open.
    if (a.puttingBack) return;
    if (event.repeat && !event.key.startsWith("Arrow")) return;
    const action = actionFor(event, {
      choices: ask.choices.length,
      files: ask.files.length,
      inText: inText && event.target === input.current,
      mode: "queue",
      multi: ask.multi,
      several: several !== undefined,
    });
    if (!action) return;
    if (inText && event.target !== input.current) return;
    // ↑ and ↓ open another choice only in a long ask's column; elsewhere they scroll.
    if (action.type === "openChoice" && !fold.unfold) return;
    event.preventDefault();
    if (quiet() && answers(action)) return;
    if (action.type === "openChoice") return fold.move(action.by);
    // On an ask that takes several picks, Enter sends them once there are any.
    if (action.type === "full" && a.picks.length > 0) return a.sendPicks();
    // Enter shows the open choice on the stage first, then goes full size as before.
    if (action.type === "full" && fold.showOpen()) return;
    if (stage.handle(action)) return;
    const { type } = action;
    if (type === "choice") choose(action.index);
    else if (type === "several") several?.set(true);
    else if (type === "pickAll") a.pickAll();
    else if (type === "remark") remarkOn(a, fold, fold.open);
    // None of these waits until nothing is picked, so it never drops picks unseen.
    else if (type === "none" && (ask.choices.length > 0 || text.trim()) && !a.picks.length) none();
    else if (type === "notNow") notNow();
    else if (type === "text") input.current?.focus();
    else if (type === "submitText") a.sendText();
    else if (type === "blur") input.current?.blur();
    else if (type === "move") onMove(action.by);
    else if (type === "share") onShare?.();
    else if (type === "sendViews" && (ask.opinions?.length ?? 0) > 0) toggleSendViews(ask.id);
  });

  const onDuration = (index: number, seconds: number) => {
    const file = ask.files[index];
    if (!file || reported.current.has(index) || !shouldReportDuration(file.duration, seconds))
      return;
    reported.current.add(index);
    void client
      .setDuration({ id: ask.id, index, duration: seconds })
      .then(() => queryClient.invalidateQueries({ queryKey: keys.queue }))
      .catch(() => {});
  };

  const column = useRef<HTMLDivElement>(null);
  const noBox = useRef<HTMLDivElement>(null);
  const fold = useFold(ask, stage, layout === "desk" ? column : noBox, layout === "desk");
  const sideways = layout === "deck-landscape";
  // On a phone the answers carry the menu button, so the floating one never covers them.
  useOwnMenu(layout !== "desk");
  const { busy, tapped, pressed } = a;
  const choices = ask.choices.length > 0;
  const withText = text.trim() !== "";
  const attached = a.attach.list.length > 0;
  const showField = typing || !choices || withText || attached;
  // A file pasted anywhere on the screen, or dropped on it, goes with the answer.
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = filesOf(event.clipboardData);
      if (files.length === 0 || busy) return;
      event.preventDefault();
      a.attach.add(files);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });
  const [dropping, setDropping] = useState(false);
  const carriesFiles = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
  const drop = {
    onDragOver: (event: React.DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDropping(true);
    },
    onDragLeave: (event: React.DragEvent) => {
      if (event.currentTarget === event.target) setDropping(false);
    },
    onDrop: (event: React.DragEvent) => {
      setDropping(false);
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (!busy) a.attach.add(filesOf(event.dataTransfer));
    },
  };
  const [tall, setTall] = useState(false);
  // A line past one row puts the controls on a row below, so the words get the field's width.
  // It stays so until the line is sent or cleared: the wider field may fit the words on one row again.
  const [spread, setSpread] = useState(false);
  useEffect(() => {
    if (tall) setSpread(true);
    else if (!withText) setSpread(false);
  }, [tall, withText]);
  const deskAnswers = (
    <div
      data-waiting={a.waiting ? "" : undefined}
      className="arrive flex shrink-0 flex-col gap-2 px-4 pt-2 pb-3"
    >
      <PluginControls ask={ask} playback={a.stage.transport} onAnswer={a.submit} />
      <Choices a={a} fold={fold} />
      <SeveralButton a={a} several={several} desk />
      <SendPicks a={a} desk />
      {choices && (
        <DeskRow
          k={KEYS.none}
          onClick={a.none}
          disabled={busy || a.picks.length > 0}
          pressed={pressed === "none"}
          icon={<Ban />}
          tall
          className={a.picks.length > 0 ? "disabled:cursor-default disabled:opacity-50" : undefined}
        >
          {a.picks.length > 0 ? "None of these: unpick first" : "None of these"}
        </DeskRow>
      )}
      <label
        data-pressed={pressed === "text" ? "" : undefined}
        data-tapped={tapped ? "" : undefined}
        className={cn(
          "answer flex w-full cursor-text items-center gap-3 rounded-lg border px-3 has-disabled:cursor-progress",
          choices ? "min-h-11" : "min-h-[52px]",
          (attached || spread) && "flex-wrap gap-y-0",
          attached && "pt-2",
          // A field, set into the column, never one of the answer buttons around it.
          typing ? "field-open" : "field-rest border-line hover:border-dim",
          spread && "items-start py-1",
        )}
      >
        {/* What is attached sits in the line's box, a pasted picture as a small thumbnail. */}
        <AttachedList attach={a.attach} className="basis-full" />
        <Key className={cn("h-6 min-w-6 text-xs", spread && "mt-2")}>{KEYS.text}</Key>
        <LineField
          a={a}
          onTall={setTall}
          lines={6}
          placeholder={
            choices ? (typing ? "A line, alone or with a choice" : "Write a line…") : "Your answer"
          }
          className="min-w-0 flex-1 cursor-text bg-transparent py-[9px] text-[15px] leading-[22px] outline-none placeholder:text-dim"
        />
        <span
          className={cn("flex shrink-0 items-center gap-3", spread && "basis-full justify-end")}
        >
          <AttachButton attach={a.attach} disabled={a.busy} className="size-8 rounded-sm" />
          <MicButton
            dictation={a.dictation}
            onClick={a.dictate}
            disabled={a.busy}
            className="size-8 rounded-sm"
          />
          {(withText || attached) && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={a.sendText}
              disabled={busy}
              className="shrink-0 rounded-sm px-1.5 py-1 text-xs text-dim hover:text-foreground"
            >
              Send
            </button>
          )}
        </span>
      </label>
      <DictationProblem dictation={a.dictation} />
      <DeskRow
        k={KEYS.notNow}
        onClick={a.notNow}
        disabled={busy}
        pressed={pressed === "notNow"}
        icon={<Clock />}
        className="mt-1"
      >
        Not now
      </DeskRow>
      {/* While writing, the keys for the line take the foot's place, so nothing above moves. */}
      <KeysFoot
        context={{
          mode: "queue",
          choices: ask.choices.length,
          files: ask.files.length,
          fullScreen: hasFullScreen(ask),
          share: !!onShare,
          favorite: true,
          views: (ask.opinions?.length ?? 0) > 0,
          unfold: fold.unfold,
          multi: ask.multi,
          several: several !== undefined,
        }}
        instead={
          typing ? (
            <span className={cn("flex items-center gap-x-3", tapped && "tap-in")}>
              <span className="flex items-center gap-1.5">
                <Key>{KEYS.submit}</Key> send
              </span>
              {choices && (
                <span className="flex items-center gap-1.5">
                  <Key>Alt</Key>
                  <Key>{choiceKey(0)}</Key> {ask.multi ? "pick" : "with a choice"}
                </span>
              )}
              <span className="flex items-center gap-1.5">
                <Key>{KEYS.blur}</Key> leave
              </span>
            </span>
          ) : undefined
        }
      />
    </div>
  );
  // The field stays mounted throughout, so a tap that focuses it opens the keyboard at once.
  // A phone's answers that stay in reach at the bottom: Send with Pick all, the line, and one
  // row of plain buttons. The choices are above, in the page that scrolls.
  const deckFoot = (
    <div
      data-waiting={a.waiting ? "" : undefined}
      className={cn(
        "flex flex-col bg-background",
        sideways
          ? "gap-1.5 px-3 pt-1.5 pb-1"
          : "gap-2 px-4 pt-2 pb-[calc(0.25rem+var(--deck-bottom))]",
        typing && !sideways && "pt-2.5 pb-2.5",
      )}
    >
      {!typing && <SendPicks a={a} />}
      <label
        data-pressed={pressed === "text" ? "" : undefined}
        data-tapped={tapped ? "" : undefined}
        className={cn(
          showField ? "answer flex items-center gap-2 rounded-lg border pr-1.5 pl-3.5" : "sr-only",
          (attached || spread) && "flex-wrap gap-y-0",
          attached && "pt-2",
          typing ? "field-open min-h-[52px]" : "min-h-12 border-line bg-raised",
          tall && "items-end py-1",
        )}
      >
        <AttachedList attach={a.attach} className="basis-full" />
        {!typing && <PenLine className={cn("size-[18px] shrink-0 text-dim", tall && "mb-3")} />}
        <LineField
          a={a}
          onTall={setTall}
          lines={5}
          placeholder={choices ? "A line, alone or with a choice" : "Your answer"}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-base leading-6 outline-none placeholder:text-dim"
        />
        <span
          className={cn("flex shrink-0 items-center gap-2", spread && "basis-full justify-end")}
        >
          <AttachButton attach={a.attach} disabled={a.busy} className="size-10 rounded-lg" />
          <MicButton
            dictation={a.dictation}
            onClick={a.dictate}
            disabled={a.busy}
            className="size-10 rounded-lg"
          />
          {(typing || (attached && !choices)) && (
            <button
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={a.sendText}
              disabled={busy || (!withText && !attached)}
              className={cn(
                "flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg bg-key px-3 text-sm font-semibold text-key-foreground disabled:cursor-progress",
                !busy && "disabled:opacity-40",
              )}
            >
              <Send className="size-4" />
              Send
            </button>
          )}
        </span>
      </label>
      <DictationProblem dictation={a.dictation} />
      {typing && choices && (
        <div className={cn("flex items-center gap-2", tapped && "tap-in")}>
          <span className="mr-0.5 shrink-0 text-xs text-dim">{ask.multi ? "pick" : "or with"}</span>
          {ask.choices.map((_, index) => (
            <button
              key={index}
              type="button"
              onPointerDown={keepFocus}
              onMouseDown={keepFocus}
              onClick={() => a.choose(index)}
              disabled={busy}
              aria-pressed={ask.multi ? a.picks.includes(index) : undefined}
              data-pressed={pressed === `choice:${index}` ? "" : undefined}
              className={cn(
                "answer press flex min-h-[52px] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border bg-raised px-2 text-sm disabled:cursor-progress",
                a.picks.includes(index) ? "border-foreground" : "border-line",
              )}
            >
              <span className="font-mono text-[13px] font-semibold text-key">
                {choiceKey(index)}
              </span>
              <span className="truncate">{choiceName(ask, index)}</span>
            </button>
          ))}
        </div>
      )}
      {!typing && (
        // Plain icon-and-text buttons, no boxes: the choices above are the answers to look at.
        <div className={cn("-mx-2 flex items-stretch", choices ? "justify-between" : "")}>
          {[
            choices && {
              icon: <Ban />,
              label: a.picks.length > 0 ? "Unpick first" : sideways ? "None" : "None of these",
              k: KEYS.none,
              act: a.none,
              which: "none",
            },
            choices && {
              icon: <PenLine />,
              label: sideways ? "Write" : "Write a line",
              k: KEYS.text,
              act: () => a.input.current?.focus(),
            },
            { icon: <Clock />, label: "Not now", k: KEYS.notNow, act: a.notNow, which: "notNow" },
          ].map(
            (cell) =>
              cell && (
                <button
                  key={cell.k}
                  type="button"
                  onClick={cell.act}
                  disabled={busy || (cell.which === "none" && a.picks.length > 0)}
                  data-pressed={cell.which && pressed === cell.which ? "" : undefined}
                  className={cn(
                    "answer press flex min-w-0 items-center gap-2 rounded-lg px-2 whitespace-nowrap text-foreground active:bg-raised disabled:cursor-progress [&_svg]:shrink-0",
                    sideways
                      ? "min-h-11 text-[13.5px] [&_svg]:size-[17px]"
                      : "min-h-[52px] text-[15px] [&_svg]:size-5",
                    cell.which === "none" &&
                      a.picks.length > 0 &&
                      "disabled:cursor-default disabled:opacity-50",
                  )}
                >
                  {cell.icon}
                  <span className="truncate">{cell.label}</span>
                  <Key className="max-[460px]:hidden">{cell.k}</Key>
                </button>
              ),
          )}
        </div>
      )}
    </div>
  );
  const root = useRef<HTMLDivElement>(null);
  const room = useSize(root);
  const panel = useRef<HTMLDivElement>(null);
  const panelSize = useSize(panel);
  const scroller = useRef<HTMLDivElement>(null);
  const stageBox = useRef<HTMLDivElement>(null);
  // A thumbnail's tap shows its picture: when the take has scrolled out of sight, back to it.
  const show = (index: number) => {
    fold.show(index);
    const box = stageBox.current?.getBoundingClientRect();
    const view = scroller.current;
    if (!box || !view || sideways) return;
    if (box.top + box.height / 2 < view.getBoundingClientRect().top) {
      view.scrollTo({ top: 0, behavior: lastInput() === "keyboard" ? "auto" : "smooth" });
    }
  };
  // Pinned at the bottom of the page that scrolls, so the answers stay under the thumb however
  // long the list of choices.
  const foot = (
    <div ref={panel} className="arrive sticky bottom-0 z-10 mt-auto shrink-0">
      {deckFoot}
    </div>
  );
  // While typing, the take gives up the room the question and the friends' views need.
  const question = useRef<HTMLDivElement>(null);
  const questionSize = useSize(question);
  const overTake = sideways ? 0 : ASK_TOP;
  // The whole question shows, never cut: the page scrolls instead. The take keeps at most 60%
  // of the room, so a tall one leaves the start of the question in sight.
  const stageRoom = typing
    ? Math.max(0, room.height - panelSize.height - overTake - Math.min(questionSize.height, 160))
    : Math.round(room.height * 0.6);
  const askTop = (
    <AskTop
      ask={ask}
      index={screen.index}
      count={screen.strip.length}
      onMove={onMove}
      sideways={sideways}
      last={last}
    />
  );
  const takenBack = ask.takenBack && verdictText(ask, ask.takenBack);
  const shareIcon = onShare && <ShareIcon ask={ask} onShare={onShare} />;
  const words = (
    <div ref={question} className="arrive">
      <Question
        ask={ask}
        passOn
        meta={false}
        oneLine={typing}
        className={cn("pt-2 pb-2.5", sideways && "px-3.5")}
      >
        {takenBack && <TakenBackLine words={takenBack} className="mt-2" />}
        {/* With a take, Ask a friend is a quiet icon on the line under it; with none, it stays
            under the question. */}
        {onShare &&
          (ask.files.length > 0 ? (
            <SharedBefore ask={ask} />
          ) : (
            <ShareButton ask={ask} onShare={onShare} />
          ))}
      </Question>
    </div>
  );
  const rows = !typing && (
    <div className="arrive flex flex-col">
      <div className={cn("flex flex-col gap-3 pb-3 empty:hidden", sideways ? "px-3.5" : "px-4")}>
        <PluginPanels slot="ask.below" ask={ask} />
        {!sideways && <PluginPanels slot="queue.side" />}
        <PluginControls ask={ask} playback={a.stage.transport} onAnswer={a.submit} />
        {!choices && !attached && (
          <p className="text-[13px] text-dim">No named choices. Answer with a line or a file.</p>
        )}
      </div>
      <HairlineChoices a={a} fold={fold} onShow={show} />
      <SeveralButton a={a} several={several} />
    </div>
  );
  const deckView = sideways ? (
    <div ref={root} className="flex min-h-0 flex-1 pb-[var(--deck-bottom)]">
      <DeckStage
        stage={stage}
        sideways
        bare={typing}
        switcher={!filesAreChoices(ask)}
        tools={shareIcon}
        limit={{ width: Math.max(0, room.width - SIDE_COLUMN), height: room.height }}
        onDuration={onDuration}
      />
      <div
        ref={scroller}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        style={{ scrollPaddingBottom: panelSize.height }}
      >
        <div className="flex min-h-full flex-col">
          {askTop}
          {words}
          {rows}
          {foot}
        </div>
      </div>
    </div>
  ) : (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        // A row brought into view lands above the answers pinned at the bottom, not under them.
        style={{ scrollPaddingBottom: panelSize.height }}
      >
        <div className="flex min-h-full flex-col">
          {askTop}
          <DeckStage
            stage={stage}
            bare={typing}
            switcher={!filesAreChoices(ask)}
            tools={shareIcon}
            stageRef={stageBox}
            limit={{ width: room.width, height: stageRoom }}
            onDuration={onDuration}
          />
          {words}
          {rows}
          {foot}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <FullView
        stage={stage}
        textInput={input}
        answers={[
          ...ask.choices.map((_, index) => ({
            k: choiceKey(index),
            label: choiceName(ask, index),
            act: () => choose(index),
          })),
          ...(ask.choices.length > 0
            ? [{ k: KEYS.none, label: "None of these", act: none, quiet: true }]
            : []),
          { k: KEYS.notNow, label: "Not now", act: notNow, quiet: true },
        ]}
      />
      <PutBack open={a.puttingBack} layout={layout} onClose={a.stayNow} onPick={a.putBack} />
      <div
        {...drop}
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          dropping && "outline-2 -outline-offset-4 outline-key outline-dashed",
        )}
        data-arrive={arriving ? (entry === "room" ? "room" : "") : undefined}
      >
        {layout !== "desk" ? (
          deckView
        ) : (
          <DeskFrame
            take={<DeskTake stage={stage} onDuration={onDuration} />}
            column={
              <>
                <ColumnTop>
                  <Along
                    tight
                    index={screen.index}
                    count={screen.strip.length}
                    asks={screen.strip}
                    onJump={(id) => setDeck({ focus: id })}
                    onMove={onMove}
                  />
                  <PutLastBackButton last={last} desk />
                </ColumnTop>
                {top}
                {/* One scrolling column: a long note or many choices scroll together, never squeezed. */}
                <div ref={column} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                  <div className="arrive flex-1">
                    <ColumnQuestion ask={ask} id passOn star>
                      {takenBack && <TakenBackLine words={takenBack} className="mt-2.5" />}
                      {onShare && <ShareButton ask={ask} onShare={onShare} />}
                    </ColumnQuestion>
                    <div className="flex flex-col gap-3 px-5 pt-3 pb-3 empty:hidden">
                      <PluginPanels slot="ask.below" ask={ask} />
                      <PluginPanels slot="queue.side" />
                    </div>
                  </div>
                  {deskAnswers}
                </div>
              </>
            }
          />
        )}
      </div>
    </>
  );
}

/** The height of a phone's top line over the take. */
const ASK_TOP = 44;

/**
 * A phone's top line over the take: the ask's id (a tap copies it), its project and lane, the
 * star, "‹ 2 of 5 ›" and the menu.
 */
function AskTop({
  ask,
  index,
  count,
  onMove,
  sideways,
  last,
}: {
  ask: Ask;
  index: number;
  count: number;
  onMove: (by: number) => void;
  /** Beside the take on a phone on its side: the column is narrow, so the lane gets a row. */
  sideways?: boolean;
  last?: PutLastBack;
}) {
  const id = <AskId id={ask.id} className="shrink-0" />;
  const lane = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <ProjectIcon project={ask.project} size={sideways ? 16 : 20} />
        <span className="truncate">{lanePath(ask)}</span>
      </span>
      <FavoriteStar ask={ask} className="-ml-1" />
    </>
  );
  const moves = (
    <div className="flex shrink-0 items-center">
      <PutLastBackButton last={last} />
      <Along narrow index={index} count={count} onMove={onMove} />
      <MenuButton />
    </div>
  );
  if (sideways) {
    return (
      <div className="arrive shrink-0 font-mono whitespace-nowrap text-dim">
        <div className="flex h-11 items-center gap-1 pr-0.5 pl-3.5 text-sm">
          <span className="flex-1">{id}</span>
          {moves}
        </div>
        <div className="-mt-1 flex h-9 items-center gap-2.5 px-3.5 text-xs">{lane}</div>
      </div>
    );
  }
  return (
    <div className="arrive flex h-11 shrink-0 items-center gap-1 pr-0.5 pl-4">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 font-mono text-sm whitespace-nowrap text-dim">
        {id}
        {lane}
      </div>
      {moves}
    </div>
  );
}

/**
 * A phone's choices: rows between thin lines, no boxes. A tap on a row picks it, or answers a
 * single-choice ask, with the same half-second guard as ever. A choice with its own picture
 * carries its thumbnail: a tap on it shows that picture on the stage and opens the choice,
 * never picks. The open choice shows its description, as does any choice with no picture of its
 * own; the thumbnail of the picture on screen is ringed.
 */
export function HairlineChoices({
  a,
  fold,
  onShow,
}: {
  a: Answers;
  fold: Fold;
  onShow: (index: number) => void;
}) {
  const { ask, stage } = a;
  if (ask.choices.length === 0) return null;
  return (
    <div role="group" aria-label="Choices" className="ml-4 flex flex-col border-b border-line">
      {ask.choices.map((choice, index) => {
        const file = ownFile(ask, index);
        const open = index === fold.open;
        const shown = file !== undefined && file === stage.focus;
        const described = !!choice.description && (file === undefined || open);
        const picked = a.picks.includes(index);
        const name = choiceName(ask, index);
        return (
          <div
            key={index}
            data-choice-open={open && file !== undefined ? "" : undefined}
            className="group relative flex flex-col border-t border-line"
          >
            <button
              type="button"
              data-choice={index}
              data-pressed={a.pressed === `choice:${index}` ? "" : undefined}
              onClick={() => fold.settled() && a.choose(index)}
              onMouseDown={ask.multi ? keepFocus : undefined}
              disabled={a.busy}
              aria-pressed={ask.multi ? picked : undefined}
              className="answer press flex min-h-12 w-full min-w-0 items-start gap-3.5 py-3 pr-3 text-left disabled:cursor-progress"
            >
              {ask.multi && <PickBox picked={picked} className="mt-0.5 size-5" />}
              <span className="w-3 shrink-0 font-mono text-base leading-6 font-semibold text-key">
                {choiceKey(index)}
              </span>
              <span className="min-w-0 flex-1">
                {/* The first line leaves room for the thumbnail and the remark button; the
                    description runs under them, to the row's end. */}
                <span
                  className={cn(
                    "flex items-baseline gap-2",
                    file !== undefined ? "pr-24" : "pr-11",
                  )}
                >
                  <span className="min-w-0 text-base leading-6 [overflow-wrap:anywhere]">
                    {name}
                  </span>
                  <PickedBy
                    ask={ask}
                    choice={index}
                    className="ml-auto max-w-[55%] min-w-0 shrink-0 self-center text-[13px]"
                  />
                </span>
                {described && (
                  <span
                    className={cn(
                      "block text-[15px] leading-[1.3] text-foreground/70 [overflow-wrap:anywhere]",
                      file !== undefined ? "mt-2.5" : "mt-1",
                    )}
                  >
                    {choice.description}
                  </span>
                )}
              </span>
            </button>
            <span className="absolute top-1 right-0 flex h-10 items-center">
              {file !== undefined && (
                <button
                  type="button"
                  aria-label={`Show ${choiceKey(index)}, ${name}`}
                  aria-pressed={shown}
                  onClick={() => onShow(index)}
                  onMouseDown={keepFocus}
                  className="flex shrink-0 touch-manipulation p-1"
                >
                  <span
                    className={cn(
                      "flex rounded-[3px] ring-offset-2 ring-offset-background",
                      shown && "ring-2 ring-foreground",
                    )}
                  >
                    <Thumb ask={ask} index={file} className="h-8 w-12" />
                  </span>
                </button>
              )}
              <RemarkButton a={a} fold={fold} index={index} className="ml-1" />
            </span>
            <RemarkLine
              a={a}
              fold={fold}
              index={index}
              hairline={ask.multi ? "ml-[60px]" : "ml-[26px]"}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Which choice is open, and whether the choices unfold at all (lib/unfold.ts). */

function useFold(
  ask: Ask,
  stage: Answers["stage"],
  box: React.RefObject<HTMLDivElement | null>,
  desk: boolean,
) {
  const described = ask.choices.some((choice) => choice.description);
  // On a phone the open choice is always the one on the stage: its thumbnail opens it.
  const phoneUnfold = ask.choices.some((_, index) => ownFile(ask, index) !== undefined);
  const [fit, setFit] = useState(FULL);
  // A new size draws again, and the box is measured after every draw, before it is painted.
  useSize(box);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    // The room: a new ask or a new window size may go back to full again.
    const room = `${ask.id} ${window.innerWidth}x${window.innerHeight}`;
    setFit((current) => nextFit(current, { ...measure(element), room }, described));
  });
  // The open choice follows the file the stage shows; ↑ and ↓ move it without the stage.
  const [open, setOpen] = useState(() => openFor(ask, stage.focus, 0));
  const [seen, setSeen] = useState(stage.focus);
  // When a row last opened: the rows below move, so a press just after it answers nothing.
  const openedAt = useRef(-Infinity);
  if (seen !== stage.focus) {
    setSeen(stage.focus);
    // A swipe on a phone's stage opens the row of the picture it brings.
    if (!desk && phoneUnfold) openedAt.current = performance.now();
    setOpen(openFor(ask, stage.focus, open));
  }
  const [moved, setMoved] = useState(0);
  const file = ownFile(ask, open);
  return {
    unfold: desk ? fit.unfold : phoneUnfold,
    open,
    moved,
    /** A row's chevron, on the desk. */
    openAt: (index: number) => {
      openedAt.current = performance.now();
      setOpen(index);
    },
    /** A phone's thumbnail: shows the choice's own file on the stage and opens the choice. It
     * never picks, and a press just after it answers nothing, as after any open. */
    show: (index: number) => {
      const tap = thumbTap(ask, index);
      if (!tap) return;
      openedAt.current = performance.now();
      stage.setFocus(tap.show);
      setOpen(tap.open);
    },
    move: (by: number) => {
      openedAt.current = performance.now();
      setOpen((current) => moveOpen(current, by, ask.choices.length));
      setMoved((count) => count + 1);
    },
    settled: () => settled(openedAt.current, performance.now()),
    /** Opens a choice to write its remark, leaving the stage as it is. */
    openTo: (index: number) => {
      openedAt.current = performance.now();
      setOpen(index);
    },
    /** Enter: shows the open choice when the stage shows another, and says whether it did. */
    showOpen: () => {
      if (!fit.unfold || stage.full !== null || stage.layout !== "flip") return false;
      if (file === undefined || file === stage.focus) return false;
      stage.setFocus(file);
      return true;
    },
  };
}
type Fold = ReturnType<typeof useFold>;

/** The desk's choices, in the column that scrolls as one. A phone draws HairlineChoices. */
function Choices({ a, fold }: { a: Answers; fold: Fold }) {
  const { ask } = a;
  if (ask.choices.length === 0) return null;
  return (
    <div className={cn("flex shrink-0 flex-col", fold.unfold ? "gap-1.5" : "gap-2")}>
      {fold.unfold ? <FoldedChoices a={a} fold={fold} /> : <ChoiceButtons a={a} fold={fold} />}
    </div>
  );
}

/**
 * A long ask's choices: each a short row, and one open, unfolded to its picture (on the desk)
 * and its whole description. A press anywhere on a row answers, its pictures too; only its
 * chevron opens it, and a press just after a row opens answers nothing, while the rows move.
 * Nothing opens on hover.
 */
function FoldedChoices({ a, fold }: { a: Answers; fold: Fold }) {
  const { ask, stage } = a;
  // A choice opened by ↑ or ↓ is brought into view once it has unfolded.
  useEffect(() => {
    if (!fold.moved) return;
    const timer = setTimeout(
      () => document.querySelector("[data-choice-open]")?.scrollIntoView({ block: "nearest" }),
      motionMs("base"),
    );
    return () => clearTimeout(timer);
  }, [fold.moved]);
  return ask.choices.map((choice, index) => {
    const file = ownFile(ask, index);
    const open = index === fold.open;
    const name = choiceName(ask, index);
    const shown = file !== undefined && stage.layout === "flip" && file === stage.focus;
    const opens = !open && (!!choice.description || file !== undefined);
    return (
      <div
        key={index}
        data-choice-open={open ? "" : undefined}
        data-pressed={a.pressed === `choice:${index}` ? "" : undefined}
        className={cn(
          "answer group flex shrink-0 flex-wrap items-start rounded-lg border",
          open ? "border-dim bg-line/50" : "border-line bg-raised",
          a.picks.includes(index) ? "border-foreground" : "has-[[data-choice]:hover]:border-dim",
        )}
      >
        <button
          type="button"
          data-choice={index}
          onClick={() => fold.settled() && a.choose(index)}
          // A click picks without taking the focus, so Enter still sends, and a line keeps it.
          onMouseDown={ask.multi ? keepFocus : undefined}
          disabled={a.busy}
          aria-pressed={ask.multi ? a.picks.includes(index) : undefined}
          className="press flex min-w-0 flex-1 flex-col text-left disabled:cursor-progress"
        >
          <span
            className={cn(
              "flex min-h-11 w-full items-center gap-3 pl-3 text-[15px]",
              !opens && "pr-3",
            )}
          >
            <Key next className="h-6 min-w-6 text-xs">
              {choiceKey(index)}
            </Key>
            <span className="hidden w-3 shrink-0 font-mono text-[15px] font-semibold text-key pointer-coarse:inline">
              {choiceKey(index)}
            </span>
            {ask.multi && <PickBox picked={a.picks.includes(index)} />}
            <span className={cn("min-w-0 truncate", open && "font-medium")}>{name}</span>
            <span className="ml-auto flex min-w-0 shrink-0 items-center gap-2 text-xs text-dim">
              <PickedBy ask={ask} choice={index} className="max-w-40 min-w-0 text-[13px]" />
              {open && ask.choices.length > 1 && (
                <span className="pointer-coarse:hidden">
                  {KEYS.openPrevious}
                  {KEYS.openNext} move{file !== undefined && !shown && ` · ${KEYS.full} shows it`}
                  {shown && " · on screen"}
                </span>
              )}
              {shown && !(open && ask.choices.length > 1) && <span>on screen</span>}
              {file !== undefined && !open && (
                <Thumb ask={ask} index={file} className="h-[27px] w-12" />
              )}
            </span>
          </span>
          <span
            inert={!open}
            style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
            className="grid w-full transition-[grid-template-rows] duration-(--motion-base) ease-(--ease-out) in-data-[input=keyboard]:transition-none motion-reduce:transition-none"
          >
            <span className="block min-h-0 overflow-hidden">
              {file !== undefined && (
                <span className="block px-3 pb-2">
                  <Thumb
                    ask={ask}
                    index={file}
                    className="h-[clamp(80px,12vh,150px)] w-full rounded-sm [&_img]:object-contain"
                  />
                </span>
              )}
              {choice.description && (
                <span className="block px-3 pb-2.5 text-sm leading-snug text-foreground/75 [overflow-wrap:anywhere]">
                  {choice.description}
                </span>
              )}
            </span>
          </span>
        </button>
        <RemarkButton a={a} fold={fold} index={index} shown={open} desk />
        {opens && (
          <button
            type="button"
            aria-label={`Show more about ${name}`}
            onClick={() => fold.openAt(index)}
            className={cn(
              "my-1.5 mr-1.5 ml-1 flex size-8 shrink-0 items-center justify-center self-start rounded-md border border-line text-dim hover:border-dim hover:bg-line hover:text-foreground",
            )}
          >
            <ChevronDown className="size-4" />
          </button>
        )}
        <RemarkLine a={a} fold={fold} index={index} />
      </div>
    );
  });
}

/** Opens the remark on a choice, and in a long ask's column unfolds that choice too. */
function remarkOn(a: Answers, fold: Fold, index: number) {
  a.remarkOn(index);
  if (fold.unfold) fold.openTo(index);
}

/**
 * The quiet button on a choice's row that writes a remark on it. It shows on the row under the
 * pointer, the open row, a row with a remark and with the keyboard's focus; a phone always shows
 * it, dim.
 */
function RemarkButton({
  a,
  fold,
  index,
  shown,
  desk,
  className,
}: {
  a: Answers;
  fold: Fold;
  index: number;
  /** Shown even without the pointer on it: the open row. */
  shown?: boolean;
  desk?: boolean;
  className?: string;
}) {
  const has = !!a.remarks.get(index)?.trim();
  const name = choiceName(a.ask, index);
  return (
    <button
      type="button"
      aria-label={`Remark on ${choiceKey(index)}, ${name}`}
      title={desk ? `Remark on ${choiceKey(index)}, picked or not (${KEYS.remark})` : undefined}
      onMouseDown={keepFocus}
      onClick={() => (a.remarking === index ? a.remarkOn(null) : remarkOn(a, fold, index))}
      disabled={a.busy}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-md hover:bg-line hover:text-foreground focus-visible:opacity-100",
        className ?? "my-1.5 ml-1 self-start",
        desk ? "size-8" : "mr-0.5 size-9",
        has || a.remarking === index ? "text-foreground" : "text-dim",
        !has &&
          a.remarking !== index &&
          !shown &&
          "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      <MessageSquareText className="size-4" />
    </button>
  );
}

/**
 * A choice's remark, under its row: the words cut short to one line, or a field while it is
 * written. In it no answer key fires; Enter and Esc leave it and keep it, and ↑ and ↓ move to
 * the choice above or below, so several are written in a row.
 */
function RemarkLine({
  a,
  fold,
  index,
  hairline,
}: {
  a: Answers;
  fold: Fold;
  index: number;
  /** A phone's row: under the choice's label, at its left edge. */
  hairline?: string;
}) {
  const text = a.remarks.get(index) ?? "";
  if (a.remarking === index) {
    return (
      <input
        data-own-keys
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the person, to write in at once
        autoFocus
        value={text}
        maxLength={2000}
        enterKeyHint="done"
        aria-label={`Remark on ${choiceKey(index)}, ${choiceName(a.ask, index)}`}
        placeholder={`A remark on ${choiceKey(index)}, picked or not`}
        onChange={(event) => a.onRemark(index, event.target.value)}
        onBlur={() => a.leaveRemark(index)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const next = index + (event.key === "ArrowUp" ? -1 : 1);
            if (next >= 0 && next < a.ask.choices.length) remarkOn(a, fold, next);
          }
        }}
        className={cn(
          "min-w-0 basis-full rounded-md border border-line bg-background px-2 py-1.5 text-sm outline-none placeholder:text-dim focus:border-dim",
          hairline ? `-mt-1.5 mr-3 mb-3 ${hairline} text-base` : "mx-2 mb-2",
        )}
      />
    );
  }
  if (!text.trim()) return null;
  return (
    <button
      type="button"
      onMouseDown={keepFocus}
      onClick={() => remarkOn(a, fold, index)}
      disabled={a.busy}
      className={cn(
        "flex min-w-0 basis-full items-center gap-1.5 text-left text-[13px] text-dim hover:text-foreground",
        hairline ? `-mt-2 mr-3 mb-3 ${hairline} text-sm` : "-mt-1 mb-1.5 px-3",
      )}
    >
      <MessageSquareText aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{text.trim()}</span>
    </button>
  );
}

function ChoiceButtons({ a, fold }: { a: Answers; fold: Fold }) {
  const { ask, stage } = a;
  return ask.choices.map((choice, index) => {
    const file = ask.files.length > 1 ? choice.file : undefined;
    const shown = file !== undefined && stage.layout === "flip" && file === stage.focus;
    const onScreen = <span className="ml-auto shrink-0 text-xs text-dim">on screen</span>;
    return (
      <div
        key={index}
        className={cn(
          "group flex w-full shrink-0 flex-wrap items-center rounded-lg border bg-raised has-[[data-choice]:active]:border-dim has-[[data-choice]:active]:bg-line",
          a.picks.includes(index)
            ? "border-foreground"
            : "border-line has-[[data-choice]:hover]:border-dim",
        )}
      >
        <button
          type="button"
          data-choice={index}
          data-pressed={a.pressed === `choice:${index}` ? "" : undefined}
          onClick={() => a.choose(index)}
          onMouseDown={ask.multi ? keepFocus : undefined}
          disabled={a.busy}
          aria-pressed={ask.multi ? a.picks.includes(index) : undefined}
          className="answer press flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-lg pl-3 text-left disabled:cursor-progress"
        >
          <Key next className="h-6 min-w-6 text-xs">
            {choiceKey(index)}
          </Key>
          <span className="hidden w-3 shrink-0 font-mono text-[15px] font-semibold text-key pointer-coarse:inline">
            {choiceKey(index)}
          </span>
          {ask.multi && <PickBox picked={a.picks.includes(index)} />}
          {/* A choice is read before it is picked: a long one wraps, never cut short. */}
          <span className="min-w-0 flex-1 py-2.5 text-[15px] leading-snug [overflow-wrap:anywhere]">
            {/* Who picked it sits on the name's line, so a view arriving never makes the row taller. */}
            <span className="flex items-baseline gap-2">
              <span className="min-w-0">{choiceName(ask, index)}</span>
              <PickedBy
                ask={ask}
                choice={index}
                className="ml-auto max-w-[60%] min-w-0 shrink-0 self-center text-[13px]"
              />
              {choice.description && shown && onScreen}
            </span>
            {choice.description && (
              <span className="mt-0.5 block text-[13px] text-dim">{choice.description}</span>
            )}
          </span>
          {shown && !choice.description && onScreen}
          {file !== undefined && <Thumb ask={ask} index={file} className="h-[27px] w-12" />}
        </button>
        <span className="self-center pr-1.5">
          <RemarkButton a={a} fold={fold} index={index} desk />
        </span>
        <RemarkLine a={a} fold={fold} index={index} />
      </div>
    );
  });
}

/** The button that sends several picks: "Send 2 picks", the page's primary button once one is
 * picked, and plainly off, saying what to do, while none is. "Pick all" sits at its right end. */
function SendPicks({ a, desk }: { a: Answers; desk?: boolean }) {
  if (!a.ask.multi) return null;
  const n = a.picks.length;
  return (
    <div className="flex shrink-0 items-stretch gap-1">
      <button
        type="button"
        onClick={a.sendPicks}
        disabled={a.busy || n === 0}
        data-pressed={a.pressed === "picks" ? "" : undefined}
        className={cn(
          "answer press flex min-h-[52px] min-w-0 flex-1 items-center gap-2 rounded-lg",
          desk ? "px-3 text-[15px]" : "justify-center px-4",
          n > 0
            ? "bg-key font-semibold text-key-foreground disabled:cursor-progress"
            : "cursor-default border border-line bg-raised text-dim",
        )}
      >
        {desk && <Key className="mr-1 h-6 min-w-6 text-xs">{KEYS.submit}</Key>}
        <Send className="size-4" />
        {n === 0 ? "Pick any, then send" : `Send ${n} ${n === 1 ? "pick" : "picks"}`}
      </button>
      {/* Beside the button that sends, where the eye is when picking several. */}
      <PickAll
        all={n === a.ask.choices.length}
        onClick={a.pickAll}
        onMouseDown={keepFocus}
        disabled={a.busy}
        k={desk ? KEYS.pickAll : undefined}
        className={desk ? undefined : "ml-1.5 border border-line px-5 text-[15px] text-foreground"}
      />
    </div>
  );
}

/** One line until the text breaks or wraps, then a box growing up to `lines`. Shift+Enter breaks the line. */
function LineField({
  a,
  lines,
  onTall,
  placeholder,
  className,
}: {
  a: Answers;
  lines: number;
  onTall: (tall: boolean) => void;
  placeholder: string;
  className: string;
}) {
  const { input, text } = a;
  const fit = useCallback(() => {
    const field = input.current;
    if (!field) return;
    const style = getComputedStyle(field);
    const line = parseFloat(style.lineHeight);
    const pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    field.style.height = "auto";
    const full = field.scrollHeight;
    const most = line * lines + pad;
    field.style.height = `${Math.min(full, most)}px`;
    field.style.overflowY = full > most ? "auto" : "hidden";
    onTall(full > line * 1.5 + pad);
  }, [input, lines, onTall]);
  // Reading scrollHeight forces layout. A live update to the queue or a menu
  // opening does not change the line. Its text, available width or font can.
  useLayoutEffect(fit, [fit, text, placeholder, className]);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    let width = field.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.offsetWidth) return;
      width = field.offsetWidth;
      fit();
    });
    observer.observe(field);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [input, fit]);
  return (
    <textarea
      ref={a.input}
      rows={1}
      value={a.text}
      maxLength={2000}
      enterKeyHint="send"
      onKeyDown={(event) => {
        // A held Enter repeats past the page's keys; it must not break the line either.
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)
          event.preventDefault();
      }}
      onChange={(event) => a.onText(event.target.value)}
      onFocus={() => a.setTyping(true)}
      onBlur={() => a.setTyping(false)}
      disabled={a.busy}
      aria-label={
        a.ask.choices.length > 0 ? "A line of text, alone or with a choice" : "Your answer"
      }
      placeholder={a.dictation.listening ? "Listening…" : placeholder}
      className={cn("block resize-none", className)}
    />
  );
}

const SIDE_COLUMN = 216;

function DeckEmpty({
  screen,
  desk,
  last,
}: {
  screen: QueueScreen;
  desk: React.ReactNode;
  last?: PutLastBack;
}) {
  const me = useMe();
  const review = can(me.data?.scopes, "review");
  const watch = can(me.data?.scopes, "watch");
  const answer = can(me.data?.scopes, "answer");
  const push = usePushState();
  const [, navigate] = useLocation();
  const { held, snoozed, paused } = screen.counts;
  // Quick asks never stand in front; while any wait, the home says so first.
  const quick = answer ? screen.counts.quick : 0;
  const quickWords = `${quick} quick ${quick === 1 ? "ask" : "asks"}`;
  const asks = useSnoozed(watch && snoozed > 0);
  const next = asks.data?.[0];
  const special = useEmptyWords(screen);
  const { page, backdrop } = useBackdrop(watch || answer);
  const [problem, setProblem] = useState<string | null>(null);
  const own = personWords(page);
  // When pause or focus empties the window, the product says so in its own
  // words with the way out; the person's words never hide that.
  const words: SceneWords = special
    ? {
        headline: special.title,
        line: special.body,
        action: (
          <>
            {special.way && (
              <button
                type="button"
                onClick={() =>
                  void takeWayOut(special.way!, () => setDeck({ menu: true })).catch((error) =>
                    setProblem(describe(error).message),
                  )
                }
                className="mt-5 min-h-[52px] self-start rounded-lg border border-line bg-raised px-6 text-base"
              >
                {special.way.label}
              </button>
            )}
            {problem && <p className="mt-2 text-sm text-danger">{problem}</p>}
          </>
        ),
      }
    : quick > 0
      ? {
          headline: `${quickWords} ${quick === 1 ? "waits" : "wait"} for you.`,
          line: "Each takes a second: a swipe or a tap.",
          action: (
            <button
              type="button"
              onClick={() => navigate("/quick")}
              className="mt-5 flex min-h-[52px] items-center gap-2 self-start rounded-lg bg-key px-6 text-base font-medium text-key-foreground active:opacity-80"
            >
              <Zap className="size-5" />
              Open Quick
            </button>
          ),
        }
      : {
          headline: own.headline,
          line:
            page?.line === undefined && push.data === "on"
              ? `${own.line} This device gets a notification when they do.`
              : own.line,
        };
  // Drawn only while the window is empty; any ask in front gets the neutral room.
  const shown = emptyRoom(screen) ? backdrop : undefined;
  const rows = [
    quick > 0 && {
      icon: <Zap />,
      name: `${quickWords} waiting`,
      hint: "a swipe or a tap each, on the Quick page",
      value: quick,
      onClick: () => navigate("/quick"),
      strong: true,
    },
    snoozed > 0 &&
      !watch && {
        icon: <Clock />,
        name: "Put back",
        hint: next ? `#${next.id} comes back ${relative(next.snoozedUntil!)}` : "with “not now”",
        value: snoozed,
      },
    review && {
      icon: <Eye />,
      name: "Held for a second look",
      hint: held > 0 ? "waiting for you to release or return" : "nothing held",
      value: held,
      onClick: () => navigate("/review"),
    },
    watch &&
      screen.counts.fyi > 0 && {
        icon: <Megaphone />,
        name: "FYI",
        hint: "what your agents did, one line each",
        value: screen.counts.fyi,
        onClick: () => navigate("/fyi"),
      },
    paused > 0 && {
      icon: <PauseCircle />,
      name: "Paused",
      hint: screen.focus ? `outside the focus on ${screen.focus}` : "in paused projects",
      value: paused,
      onClick: watch ? () => setDeck({ menu: true }) : undefined,
    },
  ];
  const lists = (
    <>
      <PutLastBackRow last={last} />
      {snoozed > 0 && watch && (
        <section aria-label="Put back">
          <ListHead right={snoozed}>Put back</ListHead>
          <PutBackList />
        </section>
      )}
      {rows.map(
        (row) =>
          row && (
            <button
              key={row.name}
              type="button"
              disabled={!row.onClick}
              onClick={row.onClick}
              className={cn(
                "flex min-h-14 w-full items-center gap-3.5 border-t border-line px-4 text-left disabled:cursor-default [&>svg]:size-5",
                "strong" in row && "min-h-16 bg-key/10 active:bg-key/20",
              )}
            >
              <span className={cn("text-dim [&>svg]:size-5", "strong" in row && "text-key")}>
                {row.icon}
              </span>
              <span
                className={cn("flex-1 text-base leading-tight", "strong" in row && "font-medium")}
              >
                {row.name}
                <br />
                <span className="text-[13px] text-dim">{row.hint}</span>
              </span>
              <span className="font-mono text-[15px] tabular">{row.value}</span>
              <ChevronRight className={cn("size-[18px] text-dim", !row.onClick && "invisible")} />
            </button>
          ),
      )}
      <div className={cn((snoozed > 0 || rows.some(Boolean)) && "border-t border-line")}>
        <LastAnswers deck={!desk} />
      </div>
    </>
  );
  if (desk) {
    return (
      <DeskFrame
        take={<EmptyScene backdrop={shown} words={words} below={<EmptyPanels />} rise />}
        column={
          <>
            <ColumnTop right="0 in front" />
            {desk}
            <div className="flex flex-col">
              <PasskeyOffer deck />
              <FirstRun deck />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{lists}</div>
            <div className="border-t border-line">
              <KeysFoot context={{ mode: "queue", choices: 0, files: 0 }} />
            </div>
            <div className="h-3 shrink-0" />
          </>
        }
      />
    );
  }
  // The picture is a band over the top; the lists start under it, never cut at the edge.
  const clear = "58%";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <EmptyScene
        className="absolute inset-0"
        backdrop={shown}
        words={words}
        deck
        rise
        footer={clear}
        below={<EmptyPanels />}
        after={
          <div className="min-h-[60%] rounded-t-xl border-t border-line bg-surface pb-[calc(0.5rem+var(--fab-room,0px)+var(--deck-bottom))]">
            <div aria-hidden className="mx-auto mt-2 h-1 w-9 rounded-full bg-line" />
            {lists}
          </div>
        }
      />
    </div>
  );
}
