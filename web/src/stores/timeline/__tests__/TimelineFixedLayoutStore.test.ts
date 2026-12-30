import { act, renderHook } from "@testing-library/react";

import useAuth from "../../useAuth";
import { createDockLayoutStore, type DockLayoutStorage } from "../../dock/DockLayoutStore";
import { timelineDockLayoutModel } from "@nodetool-ai/timeline-editor/stores/TimelineDockLayout";
import {
  timelineEditorModeKey,
  useTimelineEditorModeStore
} from "../../../editor_host/timeline/TimelineEditorMode";
import {
  DEFAULT_FIXED_PANE_SIZES,
  hasCustomizedTimelineDockLayout,
  resolveInitialTimelineLayout,
  timelineWorkspaceLayoutKey,
  useTimelineFixedLayout,
  useTimelineFixedLayoutStore
} from "../../../editor_host/timeline/stores/TimelineFixedLayoutStore";

jest.mock("../../useAuth", () => {
  const { create } = jest.requireActual("zustand");
  const store = create(() => ({ user: null as { id: string } | null }));
  return { __esModule: true, default: store };
});

const signIn = (id: string | null) => {
  (useAuth as unknown as { setState: (s: unknown) => void }).setState({
    user: id === null ? null : { id }
  });
};

function memoryStorage(
  initial: Record<string, string> = {}
): { storage: DockLayoutStorage; data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      }
    }
  };
}

describe("TimelineFixedLayoutStore migration guardrail (T1)", () => {
  it("keeps users with no dock layout in Simple by default (or Edit if legacy expert)", () => {
    const empty = memoryStorage();
    expect(hasCustomizedTimelineDockLayout("alice", empty.storage)).toBe(false);
    expect(resolveInitialTimelineLayout("alice", empty.storage)).toBe("simple");

    const legacyExpert = memoryStorage({
      [timelineEditorModeKey("alice")]: "expert"
    });
    expect(resolveInitialTimelineLayout("alice", legacyExpert.storage)).toBe("edit");
  });

  it("keeps users whose saved dock layout matches its built-in preset in fixed Edit", () => {
    const { storage } = memoryStorage();
    const dock = createDockLayoutStore(
      timelineDockLayoutModel,
      { userId: "alice" },
      storage
    );
    dock.getState().selectLayout("Editing");
    expect(hasCustomizedTimelineDockLayout("alice", storage)).toBe(false);
    storage.setItem(timelineEditorModeKey("alice"), "expert");
    expect(resolveInitialTimelineLayout("alice", storage)).toBe("edit");
  });

  it("opens users with a customized dock layout in Custom (dockable) so their arrangement survives", () => {
    const { storage } = memoryStorage();
    const dock = createDockLayoutStore(
      timelineDockLayoutModel,
      { userId: "alice" },
      storage
    );
    dock.getState().dispatch({ type: "resize", region: "left", size: 420 });
    expect(hasCustomizedTimelineDockLayout("alice", storage)).toBe(true);
    expect(resolveInitialTimelineLayout("alice", storage)).toBe("custom");
  });

  it("opens users with an active saved custom dock layout in Custom (dockable)", () => {
    const { storage } = memoryStorage();
    const dock = createDockLayoutStore(
      timelineDockLayoutModel,
      { userId: "alice" },
      storage
    );
    dock.getState().saveLayout("Color Suite");
    expect(hasCustomizedTimelineDockLayout("alice", storage)).toBe(true);
    expect(resolveInitialTimelineLayout("alice", storage)).toBe("custom");
  });

  it("respects an explicit workspace choice once the user picks a fixed preset", () => {
    const { storage } = memoryStorage();
    const dock = createDockLayoutStore(
      timelineDockLayoutModel,
      { userId: "alice" },
      storage
    );
    dock.getState().dispatch({ type: "resize", region: "right", size: 440 });
    storage.setItem(timelineWorkspaceLayoutKey("alice"), "edit");
    expect(resolveInitialTimelineLayout("alice", storage)).toBe("edit");
  });
});

describe("useTimelineFixedLayout per-preset pane sizes", () => {
  beforeEach(() => {
    localStorage.clear();
    useTimelineFixedLayoutStore.setState({ layouts: {}, sizes: {} });
    useTimelineEditorModeStore.setState({ modes: {} });
    signIn("alice");
  });

  it("persists pane sizes independently per fixed preset", () => {
    const { result } = renderHook(() => useTimelineFixedLayout());
    expect(result.current.layout).toBe("simple");
    expect(result.current.sizes).toEqual(DEFAULT_FIXED_PANE_SIZES.simple);

    act(() => result.current.setPaneSize({ rightWidthPx: 410, tracksHeightPx: 360 }));
    expect(result.current.sizes.rightWidthPx).toBe(410);
    expect(result.current.sizes.tracksHeightPx).toBe(360);

    act(() => result.current.setLayout("edit"));
    expect(result.current.layout).toBe("edit");
    expect(result.current.sizes).toEqual(DEFAULT_FIXED_PANE_SIZES.edit);

    act(() => result.current.setPaneSize({ rightWidthPx: 460 }));
    act(() => result.current.setLayout("simple"));
    expect(result.current.sizes.rightWidthPx).toBe(410);

    // Reload from localStorage
    act(() => useTimelineFixedLayoutStore.setState({ layouts: {}, sizes: {} }));
    const { result: reloaded } = renderHook(() => useTimelineFixedLayout());
    expect(reloaded.current.layout).toBe("simple");
    expect(reloaded.current.sizes.rightWidthPx).toBe(410);
    expect(reloaded.current.sizes.tracksHeightPx).toBe(360);
  });
});
