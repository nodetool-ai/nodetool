// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor
} from "@testing-library/react";
import { TestProviders } from "./TestProviders.js";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  AudioEditor,
  type AudioDocumentControls,
  type AudioEditorProps,
  type AudioAgentHandler,
  type AudioSample
} from "../src/index.js";
import { MAX_HISTORY } from "../src/useEditHistory.js";

const initialRevision = "2026-01-02T03:04:05.123456Z";
const mockReplace = vi
  .fn()
  .mockResolvedValue({ id: "audio", updated_at: "accepted" });
const getAsset = vi
  .fn()
  .mockResolvedValue({ id: "audio", updated_at: initialRevision });
const readBytes = vi.fn(async () => new ArrayBuffer(16));
const host: CoreHost = {
  documents: {
    subscribe: vi.fn(),
    getSnapshot: vi.fn(),
    getDeltasSince: vi.fn(),
    applyOp: vi.fn(),
    applyBatch: vi.fn(),
    commitPatch: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    checkpoint: vi.fn(),
    emitUiHint: vi.fn()
  },
  media: {
    replace: mockReplace,
    readBytes,
    upload: vi.fn(),
    search: vi.fn(),
    get: getAsset,
    resolve: vi.fn()
  },
  notify: { notify: vi.fn(), reportError: vi.fn() }
};
const suspend = vi.fn();
const close = vi.fn();
const start = vi.fn();
const stop = vi.fn();
const disconnect = vi.fn();
const decode = vi.fn();
function useSample(values: number[]) {
  decode.mockResolvedValue({
    sampleRate: 1,
    numberOfChannels: 1,
    length: values.length,
    getChannelData: () => new Float32Array(values)
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      destination = {};
      resume = vi.fn();
      suspend = suspend;
      close = close;
      decodeAudioData = decode;
      createBuffer() {
        return { copyToChannel: vi.fn() };
      }
      createBufferSource() {
        return { connect: vi.fn(), start, stop, disconnect };
      }
    }
  );
  useSample([0, 0.5, 1]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function editor(props: Partial<AudioEditorProps> = {}) {
  return <AudioEditor host={host} documentId="audio" {...props} />;
}
vi.mock("../src/WaveformView.js", () => ({
  default: ({
    sample,
    selection
  }: {
    sample: AudioSample;
    selection: { start: number; end: number } | null;
  }) => (
    <>
      <div data-testid="sample">{Array.from(sample.channels[0]).join(",")}</div>
      <div data-testid="selection">
        {selection ? `${selection.start}-${selection.end}` : "none"}
      </div>
    </>
  )
}));
vi.mock("../src/AudioEditorToolbar.js", () => ({
  default: ({
    onReverse,
    onEffect,
    onUndo,
    onSave,
    canUndo
  }: {
    onReverse: () => void;
    onEffect: (id: string) => void;
    onUndo: () => void;
    onSave: () => void;
    canUndo: boolean;
  }) => (
    <>
      <button onClick={onReverse}>Reverse</button>
      <button onClick={() => onEffect("invert")}>Invert</button>
      <button onClick={onUndo} disabled={!canUndo}>
        Undo
      </button>
      <button onClick={onSave}>Save</button>
    </>
  )
}));

it("retains PCM and undo while inactive, then retries a failed WAV replacement", async () => {
  const onDirtyChange = vi.fn();
  const view = render(editor({ onDirtyChange }), { wrapper: TestProviders });
  expect(await screen.findByTestId("sample")).toHaveTextContent("0,0.5,1");
  fireEvent.click(screen.getByText("Reverse"));
  expect(onDirtyChange).toHaveBeenLastCalledWith("audio", true);
  view.rerender(editor({ active: false, onDirtyChange }));
  expect(suspend).toHaveBeenCalled();
  expect(screen.getByTestId("sample")).toHaveTextContent("1,0.5,0");
  view.rerender(
    editor({ onDirtyChange, sourceUri: "https://example.test/renewed.wav" })
  );
  fireEvent.click(screen.getByText("Undo"));
  expect(screen.getByTestId("sample")).toHaveTextContent("0,0.5,1");
  fireEvent.click(screen.getByText("Invert"));
  expect(await screen.findByText("0,-0.5,-1")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Undo"));
  expect(screen.getByTestId("sample")).toHaveTextContent("0,0.5,1");
  expect(decode).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("Reverse"));
  mockReplace.mockRejectedValueOnce(new Error("Offline"));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(host.notify.reportError).toHaveBeenCalledOnce());
  expect(onDirtyChange).toHaveBeenLastCalledWith("audio", true);
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() =>
    expect(onDirtyChange).toHaveBeenLastCalledWith("audio", false)
  );
  expect(mockReplace).toHaveBeenCalledTimes(2);
  expect(mockReplace).toHaveBeenCalledWith(
    "audio",
    expect.objectContaining({ type: "audio/wav", size: 50 }),
    { expectedUpdatedAt: initialRevision }
  );
  expect(getAsset).toHaveBeenCalledOnce();
  expect(getAsset.mock.invocationCallOrder[0]).toBeLessThan(
    readBytes.mock.invocationCallOrder[0]
  );
  view.unmount();
  expect(close).toHaveBeenCalledOnce();
});

