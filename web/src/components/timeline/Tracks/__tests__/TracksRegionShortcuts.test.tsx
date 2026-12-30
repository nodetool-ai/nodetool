/**
 * TracksRegion keyboard QoL shortcuts:
 *   Ctrl/Cmd+A  → select every clip
 *   Escape      → clear selection + return to the select tool
 *   + / -       → zoom in / out
 *
 * The shortcuts are registered at the window level, so the events are fired on
 * `window` rather than a specific element. Store state is seeded AFTER render
 * so `getState()` routes to the mounted provider's instance (not the default).
 */
import { describe, it, expect, jest, afterEach } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";

import { createTimelineInstance as createPortableInstance } from "@nodetool-ai/timeline-editor/instance";
import { WebTimelineTestProvider } from "../../../../test-utils/WebTimelineTestProvider";
import mockTheme from "../../../../__mocks__/themeMock";
import { TracksRegion } from "@nodetool-ai/timeline-editor/tracks";
import {
  createTimelineInstance,
  getTimelineTemporal
} from "../../../../editor_host/timeline/TimelineInstance";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useTimelineUIStore } from "../../../../editor_host/timeline/TimelineUIStore";

import { useSettingsStore } from "../../../../stores/SettingsStore";
import { useTimelinePlaybackStore } from "../../../../editor_host/timeline/TimelinePlaybackStore";
import { usePanelStore } from "../../../../stores/PanelStore";
import { revealAssetInExplorer } from "../../../../stores/AssetGridStore";
import type { Asset } from "../../../../stores/ApiTypes";

afterEach(() => {
  useSettingsStore.getState().updateSettings({ timelineKeyboardPreset: "premiere" });
  usePanelStore.getState().setActiveView("documents");
});

jest.mock("../../../../lib/rest-fetch", () => ({
  restFetch: jest.fn()
}));

/** Render the region, then seed three clips and a clean UI baseline into the
 *  mounted instance's stores. */
const setup = () => {
  const result = render(
    <ThemeProvider theme={mockTheme}>
      <WebTimelineTestProvider>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
    </ThemeProvider>
  );
  act(() => {
    useTimelineStore.getState().reset();
    useTimelineStore.getState().addClips([
      makeClip({ trackId: "t1", name: "a", startMs: 0, durationMs: 1000 }),
      makeClip({ trackId: "t1", name: "b", startMs: 2000, durationMs: 1000 }),
      makeClip({ trackId: "t1", name: "c", startMs: 5000, durationMs: 1000 })
    ]);
    useTimelineUIStore.getState().setSelection([]);
    useTimelineUIStore.getState().setActiveTool("select");
    useTimelineUIStore.getState().setZoom(10);
  });
  return result;
};

