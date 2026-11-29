// The answers (R3) as large keyed buttons, with the text line (R4).
import type { Ask } from "@showby/protocol";
import { cn } from "cn";
import { forwardRef } from "react";
import { choiceKey, choiceName, KEYS } from "@/lib/keys";
import { Key } from "./key";

export interface AnswerBarProps {
  ask: Ask;
  text: string;
  onText: (text: string) => void;
  onChoice: (index: number) => void;
  onNone: () => void;
  onNotNow: () => void;
  onSubmitText: () => void;
  busy: boolean;
  /** True while the text line has focus. */
  typing: boolean;
  onTyping: (typing: boolean) => void;
}

function Answer({
  k,
  children,
  onClick,
  disabled,
  quiet,
  plainKey,
  className,
}: {
  k: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled: boolean;
  quiet?: boolean;
  plainKey?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex min-h-12 min-w-0 items-center gap-3 rounded-md border border-line bg-raised px-3 text-left text-[15px] transition-colors hover:border-dim disabled:opacity-50 md:min-h-11",
        quiet && "bg-transparent text-dim hover:text-foreground",
        className,
      )}
    >
      <Key next={!quiet && !plainKey} className="h-6 min-w-6 text-xs">
        {k}
      </Key>
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

export const AnswerBar = forwardRef<HTMLInputElement, AnswerBarProps>(
  function AnswerBar(props, ref) {
    const { ask, text, busy, typing } = props;
    const withText = text.trim() !== "";
    return (
      <div className="flex flex-col gap-2">
        {ask.choices.length > 0 && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]">
            {ask.choices.map((choice, index) => (
              <Answer
                key={index}
                k={choiceKey(index)}
                onClick={() => props.onChoice(index)}
                disabled={busy}
              >
                {choiceName(ask, index)}
                {choice.file !== undefined && ask.files.length > 1 && (
                  <span className="ml-2 font-mono text-xs text-dim">file {choice.file + 1}</span>
                )}
              </Answer>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-2 md:flex-row">
          {ask.choices.length > 0 && (
            <Answer
              k={KEYS.none}
              onClick={props.onNone}
              disabled={busy}
              plainKey
              className="md:w-52"
            >
              None of these
            </Answer>
          )}
          <label
            className={cn(
              "flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-md border bg-raised px-3 md:min-h-11",
              typing ? "border-key" : "border-line",
            )}
          >
            <Key className="h-6 min-w-6 text-xs">{KEYS.text}</Key>
            <input
              ref={ref}
              value={text}
              onChange={(event) => props.onText(event.target.value)}
              onFocus={() => props.onTyping(true)}
              onBlur={() => props.onTyping(false)}
              disabled={busy}
              maxLength={2000}
              enterKeyHint="send"
              placeholder={
                ask.choices.length > 0 ? "A line of text, alone or with a choice" : "Your answer"
              }
              className="h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-dim"
            />
            {typing && (
              <span className="hidden shrink-0 items-center gap-1.5 text-xs text-dim lg:flex pointer-coarse:hidden">
                <Key>{KEYS.submit}</Key> send
                {ask.choices.length > 0 && (
                  <>
                    <Key>Alt</Key>+<Key>A</Key> with a choice
                  </>
                )}
                <Key>{KEYS.blur}</Key> leave
              </span>
            )}
            <button
              type="button"
              onClick={props.onSubmitText}
              disabled={busy || !withText}
              className="shrink-0 rounded-sm px-2 py-1 text-xs text-dim hover:text-foreground disabled:opacity-40 md:hidden"
            >
              Send
            </button>
          </label>
          <Answer
            k={KEYS.notNow}
            onClick={props.onNotNow}
            disabled={busy}
            quiet
            className="md:w-40"
          >
            Not now
          </Answer>
        </div>
      </div>
    );
  },
);