it("pins the loaded URL's revision despite refreshed props and advances only on a successful replacement", async () => {
  const onDirtyChange = vi.fn();
  const sourceUri = "https://example.test/take.wav?v=1";
  const view = render(
    editor({ sourceUri, sourceUpdatedAt: initialRevision, onDirtyChange }),
    { wrapper: TestProviders }
  );
  await screen.findByTestId("sample");
  fireEvent.click(screen.getByText("Reverse"));
  view.rerender(
    editor({
      sourceUri: "https://example.test/take.wav?v=2",
      sourceUpdatedAt: "remote",
      onDirtyChange
    })
  );
  expect(readBytes).toHaveBeenCalledOnce();
  expect(readBytes).toHaveBeenCalledWith(sourceUri, expect.any(AbortSignal));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(host.notify.notify).toHaveBeenCalledOnce());
  expect(mockReplace.mock.calls[0][2]).toEqual({
    expectedUpdatedAt: initialRevision
  });
  fireEvent.click(screen.getByText("Undo"));
  expect(onDirtyChange).toHaveBeenLastCalledWith("audio", true);
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(host.notify.notify).toHaveBeenCalledTimes(2));
  expect(mockReplace.mock.calls[1][2]).toEqual({
    expectedUpdatedAt: "accepted"
  });
  expect(getAsset).not.toHaveBeenCalled();
});

