import React, { type ReactNode } from "react";
import {
  render as renderReact,
  renderHook as renderReactHook,
  type RenderHookOptions,
  type RenderHookResult,
  type RenderOptions,
  type RenderResult
} from "@testing-library/react";

import {
  TimelineProvider,
  useTimelineInstance
} from "../editor_host/timeline/TimelineInstance";

/** Use the same view as the test's imperative setup and teardown. */
export function TimelineTestProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const view = useTimelineInstance();
  return <TimelineProvider instance={view}>{children}</TimelineProvider>;
}

function composeWrapper(
  Custom?: React.JSXElementConstructor<{ children: ReactNode }>
): React.JSXElementConstructor<{ children: ReactNode }> {
  if (!Custom) {
    return TimelineTestProvider;
  }
  return function ComposedTimelineTestProvider({
    children
  }: {
    children: ReactNode;
  }): React.JSX.Element {
    return (
      <TimelineTestProvider>
        <Custom>{children}</Custom>
      </TimelineTestProvider>
    );
  };
}

export function render(ui: ReactNode, options?: RenderOptions): RenderResult {
  const { wrapper, ...rest } = options ?? {};
  return renderReact(ui, { wrapper: composeWrapper(wrapper), ...rest });
}

export function renderHook<Result, Props>(
  callback: (props: Props) => Result,
  options?: RenderHookOptions<Props>
): RenderHookResult<Result, Props> {
  const { wrapper, ...rest } = options ?? {};
  return renderReactHook(callback, { wrapper: composeWrapper(wrapper), ...rest });
}
