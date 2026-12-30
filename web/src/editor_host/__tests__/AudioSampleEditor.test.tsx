import {
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import mockTheme from "../../__mocks__/themeMock";
import { installGlobal, removeGlobal } from "../../test-utils/doubles";
import {
  createTimelineStore,
  timelineTemporalOf
} from "../timeline/TimelineStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import type { Asset } from "../../stores/ApiTypes";
import { DocumentBar } from "../../components/ui_primitives";
import { hasAudioAgentHandler } from "../audioAgentBridge";
import AudioSampleEditor from "../AudioSampleEditor";
import ClipAudioEditorDialog from "../ClipAudioEditorDialog";

const mockAsset: Asset = {
  id: "0123456789abcdef0123456789abcdef",
  user_id: "user",
  project_id: "project",
  parent_id: "folder",
  name: "take.wav",
  content_type: "audio/wav",
  workflow_id: null,
  created_at: "2024-01-01T00:00:00Z",
  updated_at: "2024-01-01T00:00:01.123456Z",
  get_url: "https://example.test/take.wav",
  thumb_url: null
};
const mockHost = {
  documents: {},
  media: {
    readBytes: jest.fn().mockResolvedValue(new ArrayBuffer(16)),
    replace: jest
      .fn()
      .mockResolvedValue({ ...mockAsset, updated_at: "acknowledged" }),
    upload: jest.fn().mockResolvedValue({ ...mockAsset, id: "edited-audio" })
  },
  notify: { notify: jest.fn(), reportError: jest.fn() }
};
const mockInvalidate = jest.fn();
jest.mock("../webEditorHost", () => ({
  useWebEditorHost: () => mockHost,
  getWebEditorHost: () => mockHost
}));
jest.mock("../../serverState/useAssetById", () => ({
  useAssetById: () => ({ data: mockAsset })
}));
jest.mock("../../stores/AssetStore", () => ({
  useAssetStore: { getState: () => ({ invalidateQueries: mockInvalidate }) }
}));
jest.mock("../../components/assets/TransformWithWorkflowDialog", () => ({
  TransformWithWorkflowView: () => null
}));
jest.mock("../../components/support/ReportBugButton", () => () => null);

beforeEach(() => {
  jest.clearAllMocks();
  installGlobal(
    "AudioContext",
    class {
      close = jest.fn();
      suspend = jest.fn();
      decodeAudioData = jest.fn().mockResolvedValue({
        sampleRate: 1,
        numberOfChannels: 1,
        length: 3,
        getChannelData: () => new Float32Array([0, 0.5, 1])
      });
    }
  );
});
afterEach(() => removeGlobal("AudioContext"));

it("retries saving the workspace asset in place and retains bar history and agent access", async () => {
  const view = render(
    <ThemeProvider theme={mockTheme}>
      <AudioSampleEditor
        asset={mockAsset}
        active
        serveAgentTools
        documentBar={(slots) => <DocumentBar title="take.wav" {...slots} />}
      />
    </ThemeProvider>
  );
  const reverse = await screen.findByRole("button", { name: "Reverse" });
  const bar = screen.getByRole("toolbar", { name: "take.wav document" });
  expect(hasAudioAgentHandler(mockAsset.id)).toBe(true);
  expect(bar).toHaveTextContent("Saved");
  expect(within(bar).getByRole("button", { name: /save/i })).toBeDisabled();
  fireEvent.click(reverse);
  expect(bar).toHaveTextContent("Unsaved changes");
  mockHost.media.replace.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(within(bar).getByRole("button", { name: /^save$/i }));
  await waitFor(() => expect(bar).toHaveTextContent("Not saved"));
  const tab = `audio:${mockAsset.id}`;
  expect(useDocumentDraftStore.getState().dirtyTabs[tab]).toBe(true);
  expect(mockInvalidate).not.toHaveBeenCalled();
  fireEvent.click(within(bar).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(bar).toHaveTextContent("Saved"));
  expect(useDocumentDraftStore.getState().dirtyTabs[tab]).toBe(false);
  expect(within(bar).getByRole("button", { name: /undo/i })).toBeEnabled();
  expect(mockHost.media.upload).not.toHaveBeenCalled();
  expect(mockHost.media.replace).toHaveBeenCalledWith(
    mockAsset.id,
    expect.objectContaining({ type: "audio/wav", size: 50 }),
    { expectedUpdatedAt: mockAsset.updated_at }
  );
  expect(mockInvalidate).toHaveBeenCalledWith(["asset", mockAsset.id]);
  expect(mockInvalidate).toHaveBeenCalledWith([
    "assets",
    { parent_id: "folder" }
  ]);
  fireEvent.click(within(bar).getByRole("button", { name: /undo/i }));
  fireEvent.click(within(bar).getByRole("button", { name: /^save$/i }));
  await waitFor(() => expect(bar).toHaveTextContent("Saved"));
  expect(mockHost.media.replace).toHaveBeenLastCalledWith(
    mockAsset.id,
    expect.objectContaining({ type: "audio/wav" }),
    { expectedUpdatedAt: "acknowledged" }
  );
  view.unmount();
  expect(hasAudioAgentHandler(mockAsset.id)).toBe(false);
});

it("saves a copy for a single clip and undoes the change in one step", async () => {
  const timeline = createTimelineStore();
  const track = makeTrack({ type: "audio" });
  const clips = [0, 3000].map((startMs) =>
    makeClip({
      trackId: track.id,
      startMs,
      durationMs: 3000,
      currentAssetId: mockAsset.id
    })
  );
  timeline.setState({ tracks: [track], clips });
  const historySize = () => timelineTemporalOf(timeline).pastStates.length;
  const outputs = () =>
    timeline.getState().clips.map((clip) => clip.currentAssetId);
  const before = historySize();
  render(
    <ThemeProvider theme={mockTheme}>
      <ClipAudioEditorDialog
        clipId={clips[0].id}
        clipName="Take"
        assetId={mockAsset.id}
        replaceClipOutput={timeline.getState().replaceClipOutput}
        onClose={jest.fn()}
      />
    </ThemeProvider>
  );
  fireEvent.click(await screen.findByRole("button", { name: "Reverse" }));
  expect(hasAudioAgentHandler(mockAsset.id)).toBe(false);
  const save = screen.getByRole("button", { name: /^save$/i });
  mockHost.media.upload.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(save);
  await waitFor(() =>
    expect(mockHost.notify.notify).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "error" })
    )
  );
  expect(outputs()).toEqual([mockAsset.id, mockAsset.id]);
  expect(historySize()).toBe(before);
  fireEvent.click(save);
  await waitFor(() =>
    expect(outputs()).toEqual(["edited-audio", mockAsset.id])
  );
  expect(mockHost.media.replace).not.toHaveBeenCalled();
  expect(mockHost.media.upload).toHaveBeenCalledWith(
    expect.objectContaining({ type: "audio/wav", size: 50 }),
    { parentId: "folder", projectId: "project" }
  );
  expect(historySize()).toBe(before + 1);
  timelineTemporalOf(timeline).undo();
  expect(outputs()).toEqual([mockAsset.id, mockAsset.id]);
});
