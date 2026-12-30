import React, { useEffect, type ReactNode } from "react";
import { fireEvent, render as renderReact, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { ThemeNodetool } from "@nodetool-ai/ui";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";

import { TimelineBindingsContext, type TimelineBindings } from "../../src/bindings.js";
import { TrackLane } from "../../src/components/Tracks/TrackLane.js";
import english from "../../src/locales/en.js";
import {
  createTimelineInstance,
  TimelineProvider,
  useOptionalTimelineInstance,
  type TimelineInstance
} from "../../src/stores/TimelineInstance.js";
import {
  timelineTemporalOf,
  type TimelineStoreApi,
  type TimelineStoreState
} from "../../src/stores/TimelineStore.js";
import type {
  TimelineUIState,
  TimelineUIStoreApi
} from "../../src/stores/TimelineUIStore.js";
import type {
  TimelinePlaybackState,
  TimelinePlaybackStoreApi
} from "../../src/stores/TimelinePlaybackStore.js";

export { createTimelineInstance, TimelineProvider, type TimelineInstance };

let defaultInstance: TimelineInstance | null = null;
const getDefaultInstance = (): TimelineInstance =>
  (defaultInstance ??= createTimelineInstance());

const activationStack: TimelineInstance[] = [];

const currentInstance = (): TimelineInstance =>
  activationStack[activationStack.length - 1] ?? getDefaultInstance();

const useActiveInstance = (): TimelineInstance =>
  useOptionalTimelineInstance() ?? getDefaultInstance();

export const useTimelineStore = createInstanceHook<TimelineStoreState, TimelineStoreApi>(
  () => useActiveInstance().doc,
  () => currentInstance().doc
);

export const useTimelineUIStore = createInstanceHook<TimelineUIState, TimelineUIStoreApi>(
  () => useActiveInstance().ui,
  () => currentInstance().ui
);

export const useTimelinePlaybackStore = createInstanceHook<
  TimelinePlaybackState,
  TimelinePlaybackStoreApi
>(
  () => useActiveInstance().playback,
  () => currentInstance().playback
);

export const getTimelineTemporal = () => timelineTemporalOf(currentInstance().doc);

export function stub<T>(partial: Record<string, unknown>): T {
  return partial as unknown as T;
}

/** Polyfill PointerEvent and pointer capture for jsdom. */
export function installPointerEvent(): void {
  if (typeof window !== "undefined" && !window.PointerEvent) {
    Object.defineProperty(globalThis, "PointerEvent", {
      configurable: true,
      writable: true,
      value: class PointerEvent extends MouseEvent {
        readonly pointerId: number;
        readonly pointerType: string;
        readonly isPrimary: boolean;

        constructor(
          type: string,
          params: PointerEventInit & MouseEventInit = {}
        ) {
          super(type, params);
          this.pointerId = params.pointerId ?? 0;
          this.pointerType = params.pointerType ?? "";
          this.isPrimary = params.isPrimary ?? false;
        }
      }
    });
  }
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  if (typeof globalThis.ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class ResizeObserver {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      }
    });
  }
}

if (typeof globalThis.ResizeObserver === "undefined") {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  });
}

export function TimelineTestWrapper({
  children,
  instance,
  bindings
}: {
  children: ReactNode;
  instance?: TimelineInstance;
  bindings?: TimelineBindings;
}): React.JSX.Element {
  const activeInstance = instance ?? getDefaultInstance();
  const [host] = React.useState(() => createMemoryHost());
  useEffect(() => {
    activationStack.push(activeInstance);
    return () => {
      const idx = activationStack.lastIndexOf(activeInstance);
      if (idx !== -1) activationStack.splice(idx, 1);
    };
  }, [activeInstance]);
  useEffect(() => () => host.dispose(), [host]);
  return (
    <EditorHostProvider host={host}>
      <EnglishEditorLocaleProvider english={english}>
        <ThemeProvider theme={ThemeNodetool}>
          <TimelineProvider instance={activeInstance}>
            {bindings ? (
              <TimelineBindingsContext.Provider value={bindings}>
                {children}
              </TimelineBindingsContext.Provider>
            ) : (
              children
            )}
          </TimelineProvider>
        </ThemeProvider>
      </EnglishEditorLocaleProvider>
    </EditorHostProvider>
  );
}

