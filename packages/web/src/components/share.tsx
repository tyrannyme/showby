// Ask a friend: a link for one friend that shows them this ask, and lets them give their view.
// The person still answers. The sheet lives above the ask's screen, because sharing puts the ask
// away and the link must stay on screen to be copied.
import { type Ask, SHARE, type ShareLink, type ShareMade } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { Copy, Share2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { relative } from "@/lib/format";
import { KEYS } from "@/lib/keys";
import { useLayout } from "@/lib/use-layout";
import { useChangedBy } from "@/lib/use-motion";
import { Key } from "./key";
import { AnswerSheet, Head, HeadKey } from "./put-back";
import { shared } from "./stage";

const button =
  "answer press flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-3 text-[15px] hover:border-dim disabled:cursor-progress disabled:opacity-40 pointer-coarse:min-h-[52px]";
const quiet =
  "min-h-11 shrink-0 rounded-lg px-2.5 text-sm text-dim hover:text-foreground disabled:opacity-40";

/** The ask the sheet is open for, from wherever it was opened: the queue, Put back or Record.
 * `again` makes new links at once for the friends who have one to the ask it replaced. */
const sheet = shared<{ ask: Ask; again: boolean } | null>(null);
export const openShare = (ask: Ask, again = false) => sheet.set({ ask, again });

/** One for the whole page, for the person's devices that may answer, off their own machine. */
export function ShareSheet() {
  const open = sheet.useValue();
  const layout = useLayout();
  const instant = useChangedBy(open !== null) === "keyboard";
  return (
    <AnswerSheet
      open={open !== null}
      layout={layout}
      instant={instant}
      onClose={() => sheet.set(null)}
    >
      {open && (
        <ShareBody key={open.ask.id} ask={open.ask} again={open.again} desk={layout === "desk"} />
      )}
    </AnswerSheet>
  );
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function ShareBody({ ask: opened, again, desk }: { ask: Ask; again: boolean; desk: boolean }) {
  // The ask as it stands now: the feed marks it stale when a friend gives a view or a link changes.
  const detail = useQuery({
    queryKey: keys.ask(opened.id),
    queryFn: () => client.getAsk({ id: opened.id }),
  });
  const ask = detail.data?.ask ?? opened;
  const [name, setName] = useState("");
  // Links made while the sheet is open, by id: their address is shown only now.
  const [fresh, setFresh] = useState<Record<number, string>>({});
  // Links ended here, kept in the list so a new one is a step away.
  const [ended, setEnded] = useState<ShareLink[]>([]);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Opened to ask the same friends again: their new links are made at once, one step in all.
  const asked = useRef(false);
  useEffect(() => {
    if (!again || !opened.sharedBefore || asked.current) return;
    asked.current = true;
    void make(opened.sharedBefore);
  }, []);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const fyi = ask.kind === "fyi";
  // A closed ask takes no new link; the ones it has go on, and are ended here.
  const open = ask.state === "open" || ask.state === "unseen" || ask.state === "seen";
  const links = ask.shares ?? [];
  const rows = [
    ...links,
    ...ended.filter((link) => !links.some((live) => sameName(live.label, link.label))),
  ];

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setSaid("Copied. Send it to them however you like.");
    } catch {
      setSaid("Copy the link and send it to them.");
    }
  };

  const changed = () => {
    // The queue and the put-back list show the ask's links.
    void queryClient.invalidateQueries({ queryKey: keys.queue });
    void queryClient.invalidateQueries({ queryKey: keys.asks });
    void detail.refetch();
  };

  /** A link for each friend named; for one with a link already, that link ends first. */
  async function make(labels: string[], replacing: ShareLink[] = []) {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    try {
      for (const link of replacing) await client.revokeShare({ id: link.id });
      const made: ShareMade[] = [];
      for (const label of labels) made.push(await client.shareAsk({ id: opened.id, label }));
      setFresh((all) => ({ ...all, ...Object.fromEntries(made.map((m) => [m.share.id, m.url])) }));
      setEnded((all) => all.filter((link) => !labels.some((label) => sameName(label, link.label))));
      setName("");
      changed();
      if (made.length === 1) await copy(made[0]!.url);
    } catch (error) {
      const { message, hint } = describe(error);
      setProblem(hint ? `${message} ${hint}` : message);
    } finally {
      setBusy(false);
    }
  }

  const end = async (link: ShareLink) => {
    setProblem(null);
    try {
      await client.revokeShare({ id: link.id });
      setEnded((all) => [...all, link]);
      setSaid(
        `${link.label}'s link no longer opens.${open ? " A new link for them is one step: New link." : ""}`,
      );
      changed();
    } catch (error) {
      setProblem(describe(error).message);
    }
  };

  const before = (ask.sharedBefore ?? []).filter(
    (label) => !rows.some((link) => sameName(link.label, label)),
  );
  return (
    <div className="flex flex-col pb-1">
      <Head right={<HeadKey k={KEYS.blur}>close</HeadKey>}>
        <h2 className="text-[15px] font-medium">
          {fyi ? `Show #${ask.id} to a friend` : `Ask a friend about #${ask.id}`}
        </h2>
      </Head>
      {!open ? (
        <p className="px-4 pb-3 text-[13px] leading-snug text-dim">
          These links still show your friends this and take their view, until you end them.
        </p>
      ) : fyi ? (
        <p className="px-4 pb-3 text-[13px] leading-snug text-dim">
          A link for one friend shows them this fyi and its files, only to look at. A link works for{" "}
          {SHARE.days} days at most.
        </p>
      ) : (
        <p className="px-4 pb-3 text-[13px] leading-snug text-dim">
          A link for one friend shows them this question and its files, and lets them say what they
          would pick. You still answer; their view goes to the agent with your answer unless you
          untick it. The ask stays where it is in your queue. A link works for {SHARE.days} days at
          most.
        </p>
      )}
      {open && (
        <form
          className="flex gap-2 px-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && !busy) void make([name.trim()]);
          }}
        >
          <input
            aria-label="Your friend's name"
            placeholder="Your friend's name"
            autoFocus={desk && !again}
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-base outline-none placeholder:text-dim focus:border-key pointer-coarse:min-h-[52px]"
          />
          <button type="submit" disabled={busy || !name.trim()} className={button}>
            Make a link
          </button>
        </form>
      )}
      {said && <p className="px-4 pt-2 text-[13px] text-dim">{said}</p>}
      {problem && <p className="px-4 pt-2 text-[13px] text-danger">{problem}</p>}
      {before.length > 0 && (
        <div className="mt-3 flex min-h-12 items-center gap-3 border-t border-line pr-2 pl-4 text-[13px] text-dim">
          <span className="min-w-0 flex-1">
            #{ask.replaces} was shared with {before.join(", ")};{" "}
            {before.length === 1 ? "that link shows" : "those links show"} that version, not this
            one.
          </span>
          <button type="button" disabled={busy} className={quiet} onClick={() => void make(before)}>
            {before.length === 1 ? "New link" : "New links"}
          </button>
        </div>
      )}
      {rows.length > 0 && (
        <ul className={cn("flex flex-col", before.length === 0 && "mt-3")}>
          {rows.map((link) => {
            const live = links.includes(link);
            const view = ask.opinions?.find((each) => sameName(each.label, link.label));
            const url = fresh[link.id];
            return (
              <li key={link.id} className="flex flex-col border-t border-line">
                <div className="flex min-h-12 items-center gap-2 pr-2 pl-4">
                  <span className="min-w-0 flex-1 py-1.5">
                    <span className="block truncate text-[15px]">{link.label}</span>
                    <span className="block truncate text-xs text-dim">
                      {view ? `gave a view ${relative(view.at)} · ` : ""}
                      {live
                        ? `until ${new Date(link.expiresAt).toLocaleDateString([], { month: "short", day: "numeric" })}`
                        : "link ended"}
                    </span>
                  </span>
                  {open && (
                    <button
                      type="button"
                      disabled={busy}
                      className={quiet}
                      onClick={() => void make([link.label], live ? [link] : [])}
                    >
                      New link
                    </button>
                  )}
                  {live && (
                    <button type="button" className={quiet} onClick={() => void end(link)}>
                      End link
                    </button>
                  )}
                </div>
                {url && live && (
                  <div className="flex flex-col gap-2 px-4 pb-3">
                    <p className="truncate rounded-lg border border-line px-3 py-2 font-mono text-xs text-dim select-all">
                      {url}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        className={cn(button, "flex-1")}
                        onClick={() => void copy(url)}
                      >
                        <Copy className="size-4" /> Copy
                      </button>
                      {canShare && (
                        <button
                          type="button"
                          className={cn(button, "flex-1")}
                          onClick={() =>
                            void navigator
                              .share({ title: "What do you think?", url })
                              .catch(() => {})
                          }
                        >
                          <Share2 className="size-4" /> Send…
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-dim">
                      Shown only now: this link cannot be shown again. Lost it? Press New link for{" "}
                      {link.label}.
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** What the share control says: Ask a friend with its links, or asking the friends of a replaced
 * ask again. */
function shareWords(ask: Ask) {
  const links = ask.shares?.length ?? 0;
  const before = ask.sharedBefore ?? [];
  if (["answered", "superseded", "withdrawn"].includes(ask.state)) {
    return `${links} ${links === 1 ? "link" : "links"} to this`;
  }
  return before.length > 0
    ? `Ask ${before.join(", ")} again: ${before.length === 1 ? "a new link" : "new links"}`
    : `${ask.kind === "fyi" ? "Show a friend" : "Ask a friend"}${links > 0 ? ` · ${links} ${links === 1 ? "link" : "links"}` : ""}`;
}

/** After an ask that replaced a shared one: which friends have a link to that one only. */
export function SharedBefore({ ask }: { ask: Ask }) {
  const before = ask.sharedBefore ?? [];
  if (before.length === 0) return null;
  return (
    <p className="mt-2 text-[13px] leading-snug text-dim">
      #{ask.replaces} was shared with {before.join(", ")}; this ask replaced it, and{" "}
      {before.length === 1 ? "that link still shows" : "those links still show"} the earlier one.
    </p>
  );
}

/** Under the question: opens the sheet, and says how many links it has. After an ask that replaced a
 * shared one, it names those friends, and asks them again in one step. */
export function ShareButton({ ask, onShare }: { ask: Ask; onShare: (again?: boolean) => void }) {
  return (
    <>
      <SharedBefore ask={ask} />
      <button
        type="button"
        onClick={() => onShare((ask.sharedBefore?.length ?? 0) > 0)}
        className="mt-2 -ml-1 flex min-h-9 items-center gap-2 rounded-md px-1 text-[13px] text-dim hover:text-foreground"
      >
        <UserRound className="size-4" />
        {shareWords(ask)}
        <Key>{KEYS.share}</Key>
      </button>
    </>
  );
}

/** The same control as a quiet icon, for a phone's line under the take: its words are its label,
 * and the count of links sits at its corner. */
export function ShareIcon({ ask, onShare }: { ask: Ask; onShare: (again?: boolean) => void }) {
  const links = ask.shares?.length ?? 0;
  const words = shareWords(ask);
  return (
    <button
      type="button"
      aria-label={words}
      title={`${words} (${KEYS.share})`}
      onClick={() => onShare((ask.sharedBefore?.length ?? 0) > 0)}
      className="relative flex size-11 shrink-0 items-center justify-center text-dim hover:text-foreground"
    >
      <UserRound className="size-[19px]" />
      {links > 0 && (
        <span
          aria-hidden
          className="absolute top-1.5 right-1 font-mono text-[11px] leading-none text-foreground tabular"
        >
          {links}
        </span>
      )}
    </button>
  );
}
