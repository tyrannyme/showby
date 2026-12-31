import { Component, lazy, Suspense, useState, type FunctionComponent, type ReactNode } from "react";
import { describe } from "@/lib/data";
import { whereItStopped } from "@/lib/where";
import { Plain } from "./screens";
import { Button } from "./ui/button";

/** React.lazy remembers failures too. Give each mount its own attempt, above
 * Suspense so it survives the wait. Only share a successful import. */
export function lazyView<Props extends object>(
  load: () => Promise<{ default: FunctionComponent<Props> }>,
  fallback: ReactNode = null,
) {
  let loaded: FunctionComponent<Props> | undefined;
  let loading: ReturnType<typeof load> | undefined;
  function preload() {
    return (loading ??= load()
      .then((module) => {
        loaded = module.default;
        return module;
      })
      .catch((error) => {
        loading = undefined;
        throw error;
      }));
  }
  function Deferred(props: Props) {
    const [View] = useState(() => loaded ?? lazy(preload));
    return (
      <Suspense fallback={fallback}>
        <View {...props} />
      </Suspense>
    );
  }
  return Object.assign(Deferred, { preload });
}

interface BoundaryProps {
  file?: string;
  /** A new value clears the error, as moving to another address does. */
  reset?: unknown;
  /** The ask on screen, read when the screen stops, before it is taken down. */
  front?: () => number | null;
  children: ReactNode;
}

interface BoundaryState {
  error: unknown;
  reset: unknown;
  /** Where it stopped, in words to pass on. */
  where?: string;
}

/** Retry just this file or route. A missing file from an older build may
 * need a full reload to pick up its new address. */
export class LoadBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, reset: this.props.reset };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  // Read before the screen is taken down, while the ask on it is still known.
  override componentDidCatch() {
    const where = whereItStopped({
      path: location.pathname,
      front: this.props.front?.() ?? null,
      width: window.innerWidth,
      height: window.innerHeight,
    });
    if (where !== this.state.where) this.setState({ where });
  }

  // In render, not componentDidUpdate: a page kept hidden renders without its
  // lifecycle methods, and must still come back working.
  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState) {
    return props.reset === state.reset ? null : { error: null, reset: props.reset };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    const actions = (
      <div className="flex gap-2">
        <Button variant="outline" size="lg" onClick={() => this.setState({ error: null })}>
          Try again
        </Button>
        <Button variant="ghost" size="lg" onClick={() => location.reload()}>
          Reload Showby
        </Button>
      </div>
    );
    if (this.props.file !== undefined) {
      return (
        <div className="flex size-full flex-col items-center justify-center gap-2 overflow-auto p-4 text-center">
          <p role="alert" className="break-all">
            Could not show {this.props.file}.
          </p>
          {actions}
        </div>
      );
    }
    return (
      <Plain title="This screen stopped working">
        <p className="text-dim">{describe(this.state.error).message}</p>
        {this.state.where && <p className="text-xs text-dim">{this.state.where}</p>}
        {actions}
      </Plain>
    );
  }
}