export function renderTimeline(
  ui: ReactNode,
  options?: { instance?: TimelineInstance; bindings?: TimelineBindings }
) {
  return renderReact(
    <TimelineTestWrapper
      instance={options?.instance}
      bindings={options?.bindings}
    >
      {ui}
    </TimelineTestWrapper>
  );
}

export const makeTrack = (
  id: string,
  index: number,
  locked = false
): TimelineTrack => ({
  id,
  name: `Video ${index + 1}`,
  type: "video",
  index,
  visible: true,
  locked
});

export const makeClip = (
  id: string,
  trackId: string,
  startMs: number,
  durationMs: number,
  overrides: Partial<TimelineClip> = {}
): TimelineClip => ({
  id,
  trackId,
  name: id,
  startMs,
  durationMs,
  mediaType: "video",
  sourceType: "imported",
  status: "draft",
  locked: false,
  versions: [],
  ...overrides
});

/** 10 ms per px: the 8 px snap threshold is 80 ms. */
export const MS_PER_PX = 10;

export const clipState = (id: string) => {
  const clip = useTimelineStore.getState().clips.find((c) => c.id === id);
  if (!clip) {
    throw new Error(`clip ${id} missing`);
  }
  return {
    trackId: clip.trackId,
    startMs: clip.startMs,
    durationMs: clip.durationMs
  };
};

export function createLaneFixture(instance?: TimelineInstance) {
  const doc = instance?.doc ?? useTimelineStore;
  const ui = instance?.ui ?? useTimelineUIStore;
  const playback = instance?.playback ?? useTimelinePlaybackStore;

  const seedTimeline = (
    tracks: TimelineTrack[],
    clips: TimelineClip[],
    durationMs = 12_000
  ): void => {
    doc.setState({ tracks, clips, durationMs });
    ui.setState({
      msPerPx: MS_PER_PX,
      scrollLeftPx: 0,
      activeTool: "select",
      selectedClipIds: new Set<string>(),
      rubberBand: null,
      snapGuideMs: null,
      gestureReadout: null
    });
    playback.setState({ currentTimeMs: 0 });
  };

  const renderLanes = (
    wrap: (lanes: ReactNode) => ReactNode = (lanes) => lanes
  ) => {
    const { tracks } = doc.getState();
    return renderTimeline(
      wrap(
        <div data-timeline-lanes="true">
          {tracks.map((t) => (
            <TrackLane key={t.id} track={t} />
          ))}
        </div>
      ),
      { instance }
    );
  };
  return { seedTimeline, renderLanes };
}

export const { seedTimeline, renderLanes } = createLaneFixture();

interface PointerOptions {
  altKey?: boolean;
}

export const pressClip = (clipId: string, x: number) => {
  fireEvent.pointerDown(screen.getByTestId(`clip-${clipId}`), {
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: 20,
    pointerId: 1
  });
};

export const moveClipPointer = (
  x: number,
  { altKey = false }: PointerOptions = {}
) => {
  fireEvent.pointerMove(window, {
    buttons: 1,
    clientX: x,
    clientY: 20,
    pointerId: 1,
    altKey
  });
};

export const releaseClipPointer = () => {
  fireEvent.pointerUp(window, { pointerId: 1 });
};

export const dragClip = (
  clipId: string,
  fromX: number,
  toX: number,
  options: PointerOptions = {}
) => {
  pressClip(clipId, fromX);
  moveClipPointer(toX, options);
  releaseClipPointer();
};

export const pressHandle = (
  clipId: string,
  edge: "start" | "end",
  x: number
) => {
  const el = screen.getByTestId(`clip-trim-${edge}-${clipId}`);
  fireEvent.pointerDown(el, {
    button: 0,
    buttons: 1,
    clientX: x,
    pointerId: 1
  });
  return el;
};

export const moveHandle = (
  el: HTMLElement,
  x: number,
  { altKey = false }: PointerOptions = {}
) => {
  fireEvent.pointerMove(el, { buttons: 1, clientX: x, pointerId: 1, altKey });
};

export const releaseHandle = (el: HTMLElement) => {
  fireEvent.pointerUp(el, { pointerId: 1 });
};

export const dragHandle = (
  clipId: string,
  edge: "start" | "end",
  fromX: number,
  toX: number,
  options: PointerOptions = {}
) => {
  const el = pressHandle(clipId, edge, fromX);
  moveHandle(el, toX, options);
  releaseHandle(el);
};
