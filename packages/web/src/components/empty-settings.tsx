// Settings, Empty queue (T3): the person chooses a backdrop for each scheme,
// sees it at the real proportions of the empty area with the words over it,
// sets how it is shown, and writes their own words.
import {
  type Backdrop,
  type BackdropAnchor,
  type BackdropScheme,
  EMPTY_HEADLINE,
  EMPTY_HEADLINE_MAX,
  EMPTY_LINE,
  EMPTY_LINE_MAX,
  type EmptyPage,
  type Input as Payload,
  WORDS_CONTRAST,
} from "@showby/protocol";
import { useMutation } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { client } from "@/lib/client";
import { describe, keys, queryClient } from "@/lib/data";
import { deskColumn, deskRail } from "@/lib/layout";
import { sha256Hex } from "@/lib/sha256";
import { useDeck, useSize } from "@/lib/use-layout";
import { type BackdropLook, EmptyScene, personWords, useEmptyPage, useScheme } from "./empty";

type SetInput = Payload<"setBackdrop">;

function Problem({ error }: { error: unknown }) {
  if (!error) return null;
  const { message, hint } = describe(error);
  return (
    <p role="alert" className="text-sm text-danger">
      {message} {hint}
    </p>
  );
}

const saved = (page: EmptyPage) => queryClient.setQueryData(keys.emptyPage, page);

/** Upload a picture and make it a scheme's backdrop. */
async function choosePicture(scheme: BackdropScheme, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  if (!(await client.hasBlob(sha256))) await client.putBlob(sha256, file);
  return client.setBackdrop({ scheme, blob: sha256 });
}

/** The size of the area the empty queue fills on this device now. */
function useEmptyArea(deck: boolean): { width: number; height: number } {
  const [size, setSize] = useState(() => ({ width: innerWidth, height: innerHeight }));
  useEffect(() => {
    const update = () => setSize({ width: innerWidth, height: innerHeight });
    addEventListener("resize", update);
    return () => removeEventListener("resize", update);
  }, []);
  return deck
    ? size
    : { width: size.width - deskColumn(size.width) - deskRail(size.width), height: size.height };
}

/** The empty queue as it will look, scaled down to the width there is. */
function Preview({
  backdrop,
  page,
  onLook,
}: {
  backdrop: Backdrop | undefined;
  page: EmptyPage | undefined;
  onLook: (look: BackdropLook) => void;
}) {
  const deck = useDeck();
  const area = useEmptyArea(deck);
  const frame = useRef<HTMLDivElement>(null);
  const room = useSize(frame);
  const scale = room.width > 0 ? room.width / area.width : 0;
  const words = personWords(page);
  return (
    <div
      ref={frame}
      className="relative w-full max-w-xl overflow-hidden rounded-md border border-line"
      style={{ aspectRatio: `${area.width} / ${area.height}`, maxHeight: deck ? 420 : undefined }}
      aria-label="How the empty queue will look"
    >
      {scale > 0 && (
        <div
          className="absolute top-0 left-0 flex origin-top-left"
          style={{ width: area.width, height: area.height, transform: `scale(${scale})` }}
        >
          <EmptyScene
            backdrop={backdrop}
            words={{ headline: words.headline, line: words.line }}
            deck={deck}
            onLook={onLook}
          />
        </div>
      )}
    </div>
  );
}

const ANCHOR_NAMES: Record<BackdropAnchor, string> = {
  "top-left": "Top left",
  top: "Top",
  "top-right": "Top right",
  left: "Left",
  center: "Centre",
  right: "Right",
  "bottom-left": "Bottom left",
  bottom: "Bottom",
  "bottom-right": "Bottom right",
};
const ANCHOR_GRID: BackdropAnchor[] = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-dim">{label}</span>
      {children}
    </div>
  );
}

const SELECT =
  "h-9 rounded-md border border-line bg-raised px-2 text-sm text-foreground disabled:opacity-50";

