// Ask a friend: a link for one friend that shows them this ask, and lets them give their view.
// The person still answers. The sheet lives above the ask's screen, because sharing puts the ask
// away and the link must stay on screen to be copied.
import { type Ask, SHARE, type ShareLink, type ShareMade } from "@showby/protocol";
import { cn } from "cn";
import { Copy, Share2, UserRound } from "lucide-react";
import { useState } from "react";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { KEYS } from "@/lib/keys";
import { useChangedBy } from "@/lib/use-motion";
import { Key } from "./key";
import { AnswerSheet, Head, HeadKey, type PutBackLayout } from "./put-back";

const button =
  "answer press flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-3 text-[15px] hover:border-dim disabled:cursor-progress disabled:opacity-40 pointer-coarse:min-h-[52px]";

export function ShareSheet({
  ask,
  layout,
  onClose,
}: {
  ask: Ask | null;
  layout: PutBackLayout;
  onClose: () => void;
}) {
  const open = ask !== null;
  const instant = useChangedBy(open) === "keyboard";
  return (
    <AnswerSheet open={open} layout={layout} instant={instant} onClose={onClose}>
      {ask && <ShareBody key={ask.id} ask={ask} desk={layout === "desk"} />}
    </AnswerSheet>
  );
}

function ShareBody({ ask, desk }: { ask: Ask; desk: boolean }) {
  const [name, setName] = useState("");
  const [links, setLinks] = useState<ShareLink[]>(ask.shares ?? []);
  const [made, setMade] = useState<ShareMade | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setSaid("Copied. Send it to them however you like.");
    } catch {
      setSaid("Copy the link above and send it to them.");
    }
  };

  const make = async () => {
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const link = await client.shareAsk({ id: ask.id, label });
      setMade(link);
      setLinks((all) => [...all, link.share]);
      setName("");
      // Sharing puts the ask away; the queue shows the next one behind this sheet.
      void queryClient.invalidateQueries({ queryKey: keys.queue });
      await copy(link.url);
    } catch (error) {
      const { message, hint } = describe(error);
      setProblem(hint ? `${message} ${hint}` : message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (link: ShareLink) => {
    setProblem(null);
    try {
      await client.revokeShare({ id: link.id });
      setLinks((all) => all.filter((each) => each.id !== link.id));
      if (made?.share.id === link.id) setMade(null);
      setSaid(`${link.label}'s link no longer works.`);
    } catch (error) {
      setProblem(describe(error).message);
    }
  };

  return (
    <div className="flex flex-col pb-1">
      <Head right={<HeadKey k={KEYS.blur}>close</HeadKey>}>
        <h2 className="text-[15px] font-medium">Ask a friend about #{ask.id}</h2>
      </Head>
      <p className="px-4 pb-3 text-[13px] leading-snug text-dim">
        A link for one friend shows them this question and its files, and lets them say what they
        would pick. You still answer; nothing they say reaches the agent. The ask is put back until
        the first view comes, or for a day. A link works for {SHARE.days} days at most.
      </p>
      <form
        className="flex gap-2 px-4"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <input
          aria-label="Your friend's name"
          placeholder="Your friend's name"
          autoFocus={desk}
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-base outline-none placeholder:text-dim focus:border-key pointer-coarse:min-h-[52px]"
        />
        <button type="submit" disabled={busy || !name.trim()} className={button}>
          Make a link
        </button>
      </form>
      {made && (
        <div className="mt-3 flex flex-col gap-2 px-4">
          <p className="truncate rounded-lg border border-line px-3 py-2 font-mono text-xs text-dim select-all">
            {made.url}
          </p>
          <div className="flex gap-2">
            <button type="button" className={cn(button, "flex-1")} onClick={() => copy(made.url)}>
              <Copy className="size-4" /> Copy
            </button>
            {canShare && (
              <button
                type="button"
                className={cn(button, "flex-1")}
                onClick={() =>
                  void navigator
                    .share({ title: "What do you think?", url: made.url })
                    .catch(() => {})
                }
              >
                <Share2 className="size-4" /> Send…
              </button>
            )}
          </div>
        </div>
      )}
      {said && <p className="px-4 pt-2 text-[13px] text-dim">{said}</p>}
      {problem && <p className="px-4 pt-2 text-[13px] text-danger">{problem}</p>}
      {links.length > 0 && (
        <ul className="mt-3 flex flex-col">
          {links.map((link) => (
            <li
              key={link.id}
              className="flex min-h-12 items-center gap-3 border-t border-line pr-2 pl-4"
            >
              <span className="min-w-0 flex-1 truncate text-[15px]">{link.label}</span>
              <span className="shrink-0 text-xs text-dim">
                {ask.opinions?.some((each) => each.share === link.id) ? "gave a view · " : ""}
                until{" "}
                {new Date(link.expiresAt).toLocaleDateString([], {
                  month: "short",
                  day: "numeric",
                })}
              </span>
              <button
                type="button"
                className="min-h-11 shrink-0 rounded-lg px-3 text-sm text-dim hover:text-foreground"
                onClick={() => void revoke(link)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Under the question: opens the sheet, and says who it waits on. */
export function ShareButton({ ask, onShare }: { ask: Ask; onShare: () => void }) {
  const links = ask.shares?.length ?? 0;
  return (
    <button
      type="button"
      onClick={onShare}
      className="mt-2 -ml-1 flex min-h-9 items-center gap-2 rounded-md px-1 text-[13px] text-dim hover:text-foreground"
    >
      <UserRound className="size-4" />
      {links > 0 ? `Ask a friend · ${links} ${links === 1 ? "link" : "links"}` : "Ask a friend"}
      <Key>{KEYS.share}</Key>
    </button>
  );
}