describe("TracksRegion keyboard shortcuts", () => {
  it("Ctrl+A selects every clip", () => {
    setup();
    act(() => {
      fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    });
    expect(useTimelineUIStore.getState().selectedClipIds.size).toBe(3);
  });

  it("Escape clears the selection", () => {
    setup();
    act(() => {
      fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    });
    expect(useTimelineUIStore.getState().selectedClipIds.size).toBe(3);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useTimelineUIStore.getState().selectedClipIds.size).toBe(0);
  });

  it("Escape returns to the select tool", () => {
    setup();
    act(() => {
      useTimelineUIStore.getState().setActiveTool("cut");
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useTimelineUIStore.getState().activeTool).toBe("select");
  });

  it("+ zooms in (msPerPx decreases) and - zooms out", () => {
    setup();
    const start = useTimelineUIStore.getState().msPerPx;
    act(() => {
      fireEvent.keyDown(window, { key: "=" });
    });
    const zoomedIn = useTimelineUIStore.getState().msPerPx;
    expect(zoomedIn).toBeLessThan(start);
    act(() => {
      fireEvent.keyDown(window, { key: "-" });
    });
    expect(useTimelineUIStore.getState().msPerPx).toBeGreaterThan(zoomedIn);
  });

  it("? opens the keyboard-shortcut reference", () => {
    const { queryByText, getByText } = setup();
    expect(queryByText("Keyboard shortcuts")).toBeNull();
    act(() => {
      fireEvent.keyDown(window, { key: "?" });
    });
    expect(getByText("Keyboard shortcuts")).toBeTruthy();
  });

  it("? opens the reference even on AltGr layouts (Ctrl+Alt produce ?)", () => {
    const { getByText } = setup();
    act(() => {
      fireEvent.keyDown(window, { key: "?", ctrlKey: true, altKey: true });
    });
    expect(getByText("Keyboard shortcuts")).toBeTruthy();
  });

  it("? ignores auto-repeat so a held key doesn't flip the dialog", () => {
    const { getByText } = setup();
    act(() => {
      fireEvent.keyDown(window, { key: "?" });
    });
    expect(getByText("Keyboard shortcuts")).toBeTruthy();
    // A held key streams repeat events; none should toggle the dialog closed.
    act(() => {
      fireEvent.keyDown(window, { key: "?", repeat: true });
      fireEvent.keyDown(window, { key: "?", repeat: true });
    });
    expect(getByText("Keyboard shortcuts")).toBeTruthy();
  });

  it("does not open the shortcut reference while typing in an input", () => {
    const { container, queryByText } = setup();
    const input = document.createElement("input");
    container.appendChild(input);
    input.focus();
    act(() => {
      fireEvent.keyDown(input, { key: "?" });
    });
    expect(queryByText("Keyboard shortcuts")).toBeNull();
  });

  it("does not fire shortcuts while typing in an input", () => {
    const { container } = setup();
    const input = document.createElement("input");
    container.appendChild(input);
    input.focus();
    act(() => {
      fireEvent.keyDown(input, { key: "a", ctrlKey: true });
    });
    expect(useTimelineUIStore.getState().selectedClipIds.size).toBe(0);
  });

  it("undoes a clip property while an inspector slider has focus", () => {
    const { container } = setup();
    const clip = useTimelineStore.getState().clips[0];
    act(() => {
      getTimelineTemporal().clear();
      useTimelineStore.getState().patchClip(clip.id, { opacity: 0.5 });
    });
    expect(useTimelineStore.getState().clips[0].opacity).toBe(0.5);

    const input = document.createElement("input");
    input.type = "range";
    container.appendChild(input);
    input.focus();
    act(() => {
      fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    });

    expect(useTimelineStore.getState().clips[0].opacity).toBe(clip.opacity);
  });

  it("splits at the transient playback time", () => {
    setup();
    const clip = makeClip({
      trackId: "t1",
      name: "long",
      startMs: 0,
      durationMs: 10_000
    });
    act(() => {
      useTimelineStore.setState({ clips: [clip] });
      useTimelineUIStore.getState().setSelection([clip.id]);
      useTimelinePlaybackStore.getState().seek(1000);
      useTimelinePlaybackStore.getState().setTimeMs(5000);
      fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true, altKey: true });
    });

    expect(
      useTimelineStore
        .getState()
        .clips.map(({ startMs, durationMs }) => ({ startMs, durationMs }))
    ).toEqual([
      { startMs: 0, durationMs: 5000 },
      { startMs: 5000, durationMs: 5000 }
    ]);
  });

  it("cuts every track at the transient playback time", () => {
    setup();
    const clips = [
      makeClip({ trackId: "t1", name: "one", startMs: 0, durationMs: 10_000 }),
      makeClip({ trackId: "t2", name: "two", startMs: 0, durationMs: 10_000 })
    ];
    act(() => {
      useTimelineStore.setState({ clips });
      useTimelinePlaybackStore.getState().seek(1000);
      useTimelinePlaybackStore.getState().setTimeMs(5000);
      fireEvent.keyDown(window, { key: "K", ctrlKey: true, shiftKey: true });
    });

    expect(
      useTimelineStore.getState().clips.filter((clip) => clip.startMs === 5000)
    ).toHaveLength(2);
  });

  it("pastes at the transient playback time", () => {
    setup();
    const clip = useTimelineStore.getState().clips[0];
    act(() => {
      useTimelineUIStore.getState().setSelection([clip.id]);
      fireEvent.keyDown(window, { key: "c", ctrlKey: true });
      useTimelinePlaybackStore.getState().seek(1000);
      useTimelinePlaybackStore.getState().setTimeMs(5000);
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    });

    expect(
      useTimelineStore.getState().clips.some((candidate) => candidate.startMs === 5000)
    ).toBe(true);
  });

  it("resolves a paste against the drop mode in one undo entry", () => {
    setup();
    const track = makeTrack({ id: "t1", type: "video", name: "V" });
    const clip = makeClip({ trackId: "t1", name: "a", startMs: 0, durationMs: 1000 });
    const under = makeClip({ trackId: "t1", name: "under", startMs: 5000, durationMs: 2000 });
    act(() => {
      useTimelineStore.setState({ tracks: [track], clips: [clip, under] });
      useTimelineUIStore.getState().setDropMode("overwrite");
      useTimelineUIStore.getState().setSelection([clip.id]);
      fireEvent.keyDown(window, { key: "c", ctrlKey: true });
      useTimelinePlaybackStore.getState().seek(5000);
      getTimelineTemporal().clear();
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    });

    const covered = useTimelineStore
      .getState()
      .clips.find((candidate) => candidate.name === "under");
    expect(covered?.startMs).toBe(6000);
    expect(covered?.durationMs).toBe(1000);
    act(() => getTimelineTemporal().undo());
    expect(useTimelineStore.getState().clips).toEqual([clip, under]);
  });

  it("cuts only the clips it can delete", () => {
    setup();
    const track = makeTrack({ id: "t1", type: "video", name: "V" });
    const free = makeClip({ trackId: "t1", name: "free", startMs: 0, durationMs: 1000 });
    const pinned = makeClip({
      trackId: "t1",
      name: "pinned",
      startMs: 2000,
      durationMs: 1000,
      locked: true
    });
    act(() => {
      useTimelineStore.setState({ tracks: [track], clips: [free, pinned] });
      useTimelineUIStore.getState().setSelection([free.id, pinned.id]);
      fireEvent.keyDown(window, { key: "x", ctrlKey: true });
      useTimelinePlaybackStore.getState().seek(8000);
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    });

    const names = useTimelineStore.getState().clips.map((c) => c.name).sort();
    expect(names).toEqual(["free", "pinned"]);
  });

  it("passes the transient playback time to source edits", () => {
    act(() => {
      usePanelStore.getState().setActiveView("assets");
      revealAssetInExplorer({
        id: "src-asset-1",
        user_id: "u1",
        parent_id: "p1",
        name: "Source Clip",
        content_type: "video/mp4",
        duration: 2,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z"
      } as Asset);
    });
    setup();
    act(() => {
      useTimelineStore.setState({
        tracks: [makeTrack({ id: "t1", type: "video", name: "V" })],
        clips: []
      });
      useTimelinePlaybackStore.getState().seek(1000);
      useTimelinePlaybackStore.getState().setTimeMs(5000);
      fireEvent.keyDown(window, { key: "," });
    });

    const inserted = useTimelineStore
      .getState()
      .clips.find((candidate) => candidate.currentAssetId === "src-asset-1");
    expect(inserted).toBeDefined();
    expect(inserted?.startMs).toBe(5000);
  });
});


