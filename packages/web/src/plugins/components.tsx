// Thin React shells around plugin mount functions. Each plugin part gets its
// own element, an error boundary, and guarded calls in and out (X6).
import type { Playback, ViewerContext } from "@showby/plugin";
import type { Ask, TakeFile, VerdictInput } from "@showby/protocol";
import { client, onEvent } from "@/lib/client";
import { Component, useEffect, useRef, type ReactNode } from "react";
import { guardPlayback, guardSubscribe, mountPart } from "./guard.ts";
import { host, onAppearance, usePluginEntries } from "./hooks.ts";
import { controlsFor, customVerdict, panelsFor, resolveViewer, type Mount } from "./registry.ts";

/** Keeps a part of a plugin from taking the page down with it during render. */
class Boundary extends Component<
  { pluginId: string; fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    host.fail(this.props.pluginId, error);
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * Gives a plugin its own element inside a React-owned box, so the plugin may
 * do what it likes to it. Mounts once; the caller remounts by changing `key`.
 */
function Host(props: { className?: string; mount: (element: HTMLElement) => () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const mount = useRef(props.mount);
  useEffect(() => {
    const parent = box.current;
    if (!parent) return;
    const element = document.createElement("div");
    element.style.display = "contents";
    parent.appendChild(element);
    const cleanup = mount.current(element);
    return () => {
      cleanup();
      element.remove();
    };
  }, []);
  return <div ref={box} className={props.className} />;
}

/** A small number per Playback object, so a new transport remounts its plugins. */
const playbackIds = new WeakMap<Playback, number>();
let lastPlaybackId = 0;
function playbackId(playback: Playback) {
  let id = playbackIds.get(playback);
  if (id === undefined) playbackIds.set(playback, (id = ++lastPlaybackId));
  return id;
}

const failer = (pluginId: string) => (error: unknown) => host.fail(pluginId, error);

/** Shows a file with a plugin's viewer when one is enabled for its kind, else `fallback`. */
export function PluginViewer(props: {
  ask: Ask;
  file: TakeFile;
  url: string;
  playback: Playback;
  focused: boolean;
  fallback: ReactNode;
}): ReactNode {
  const match = resolveViewer(usePluginEntries(), props.file.kind);
  if (!match || match.state === "loading") return props.fallback;
  // The note sits inside the viewer's box, under the plain view, so it never
  // spills over the transport below.
  const failed = (
    <div className="flex size-full flex-col">
      <div className="relative min-h-0 flex-1">{props.fallback}</div>
      <p className="shrink-0 px-2 py-1 text-xs text-muted-foreground" role="status">
        The {match.entry.plugin.manifest.name} plugin failed, so this is the plain view.
      </p>
    </div>
  );
  if (match.state === "failed") return failed;
  const pluginId = match.entry.plugin.manifest.id;
  const key = [pluginId, props.ask.id, props.file.index, props.file.blob, props.url].join(":");
  return (
    <Boundary key={key} pluginId={pluginId} fallback={failed}>
      <Viewer
        key={`${key}:${playbackId(props.playback)}`}
        {...props}
        pluginId={pluginId}
        mount={match.mount}
      />
    </Boundary>
  );
}

function Viewer(props: {
  pluginId: string;
  mount: Mount<"viewers">;
  ask: Ask;
  file: TakeFile;
  url: string;
  playback: Playback;
  focused: boolean;
}) {
  const listeners = useRef(new Set<() => void>());
  const context = useRef<ViewerContext | null>(null);
  const notify = () => {
    for (const listener of Array.from(listeners.current)) listener();
  };

  useEffect(() => {
    if (!context.current || context.current.focused === props.focused) return;
    context.current.focused = props.focused;
    notify();
  }, [props.focused]);

  return (
    <Host
      className="h-full w-full"
      mount={(element) => {
        const onError = failer(props.pluginId);
        const offAppearance = onAppearance(notify);
        const cleanup = mountPart(
          props.mount,
          element,
          (subscriptions): ViewerContext =>
            (context.current = {
              ask: props.ask,
              file: props.file,
              url: props.url,
              playback: guardPlayback(props.playback, onError, subscriptions),
              focused: props.focused,
              subscribe: guardSubscribe(
                (listener: () => void) => {
                  listeners.current.add(listener);
                  return () => listeners.current.delete(listener);
                },
                onError,
                subscriptions,
              ),
            }),
          onError,
        );
        return () => {
          offAppearance();
          cleanup();
          context.current = null;
        };
      }}
    />
  );
}

/** The plugin controls that apply to the ask. Answers arrive through `onAnswer`. */
export function PluginControls(props: {
  ask: Ask;
  playback: Playback;
  onAnswer: (verdict: VerdictInput) => Promise<void>;
}): ReactNode {
  const onAnswer = useRef(props.onAnswer);
  onAnswer.current = props.onAnswer;
  const controls = controlsFor(usePluginEntries(), props.ask);
  if (controls.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-plugin-controls="">
      {controls.map(({ entry, control, id, mount }) => {
        const pluginId = entry.plugin.manifest.id;
        const onError = failer(pluginId);
        return (
          <Boundary
            key={`${id}:${props.ask.id}:${playbackId(props.playback)}`}
            pluginId={pluginId}
            fallback={null}
          >
            <Host
              mount={(element) =>
                mountPart(
                  mount,
                  element,
                  (subscriptions) => ({
                    ask: props.ask,
                    playback: guardPlayback(props.playback, onError, subscriptions),
                    fileUrl: (index: number) => client.fileUrl(props.ask.id, index),
                    answer: async (value: unknown, text?: string) =>
                      onAnswer.current(customVerdict(pluginId, control, value, text)),
                  }),
                  onError,
                )
              }
            />
          </Boundary>
        );
      })}
    </div>
  );
}

/** Plugin panels in a slot. For a page, pass the id from `usePluginPages`. */
export function PluginPanels(props: {
  slot: "queue.side" | "queue.empty" | "ask.below" | "page";
  ask?: Ask;
  panelId?: string;
}): ReactNode {
  const panels = panelsFor(usePluginEntries(), props.slot, props.panelId);
  if (panels.length === 0) return null;
  return (
    <>
      {panels.map(({ entry, panel, id, mount }) => {
        const pluginId = entry.plugin.manifest.id;
        const onError = failer(pluginId);
        return (
          <Boundary key={`${id}:${props.ask?.id ?? ""}`} pluginId={pluginId} fallback={null}>
            <section aria-label={panel.name} data-plugin-panel={id}>
              <Host
                mount={(element) =>
                  mountPart(
                    mount,
                    element,
                    (subscriptions) => ({
                      client,
                      ask: props.ask,
                      onEvent: guardSubscribe(onEvent, onError, subscriptions),
                    }),
                    onError,
                  )
                }
              />
            </section>
          </Boundary>
        );
      })}
    </>
  );
}
