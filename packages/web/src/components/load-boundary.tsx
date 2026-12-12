import { Component, lazy, Suspense, useState, type FunctionComponent, type ReactNode } from "react";
import { describe } from "@/lib/data";
import { Plain } from "./screens";
import { Button } from "./ui/button";

/** React.lazy remembers failures too. Give each mount its own attempt, above
 * Suspense so it survives the wait. Only share a successful import. */
export function lazyView<Props extends object>(
  load: () => Promise<{ default: FunctionComponent<Props> }>,
) {
  let loaded: FunctionComponent<Props> | undefined;
  return function Deferred(props: Props) {
    const [View] = useState(
      () =>
        loaded ??
        lazy(async () => {
          const module = await load();
          loaded = module.default;
          return module;
        }),
    );
    return (
      <Suspense fallback={null}>
        <View {...props} />
      </Suspense>
    );
  };
}

/** Retry just this file or route. A missing file from an older build may
 * need a full reload to pick up its new address. */
export class LoadBoundary extends Component<
  { file?: string; children: ReactNode },
  { error: unknown }
> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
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
        {actions}
      </Plain>
    );
  }
}
