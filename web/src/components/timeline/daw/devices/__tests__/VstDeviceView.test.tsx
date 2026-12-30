/**
 * The VST device view: plug-in choice, the plug-in window, and the state the
 * window sends back, against a stand-in for the desktop bridge.
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { makeTrack, type VstMidiInstrument } from "@nodetool-ai/timeline";

import mockTheme from "../../../../../__mocks__/themeMock";
import {
  getTimelineTemporal,
  useTimelineStore
} from "../../../../../editor_host/timeline/TimelineStore";
import { createTimelineInstance, TimelineProvider } from "../../../../../editor_host/timeline/TimelineInstance";
import VstDeviceView from "@nodetool-ai/timeline-editor/views/daw/devices/VstDeviceView";
import {
  createBrowserPluginHost,
  vstEditorInstance,
  type VstBridge,
  type VstHostEvent
} from "../../../../../editor_host/timeline/components/daw/devices/vstBridge";
import { vstEditorInstanceKey } from "@nodetool-ai/timeline/ops";

const plugin = {
  uid: "VST3-Pad",
  name: "Pad",
  vendor: "Acme",
  version: "1.0",
  path: "/plugins/Pad.vst3",
  isInstrument: true
};

function makeBridge(): VstBridge & { emit: (event: VstHostEvent) => void } {
  const listeners = new Set<(event: VstHostEvent) => void>();
  return {
    status: jest.fn(async () => ({ available: true, path: "/bin/NodeToolVstHost" })),
    scan: jest.fn(async () => [plugin]),
    render: jest.fn(),
    openEditor: jest.fn(async () => undefined),
    closeEditor: jest.fn(async () => undefined),
    onEvent: jest.fn((callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    }),
    emit: (event) => listeners.forEach((listener) => listener(event))
  };
}

function hostedView(vst: VstBridge, client: QueryClient, instance = createTimelineInstance({ vst })) {
  instance.doc.setState({
    sequenceId: "song",
    tracks: [makeTrack({
      id: "keys", name: "Keys", type: "midi",
      instrument: { type: "vst", plugin, state: "initial", gainDb: 0 }
    })]
  });
  return (
    <TimelineProvider instance={instance}>
      <QueryClientProvider client={client}>
        <ThemeProvider theme={mockTheme}>
          <VstDeviceView trackId="keys" />
        </ThemeProvider>
      </QueryClientProvider>
    </TimelineProvider>
  );
}

function renderView(instrument: Partial<VstMidiInstrument> = {}) {
  const instance = createTimelineInstance();
  act(() => {
    instance.doc.getState().addTrack("midi", "Keys");
  });
  const track = instance.doc.getState().tracks.filter((t) => t.type === "midi").at(-1)!;
  act(() =>
    instance.doc.getState().setTrackInstrument(track.id, {
      type: "vst",
      plugin: null,
      state: null,
      gainDb: 0,
      ...instrument
    })
  );
  const trackId = track.id;
  const view = render(
    <TimelineProvider instance={instance}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ThemeProvider theme={mockTheme}>
          <VstDeviceView trackId={trackId} />
        </ThemeProvider>
      </QueryClientProvider>
    </TimelineProvider>
  );
  return { trackId, view };
}

const instrumentOf = (trackId: string) =>
  useTimelineStore.getState().tracks.find((t) => t.id === trackId)?.instrument as VstMidiInstrument;

describe("VstDeviceView", () => {
  const api = window.api;
  afterEach(() => {
    window.api = api;
  });

  it("closes a track window only after the last view on its own bridge unmounts", async () => {
    const client = new QueryClient();
    const first = makeBridge();
    const second = makeBridge();
    const a = render(hostedView(first, client));
    const b = render(hostedView(first, client));
    const c = render(hostedView(second, client));
    await waitFor(() => expect(screen.getAllByTestId("vst-device")).toHaveLength(3));
    a.unmount();
    expect(first.closeEditor).not.toHaveBeenCalled();
    b.unmount();
    expect(first.closeEditor).toHaveBeenCalledTimes(1);
    expect(first.closeEditor).toHaveBeenCalledWith("track:keys");
    expect(second.closeEditor).not.toHaveBeenCalled();
    c.unmount();
    expect(second.closeEditor).toHaveBeenCalledTimes(1);
    expect(second.closeEditor).toHaveBeenCalledWith("track:keys");
  });

  it("isolates status and plug-in caches by bridge when views share a query client", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const first = makeBridge();
    const second = makeBridge();
    const offline = makeBridge();
    jest.mocked(second.scan).mockResolvedValue([]);
    jest.mocked(offline.status).mockResolvedValue({ available: false, reason: "Unavailable" });
    const a = render(hostedView(first, client));
    expect(await within(a.container).findByText("Pad · Acme")).toBeTruthy();
    const b = render(hostedView(second, client));
    const c = render(hostedView(offline, client));
    expect(await within(b.container).findByText(/instruments were found/)).toBeTruthy();
    expect(await within(c.container).findByText("Unavailable")).toBeTruthy();
    expect(offline.scan).not.toHaveBeenCalled();
    expect(first.scan).toHaveBeenCalledTimes(1);
    expect(second.scan).toHaveBeenCalledTimes(1);
    expect(within(a.container).getByText("Pad · Acme")).toBeTruthy();
  });

  it("forgets the open window when a different bridge takes over the same track", async () => {
    const client = new QueryClient();
    const first = makeBridge();
    const second = makeBridge();
    const view = render(hostedView(first, client));
    fireEvent.click(await screen.findByRole("button", { name: "Open plug-in window" }));
    expect(await screen.findByRole("button", { name: "Close plug-in window" })).toBeTruthy();
    view.rerender(hostedView(second, client));
    expect(await screen.findByRole("button", { name: "Open plug-in window" })).toBeTruthy();
    expect(first.closeEditor).toHaveBeenCalledWith("track:keys");
    expect(second.openEditor).not.toHaveBeenCalled();
  });

  it("does not reopen the previous bridge after a pending state restore completes", async () => {
    const first = makeBridge();
    const client = new QueryClient();
    const editor = createTimelineInstance({ vst: first });
    const view = render(hostedView(first, client, editor));
    fireEvent.click(await screen.findByRole("button", { name: "Open plug-in window" }));
    await screen.findByRole("button", { name: "Close plug-in window" });
    const pending = Promise.withResolvers<void>();
    jest.mocked(first.closeEditor).mockReturnValueOnce(pending.promise);
    act(() => editor.doc.getState().setTrackInstrument("keys", {
      type: "vst", plugin, gainDb: 0, state: "undo"
    }));
    expect(first.closeEditor).toHaveBeenCalledTimes(1);
    view.rerender(hostedView(makeBridge(), client));
    await act(async () => pending.resolve());
    expect(first.openEditor).toHaveBeenCalledTimes(1);
  });

  it("only suppresses agent edits and matching echoes from the originating bridge", async () => {
    const first = makeBridge();
    const second = makeBridge();
    const client = new QueryClient();
    const left = createTimelineInstance({ vst: first });
    const right = createTimelineInstance({ vst: second });
    const a = render(hostedView(first, client, left));
    const b = render(hostedView(second, client, right));
    for (const view of [a, b]) {
      const buttons = within(view.container);
      fireEvent.click(await buttons.findByRole("button", { name: "Open plug-in window" }));
      await buttons.findByRole("button", { name: "Close plug-in window" });
    }

    const instance = "track:keys";
    first.selectPreset = async () => {
      first.emit({ event: "state", instance, state: "intermediate" });
      second.emit({ event: "state", instance, state: "other edit" });
      return { preset: { index: 1, name: "Warm" }, state: "applied" };
    };
    const agent = createBrowserPluginHost(first);
    if (!agent) {
      throw new Error("Missing agent bridge");
    }
    await act(async () => {
      await agent.selectPreset({ instance, plugin, state: "initial", presetIndex: 1 });
    });
    expect(left.doc.getState().tracks[0].instrument).toMatchObject({ state: "initial" });
    expect(right.doc.getState().tracks[0].instrument).toMatchObject({ state: "other edit" });

    const restored = { type: "vst" as const, plugin, state: "applied", gainDb: 0 };
    act(() => right.doc.getState().setTrackInstrument("keys", restored));
    await waitFor(() => expect(second.openEditor).toHaveBeenCalledTimes(2));
    act(() => left.doc.getState().setTrackInstrument("keys", restored));
    expect(first.closeEditor).not.toHaveBeenCalled();
  });

  it("says the browser build cannot host plug-ins", () => {
    window.api = { ...api, vst: undefined } as typeof window.api;
    renderView();
    expect(screen.getByTestId("vst-desktop-only")).toHaveTextContent("desktop app");
  });

  it("shows why the host is unavailable", async () => {
    const bridge = makeBridge();
    (bridge.status as jest.Mock).mockResolvedValue({ available: false, reason: "Build NodeToolVstHost first." });
    window.api = { ...api, vst: bridge } as typeof window.api;
    renderView();
    expect(await screen.findByTestId("vst-host-missing")).toHaveTextContent("Build NodeToolVstHost first.");
    expect(bridge.scan).not.toHaveBeenCalled();
  });

  it("stores the chosen plug-in on the track", async () => {
    const bridge = makeBridge();
    window.api = { ...api, vst: bridge } as typeof window.api;
    const { trackId } = renderView();
    const picker = await screen.findByRole("combobox", { name: "VST instrument" });
    await waitFor(() => expect(picker).not.toHaveAttribute("aria-disabled", "true"));
    await userEvent.click(picker);
    await userEvent.click(await screen.findByRole("option", { name: "Pad · Acme" }));
    await waitFor(() =>
      expect(instrumentOf(trackId).plugin).toEqual({
        uid: "VST3-Pad",
        name: "Pad",
        vendor: "Acme",
        path: "/plugins/Pad.vst3"
      })
    );
  });

  it("opens the plug-in window and keeps the sound changes made there", async () => {
    const bridge = makeBridge();
    window.api = { ...api, vst: bridge } as typeof window.api;
    const { trackId, view } = renderView({ plugin: { uid: plugin.uid, name: "Pad", vendor: "Acme", path: plugin.path }, state: "S1" });

    fireEvent.click(await screen.findByRole("button", { name: "Open plug-in window" }));
    await waitFor(() =>
      expect(bridge.openEditor).toHaveBeenCalledWith({
        instance: `track:${trackId}`,
        plugin: { path: plugin.path, uid: plugin.uid },
        state: "S1",
        title: "Pad · Keys"
      })
    );
    expect(await screen.findByRole("button", { name: "Close plug-in window" })).toBeInTheDocument();

    act(() => bridge.emit({ event: "state", instance: `track:${trackId}`, state: "S2" }));
    expect(instrumentOf(trackId).state).toBe("S2");
    // Another track's window does not touch this one.
    act(() => bridge.emit({ event: "state", instance: "track:other", state: "S3" }));
    expect(instrumentOf(trackId).state).toBe("S2");

    act(() => bridge.emit({ event: "editorClosed", instance: `track:${trackId}`, state: "S4" }));
    expect(instrumentOf(trackId).state).toBe("S4");
    expect(await screen.findByRole("button", { name: "Open plug-in window" })).toBeInTheDocument();

    view.unmount();
    expect(bridge.closeEditor).toHaveBeenCalledWith(`track:${trackId}`);
  });

  it("names a saved plug-in this computer does not have", async () => {
    const bridge = makeBridge();
    window.api = { ...api, vst: bridge } as typeof window.api;
    renderView({ plugin: { uid: "VST3-Gone", name: "Gone", vendor: "Old", path: "/plugins/Gone.vst3" } });
    expect(await screen.findByText("Gone · Old (not installed here)")).toBeInTheDocument();
  });

  it("F2: closes the open editor window when the track plugin is swapped externally", async () => {
    const bridge = makeBridge();
    window.api = { ...api, vst: bridge } as typeof window.api;
    const { trackId } = renderView({
      plugin: { uid: plugin.uid, name: "Pad", vendor: "Acme", path: plugin.path },
      state: "S1"
    });

    fireEvent.click(await screen.findByRole("button", { name: "Open plug-in window" }));
    expect(await screen.findByRole("button", { name: "Close plug-in window" })).toBeInTheDocument();

    act(() => {
      useTimelineStore.getState().setTrackInstrument(trackId, {
        type: "vst",
        plugin: { uid: "VST3-Lead", name: "Lead", vendor: "Acme", path: "/plugins/Lead.vst3" },
        state: null,
        gainDb: 0
      });
    });

    await waitFor(() => expect(bridge.closeEditor).toHaveBeenCalledWith(`track:${trackId}`));
    expect(await screen.findByRole("button", { name: "Open plug-in window" })).toBeInTheDocument();
  });

  it("F2: resyncs the open editor window when undo restores an earlier plugin state", async () => {
    const bridge = makeBridge();
    window.api = { ...api, vst: bridge } as typeof window.api;
    const { trackId } = renderView({
      plugin: { uid: plugin.uid, name: "Pad", vendor: "Acme", path: plugin.path },
      state: "S1"
    });

    fireEvent.click(await screen.findByRole("button", { name: "Open plug-in window" }));
    await waitFor(() => expect(bridge.openEditor).toHaveBeenCalledTimes(1));

    act(() => bridge.emit({ event: "state", instance: `track:${trackId}`, state: "S2" }));
    expect(instrumentOf(trackId).state).toBe("S2");

    act(() => {
      getTimelineTemporal().undo();
    });
    expect(instrumentOf(trackId).state).toBe("S1");

    await waitFor(() => expect(bridge.closeEditor).toHaveBeenCalledWith(`track:${trackId}`));
    await waitFor(() =>
      expect(bridge.openEditor).toHaveBeenLastCalledWith({
        instance: `track:${trackId}`,
        plugin: { path: plugin.path, uid: plugin.uid },
        state: "S1",
        title: "Pad · Keys"
      })
    );
  });

  it("F8: vstEditorInstance matches vstEditorInstanceKey for unsanitized and overlong track IDs", () => {
    const weirdId = `legacy track/with spaces/${"z".repeat(130)}`;
    const key = vstEditorInstance(weirdId);
    expect(key).toBe(vstEditorInstanceKey(weirdId));
    expect(key).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/);
  });
});