describe.each(["premiere", "fcp"] as const)("%s frame stepping", (preset) => {
  it("steps the playhead without moving the selected clip", () => {
    setup();
    const clip = useTimelineStore.getState().clips[0];
    act(() => {
      useSettingsStore.getState().updateSettings({ timelineKeyboardPreset: preset });
      useTimelineUIStore.getState().setSelection([clip.id]);
      useTimelinePlaybackStore.getState().seek(2000);
      fireEvent.keyDown(window, { key: "ArrowRight" });
    });
    const frameMs = 1000 / useTimelineStore.getState().fps;
    expect(useTimelinePlaybackStore.getState().currentTimeMs).toBeCloseTo(2000 + frameMs);
    expect(useTimelineStore.getState().clips[0].startMs).toBe(0);
    act(() => fireEvent.keyDown(window, { key: "ArrowLeft" }));
    expect(useTimelinePlaybackStore.getState().currentTimeMs).toBeCloseTo(2000);
  });

  it("clamps frame stepping to the sequence content", () => {
    setup();
    act(() => {
      useSettingsStore.getState().updateSettings({ timelineKeyboardPreset: preset });
      useTimelinePlaybackStore.getState().seek(0);
      fireEvent.keyDown(window, { key: "ArrowLeft" });
    });
    expect(useTimelinePlaybackStore.getState().currentTimeMs).toBe(0);
    act(() => {
      useTimelinePlaybackStore.getState().seek(6000);
      fireEvent.keyDown(window, { key: "ArrowRight" });
    });
    expect(useTimelinePlaybackStore.getState().currentTimeMs).toBe(6000);
  });
});


