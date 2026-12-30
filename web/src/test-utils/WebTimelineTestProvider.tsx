import React from "react";
import { MemoryRouter } from "react-router-dom";
import { TimelineProvider } from "../editor_host/timeline/TimelineInstance";
import { WebTimelineBindings } from "../editor_host/timeline/WebTimelineBindings";

export function WebTimelineTestBindings({ children }: React.PropsWithChildren): React.JSX.Element {
  return (
    <MemoryRouter>
      <WebTimelineBindings>{children}</WebTimelineBindings>
    </MemoryRouter>
  );
}

/** Mount the web actions and panels in tests that exercise app integrations. */
export function WebTimelineTestProvider({
  children,
  ...props
}: React.ComponentProps<typeof TimelineProvider>): React.JSX.Element {
  return (
    <TimelineProvider {...props}>
      <WebTimelineTestBindings>{children}</WebTimelineTestBindings>
    </TimelineProvider>
  );
}