it("retains dirty PCM and undo on conflict, and retries only with the original revision", async () => {
  const onDirtyChange = vi.fn();
  const changed = Object.assign(new Error("Conflict"), {
    conflictCode: "revision_conflict"
  });
  mockReplace.mockRejectedValueOnce(changed).mockRejectedValueOnce(changed);
  render(editor({ onDirtyChange }), { wrapper: TestProviders });
  await screen.findByTestId("sample");
  fireEvent.click(screen.getByText("Reverse"));
  fireEvent.click(screen.getByText("Save"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /changed elsewhere/i
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith("audio", true);
  expect(screen.getByTestId("sample")).toHaveTextContent("1,0.5,0");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(host.notify.reportError).toHaveBeenCalledTimes(2));
  expect(mockReplace.mock.calls.map((call) => call[2])).toEqual([
    { expectedUpdatedAt: initialRevision },
    { expectedUpdatedAt: initialRevision }
  ]);
  expect(getAsset).toHaveBeenCalledOnce();
  expect(host.notify.notify).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Undo"));
  expect(screen.getByTestId("sample")).toHaveTextContent("0,0.5,1");
});

it("keeps an unversioned source editable but refuses destructive saves", async () => {
  const onDirtyChange = vi.fn();
  render(editor({ sourceUri: "blob:local-sample", onDirtyChange }), {
    wrapper: TestProviders
  });
  await screen.findByTestId("sample");
  fireEvent.click(screen.getByText("Reverse"));
  fireEvent.click(screen.getByText("Save"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /version is unavailable/i
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith("audio", true);
  expect(getAsset).not.toHaveBeenCalled();
  expect(mockReplace).not.toHaveBeenCalled();
});

it("does not fetch replacement metadata for a read-only source", async () => {
  render(editor({ host: { ...host, readOnly: true } }), {
    wrapper: TestProviders
  });
  expect(await screen.findByTestId("sample")).toHaveTextContent("0,0.5,1");
  expect(screen.queryByText("Save")).not.toBeInTheDocument();
  expect(getAsset).not.toHaveBeenCalled();
});

it("never guesses a new version after a save acknowledgement omits it", async () => {
  mockReplace.mockResolvedValueOnce({ id: "audio" });
  render(editor(), { wrapper: TestProviders });
  await screen.findByTestId("sample");
  fireEvent.click(screen.getByText("Reverse"));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(host.notify.notify).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByText("Undo"));
  fireEvent.click(screen.getByText("Save"));
  expect(
    await screen.findByText(/version is unavailable/i)
  ).toBeInTheDocument();
  expect(getAsset).toHaveBeenCalledOnce();
  expect(mockReplace).toHaveBeenCalledOnce();
});

it("isolates pending workflow audio and retired save controls across hosts sharing an asset ID", async () => {
  const firstWorkflow = vi.fn(() => null);
  const nextWorkflow = vi.fn(() => null);
  let firstControls!: AudioDocumentControls;
  const view = render(
    editor({
      slots: {
        documentBar: (controls) => {
          if (controls) {
            firstControls = controls;
          }
          return null;
        },
        workflow: firstWorkflow
      }
    }),
    { wrapper: TestProviders }
  );
  await screen.findByTestId("sample");
  fireEvent.click(screen.getByText("Reverse"));
  act(() => firstControls.transform?.());
  expect(firstWorkflow).toHaveBeenCalledWith(
    expect.objectContaining({
      editedWav: expect.stringMatching(/^data:audio\/wav/)
    })
  );

  useSample([0, 0.25, 0.5, 1]);
  const replace = vi.fn().mockResolvedValue({ id: "audio" });
  const nextHost = { ...host, media: { ...host.media, replace } };
  view.rerender(editor({ host: nextHost, slots: { workflow: nextWorkflow } }));
  await waitFor(() =>
    expect(screen.getByTestId("sample")).toHaveTextContent("0,0.25,0.5,1")
  );
  expect(nextWorkflow).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Reverse"));
  await act(() => firstControls.save());
  expect(mockReplace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(replace).toHaveBeenCalledOnce());
});

it("saves only through the custom save action and clamps the initial clip selection", async () => {
  useSample([0, 0.25, 0.5, 1]);
  const onSaveSample = vi.fn().mockResolvedValue(true);
  render(editor({ onSaveSample, initialSelection: { start: 1, end: 9 } }), {
    wrapper: TestProviders
  });
  expect(await screen.findByTestId("selection")).toHaveTextContent("1-4");
  fireEvent.click(screen.getByText("Reverse"));
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(onSaveSample).toHaveBeenCalledOnce());
  expect(Array.from(onSaveSample.mock.calls[0][0].channels[0])).toEqual([
    0, 1, 0.5, 0.25
  ]);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(getAsset).not.toHaveBeenCalled();
});

it("serves agent operations as local undoable edits until save", async () => {
  useSample([0.25, 0.5, 0.75, 1]);
  const handlers = new Map<string, AudioAgentHandler>();
  const result = render(
    editor({
      name: "Take",
      slots: {
        registerAgent(id, handler) {
          handlers.set(id, handler);
          return () => handlers.delete(id);
        }
      }
    }),
    { wrapper: TestProviders }
  );
  await screen.findByTestId("sample");
  const handler = handlers.get("audio");
  if (!handler) {
    throw new Error("Audio editor did not register its agent handler");
  }
  expect(handler.getSnapshot()).toMatchObject({
    name: "Take",
    durationSeconds: 4,
    channels: 1,
    dirty: false,
    peaks: [0.25, 0.5, 0.75, 1]
  });

  // Two calls in one turn: the second sees the first before a render.
  act(() => {
    handler.edit("delete", { start: 0, end: 1 });
    expect(handler.edit("reverse").durationSeconds).toBe(3);
  });
  expect(screen.getByTestId("sample")).toHaveTextContent("1,0.75,0.5");
  fireEvent.click(screen.getByText("Undo"));
  expect(screen.getByTestId("sample")).toHaveTextContent("0.5,0.75,1");

  await expect(handler.applyEffect("nope", {})).rejects.toThrow(
    'Unknown effect "nope"'
  );
  await act(async () => {
    await handler.applyEffect("invert", {});
  });
  expect(screen.getByTestId("sample")).toHaveTextContent("-0.5,-0.75,-1");

  await act(async () => {
    expect((await handler.save()).dirty).toBe(false);
  });
  expect(mockReplace).toHaveBeenCalledTimes(1);

  // The agent takes back its own effect, but not past the user's Undo.
  act(() => {
    expect(handler.undo().durationSeconds).toBe(3);
  });
  expect(screen.getByTestId("sample")).toHaveTextContent("0.5,0.75,1");
  expect(() => handler.undo()).toThrow(
    "The user changed the audio after your last edit"
  );

  // No more agent undos than the editor's history keeps.
  act(() => {
    for (let i = 0; i <= MAX_HISTORY; i++) {
      handler.edit("reverse");
    }
  });
  act(() => {
    for (let i = 0; i < MAX_HISTORY; i++) {
      handler.undo();
    }
  });
  expect(() => handler.undo()).toThrow(
    "Nothing you applied to this audio is left to undo."
  );

  // A user edit in the same batch as a rendering agent effect wins: the
  // effect was computed from audio that is no longer there.
  await act(async () => {
    const pending = handler.applyEffect("invert", {});
    fireEvent.click(screen.getByText("Reverse"));
    await expect(pending).rejects.toThrow(
      "The audio changed while the effect rendered"
    );
  });

  // The step before the agent's edit fell out of the history: no undo.
  act(() => {
    handler.edit("reverse");
  });
  for (let i = 0; i < MAX_HISTORY; i++) {
    fireEvent.click(screen.getByText("Reverse"));
  }
  for (let i = 0; i < MAX_HISTORY; i++) {
    fireEvent.click(screen.getByText("Undo"));
  }
  expect(() => handler.undo()).toThrow(
    "The user changed the audio after your last edit"
  );

  result.unmount();

  expect(handlers.size).toBe(0);
});

it("withholds the edit toolbar and agent from a read-only host", async () => {
  const registerAgent = vi.fn();
  render(
    editor({ host: { ...host, readOnly: true }, slots: { registerAgent } }),
    { wrapper: TestProviders }
  );
  await screen.findByTestId("sample");
  expect(screen.queryByText("Reverse")).toBeNull();
  expect(registerAgent).not.toHaveBeenCalled();
});

it("scopes Space to active editors and disconnects playback when unmounted", async () => {
  const tab = (props?: Partial<AudioEditorProps>) => (
    <>
      {editor(props)}
      <input aria-label="Chat input" />
    </>
  );
  const view = render(tab(), { wrapper: TestProviders });
  await screen.findByTestId("sample");
  const space = { key: " ", code: "Space" };
  fireEvent.keyDown(screen.getByLabelText("Chat input"), space);
  fireEvent.keyDown(window, space);
  expect(start).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId("sample"), space);
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByTestId("sample"), space);
  expect(stop).toHaveBeenCalledOnce();
  view.rerender(tab({ globalShortcuts: true, active: false }));
  fireEvent.keyDown(window, space);
  expect(start).toHaveBeenCalledOnce();
  view.rerender(tab({ globalShortcuts: true }));
  fireEvent.keyDown(window, space);
  expect(start).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(stop).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it("does not fetch bytes after unmounting during the revision read", async () => {
  const request = Promise.withResolvers<{ id: string; updated_at: string }>();
  getAsset.mockReturnValueOnce(request.promise);
  const view = render(editor(), { wrapper: TestProviders });
  view.unmount();
  expect(getAsset).toHaveBeenCalledWith(
    "audio",
    expect.objectContaining({ aborted: true })
  );
  await act(async () => request.resolve({ id: "audio", updated_at: "late" }));
  expect(readBytes).not.toHaveBeenCalled();
});

it("cancels loading on unmount and never creates an audio context for a stale response", async () => {
  const request = Promise.withResolvers<ArrayBuffer>();
  const read = vi.fn(() => request.promise);
  const view = render(
    editor({ host: { ...host, media: { ...host.media, readBytes: read } } }),
    { wrapper: TestProviders }
  );
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  view.unmount();
  expect(read).toHaveBeenCalledWith(
    { asset_id: "audio" },
    expect.objectContaining({ aborted: true })
  );
  await act(async () => request.resolve(new ArrayBuffer(4)));
  expect(decode).not.toHaveBeenCalled();
});