/** The options of one scheme's picture, as simple controls. */
function Options({
  backdrop,
  look,
  disabled,
  onChange,
}: {
  backdrop: Backdrop;
  look: BackdropLook | null;
  disabled: boolean;
  onChange: (changes: Omit<SetInput, "scheme" | "blob">) => void;
}) {
  const auto = backdrop.scrim === null;
  const [scrim, setScrim] = useState(backdrop.scrim ?? look?.scrim ?? 0.5);
  useEffect(() => {
    if (backdrop.scrim !== null) setScrim(backdrop.scrim);
  }, [backdrop.scrim]);
  const contrast = look?.contrast ?? null;
  const short = contrast !== null && contrast < WORDS_CONTRAST;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[auto_auto_1fr]">
      <Field label="Fill">
        <select
          className={SELECT}
          disabled={disabled}
          value={backdrop.fit}
          onChange={(event) => onChange({ fit: event.target.value as Backdrop["fit"] })}
        >
          <option value="cover">Cover the area</option>
          <option value="contain">Show it whole</option>
        </select>
      </Field>
      <Field label="Pixels">
        <select
          className={SELECT}
          disabled={disabled}
          value={backdrop.pixels}
          onChange={(event) => onChange({ pixels: event.target.value as Backdrop["pixels"] })}
        >
          <option value="auto">Auto{look ? ` (${look.rendering} here)` : ""}</option>
          <option value="crisp">Crisp, for pixel art</option>
          <option value="smooth">Smooth, for photographs</option>
        </select>
      </Field>
      <Field label="Held at">
        <div
          role="radiogroup"
          aria-label="Where the picture is held when cropped"
          className="grid w-[84px] grid-cols-3 gap-1"
        >
          {ANCHOR_GRID.map((anchor) => (
            <button
              key={anchor}
              type="button"
              role="radio"
              aria-checked={backdrop.anchor === anchor}
              aria-label={ANCHOR_NAMES[anchor]}
              title={ANCHOR_NAMES[anchor]}
              disabled={disabled}
              onClick={() => onChange({ anchor })}
              className={cn(
                "flex size-6 items-center justify-center rounded-sm border disabled:opacity-50",
                backdrop.anchor === anchor ? "border-key bg-key/15" : "border-line bg-raised",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  backdrop.anchor === anchor ? "bg-key" : "bg-dim",
                )}
              />
            </button>
          ))}
        </div>
      </Field>
      <div className="flex flex-col gap-1.5 sm:col-span-3">
        <span className="text-xs text-dim">Under the words</span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={auto}
              disabled={disabled}
              onChange={(event) =>
                onChange({ scrim: event.target.checked ? null : (look?.scrim ?? scrim) })
              }
              className="size-4 accent-[var(--accent)]"
            />
            Auto
          </label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            disabled={disabled || auto}
            value={auto ? (look?.scrim ?? 0.5) : scrim}
            aria-label="How strongly the picture is darkened or lightened under the words"
            onChange={(event) => setScrim(Number(event.target.value))}
            onPointerUp={() => onChange({ scrim })}
            onKeyUp={() => onChange({ scrim })}
            className="w-48 accent-[var(--accent)] disabled:opacity-50"
          />
          <span className="font-mono text-xs text-dim tabular">
            {(auto ? (look?.scrim ?? 0) : scrim).toFixed(2)}
          </span>
        </div>
        {contrast !== null && !short && (
          <p className="text-xs text-dim">
            The words read at{" "}
            <span className="font-mono text-foreground">{contrast.toFixed(1)}:1</span> over this
            picture; 4.5:1 is needed.
          </p>
        )}
        {short && (
          <p role="alert" className="text-sm text-danger">
            At {backdrop.scrim?.toFixed(2)} the words read at {contrast.toFixed(1)}:1 over this
            picture, under the 4.5:1 they need to be read easily. Raise it to at least{" "}
            {look!.needed.toFixed(2)}, or set it to Auto.
          </p>
        )}
      </div>
    </div>
  );
}