it.each([
  { label: "standalone editors", create: createPortableInstance, count: 0 },
  { label: "tabs on the same web host", create: createTimelineInstance, count: 1 }
])("respects the clipboard scope of $label", ({ create, count }) => {
  const source = create();
  const destination = create();
  const track = makeTrack({ id: "v1", type: "video", name: "Video" });
  const clip = makeClip({ trackId: track.id, name: "Source", durationMs: 1000 });
  source.doc.setState({ tracks: [track], clips: [clip] });
  source.ui.getState().setSelection([clip.id]);
  destination.doc.setState({ tracks: [track], clips: [] });

  const tree = (firstActive: boolean) => (
    <ThemeProvider theme={mockTheme}>
      <WebTimelineTestProvider instance={source} active={firstActive}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
      <WebTimelineTestProvider instance={destination} active={!firstActive}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
    </ThemeProvider>
  );

  const { rerender } = render(tree(true));
  fireEvent.keyDown(window, { key: "c", ctrlKey: true });
  rerender(tree(false));
  fireEvent.keyDown(window, { key: "v", ctrlKey: true });
  expect(destination.doc.getState().clips.map((item) => item.name)).toEqual(
    count ? ["Source"] : []
  );
});

it("routes editing shortcuts only to the active timeline", () => {
  const hidden = createTimelineInstance();
  const visible = createTimelineInstance();
  for (const instance of [hidden, visible]) {
    const clip = makeClip({ trackId: "t1", name: "clip", startMs: 0, durationMs: 1000 });
    instance.doc.getState().addClips([clip]);
    instance.ui.getState().setSelection([clip.id]);
  }
  const tree = (firstActive: boolean) => (
    <ThemeProvider theme={mockTheme}>
      <WebTimelineTestProvider instance={hidden} active={firstActive}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
      <WebTimelineTestProvider instance={visible} active={!firstActive}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
    </ThemeProvider>
  );
  const { rerender } = render(tree(false));
  act(() => fireEvent.keyDown(window, { key: "Delete" }));
  expect(hidden.doc.getState().clips).toHaveLength(1);
  expect(visible.doc.getState().clips).toHaveLength(0);
  rerender(tree(true));
  act(() => fireEvent.keyDown(window, { key: "Delete" }));
  expect(hidden.doc.getState().clips).toHaveLength(0);
});

it("Ctrl+Z undoes this editor's history when another instance is on top (F30)", () => {
  const editor = createTimelineInstance();
  const other = createTimelineInstance();
  for (const instance of [editor, other]) {
    instance.doc
      .getState()
      .addClips([
        makeClip({ trackId: "t1", name: "clip", startMs: 0, durationMs: 1000 })
      ]);
    instance.doc.temporal.getState().clear();
    const id = instance.doc.getState().clips[0].id;
    instance.doc.getState().patchClip(id, { opacity: 0.5 });
  }
  render(
    <ThemeProvider theme={mockTheme}>
      <WebTimelineTestProvider instance={editor}>
        <TracksRegion heightPx={400} />
      </WebTimelineTestProvider>
      {/* Mounted later, so it sits on top of the activation stack. */}
      <WebTimelineTestProvider instance={other}>
        <div />
      </WebTimelineTestProvider>
    </ThemeProvider>
  );
  act(() => fireEvent.keyDown(window, { key: "z", ctrlKey: true }));
  expect(editor.doc.getState().clips[0].opacity).not.toBe(0.5);
  expect(other.doc.getState().clips[0].opacity).toBe(0.5);
});

describe("TracksRegion held-key undo batching (F55)", () => {
  it("a held trim key is one undo entry", () => {
    setup();
    const clip = useTimelineStore.getState().clips[0];
    act(() => {
      useTimelineUIStore.getState().setSelectedEdit({ clipId: clip.id, edge: "end" });
      getTimelineTemporal().clear();
    });
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.keyDown(window, {
          key: "ArrowLeft",
          ctrlKey: true,
          altKey: true,
          repeat: i > 0
        });
      });
    }
    expect(useTimelineStore.getState().clips[0].durationMs).toBeLessThan(1000);
    expect(getTimelineTemporal().pastStates.length).toBe(1);
    act(() => getTimelineTemporal().undo());
    expect(useTimelineStore.getState().clips[0].durationMs).toBe(1000);
  });

  it("holding M adds one marker", () => {
    setup();
    act(() => {
      fireEvent.keyDown(window, { key: "m" });
      fireEvent.keyDown(window, { key: "m", repeat: true });
      fireEvent.keyDown(window, { key: "m", repeat: true });
    });
    expect(useTimelineStore.getState().markers).toHaveLength(1);
  });
});