/** The empty queue's section of Settings. */
export function EmptySection({ canChange }: { canChange: boolean }) {
  const page = useEmptyPage();
  const current = useScheme();
  const [tab, setTab] = useState<BackdropScheme>(current);
  const [look, setLook] = useState<BackdropLook | null>(null);
  const data = page.data;
  const own = data?.[tab];
  const shown = tab === "light" ? (data?.light ?? data?.dark) : data?.dark;
  const falls = tab === "light" && !data?.light && !!data?.dark;

  const pick = useMutation({
    mutationFn: (file: File) => choosePicture(tab, file),
    onSuccess: saved,
  });
  const change = useMutation({
    mutationFn: (changes: Omit<SetInput, "scheme" | "blob">) =>
      client.setBackdrop({ scheme: tab, ...changes }),
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: () => client.clearBackdrop({ scheme: tab }),
    onSuccess: saved,
  });
  const busy = pick.isPending || change.isPending || remove.isPending;

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label="Scheme"
        className="flex gap-1 self-start rounded-md border border-line p-0.5"
      >
        {(["dark", "light"] as const).map((scheme) => (
          <button
            key={scheme}
            type="button"
            role="tab"
            aria-selected={tab === scheme}
            onClick={() => setTab(scheme)}
            className={cn(
              "h-8 rounded-[5px] px-3 text-sm",
              tab === scheme ? "bg-raised text-foreground" : "text-dim hover:text-foreground",
            )}
          >
            {scheme === "dark" ? "Dark" : "Light"}
            {data?.[scheme] ? "" : scheme === "light" && data?.dark ? " · uses dark" : " · none"}
          </button>
        ))}
      </div>
      <Preview backdrop={shown} page={data} onLook={setLook} />
      {tab !== current && (
        <p className="text-xs text-dim">
          Shown in the theme in use now. The {tab} theme lays its own colour under the words.
        </p>
      )}
      {falls && (
        <p className="text-sm text-dim">
          The light scheme uses the dark picture. Choose one to give it its own.
        </p>
      )}
      {canChange && (
        <div className="flex flex-wrap items-center gap-2">
          <label
            className={cn(
              "flex h-9 cursor-pointer items-center rounded-md border border-line bg-raised px-3 text-sm hover:border-dim",
              busy && "pointer-events-none opacity-50",
            )}
          >
            {pick.isPending ? "Uploading…" : own ? "Choose another picture" : "Choose a picture"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) pick.mutate(file);
              }}
            />
          </label>
          {own && (
            <Button
              variant="outline"
              className="h-9 text-dim hover:text-danger"
              disabled={busy}
              onClick={() => remove.mutate()}
            >
              Remove
            </Button>
          )}
          <span className="text-xs text-dim">PNG, JPEG, WebP, AVIF or GIF, up to 8 MB.</span>
        </div>
      )}
      <Problem error={pick.error ?? change.error ?? remove.error} />
      {own && (
        <Options
          key={own.url}
          backdrop={own}
          look={look}
          disabled={!canChange || busy}
          onChange={(changes) => change.mutate(changes)}
        />
      )}
      <Words page={data} canChange={canChange} />
      {!canChange && (
        <p className="text-xs text-dim">
          Only the person changes the empty queue, with the answer scope.
        </p>
      )}
    </div>
  );
}

/** The headline and the line under it, plain text, with the built-in ones as defaults. */
function Words({ page, canChange }: { page: EmptyPage | undefined; canChange: boolean }) {
  const [headline, setHeadline] = useState(page?.headline ?? "");
  const [line, setLine] = useState(page?.line ?? "");
  useEffect(() => {
    setHeadline(page?.headline ?? "");
    setLine(page?.line ?? "");
  }, [page?.headline, page?.line]);
  const save = useMutation({
    mutationFn: (words: { headline: string | null; line: string | null }) =>
      client.setEmptyWords(words),
    onSuccess: saved,
  });
  const changed = headline !== (page?.headline ?? "") || line !== (page?.line ?? "");
  const custom = page?.headline !== undefined || page?.line !== undefined;
  return (
    <form
      className="flex flex-col gap-3 border-t border-line pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ headline: headline.trim() || null, line: line.trim() || null });
      }}
    >
      <Field label="Headline">
        <Input
          value={headline}
          disabled={!canChange}
          maxLength={EMPTY_HEADLINE_MAX}
          placeholder={EMPTY_HEADLINE}
          onChange={(event) => setHeadline(event.target.value)}
          className="h-9 max-w-md"
        />
      </Field>
      <Field label="The line under it">
        <Input
          value={line}
          disabled={!canChange}
          maxLength={EMPTY_LINE_MAX}
          placeholder={EMPTY_LINE}
          onChange={(event) => setLine(event.target.value)}
          className="h-9 max-w-xl"
        />
      </Field>
      <p className="text-xs text-dim">
        When a pause or a focus keeps asks back, the page says so in its own words instead, with the
        way out.
      </p>
      {canChange && (
        <div className="flex items-center gap-2">
          <Button
            type="submit"
            variant="outline"
            className="h-9"
            disabled={!changed || save.isPending}
          >
            Save the words
          </Button>
          {custom && (
            <Button
              type="button"
              variant="ghost"
              className="h-9 text-dim"
              disabled={save.isPending}
              onClick={() => save.mutate({ headline: null, line: null })}
            >
              Use the built-in words
            </Button>
          )}
        </div>
      )}
      <Problem error={save.error} />
    </form>
  );
}
