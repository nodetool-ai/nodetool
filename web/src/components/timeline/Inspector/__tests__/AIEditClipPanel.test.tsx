import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";
import { createMediaEditRequest } from "@nodetool-ai/timeline";

import mockTheme from "../../../../__mocks__/themeMock";
import AIEditClipPanel, { getMediaEditEligibility } from "../../../../editor_host/timeline/components/Inspector/AIEditClipPanel";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import { useDirectGenPendingStore } from "../../../../editor_host/timeline/hooks/directGenPending";

const mockUseVideoModelsByProvider = jest.fn();
const mockStartEdit = jest.fn<() => Promise<string | null>>();
const mockCancel = jest.fn<() => void>();

jest.mock("../../../../hooks/useModelsByProvider", () => ({
  useVideoModelsByProvider: () => mockUseVideoModelsByProvider()
}));

jest.mock("../../../../editor_host/timeline/useTimelineDirectGenJob", () => ({
  useTimelineDirectGenJob: () => ({
    startEdit: mockStartEdit,
    cancel: mockCancel,
    cancelEdit: mockCancel
  })
}));

const compatibleModel = {
  type: "video_model",
  id: "edit-model",
  name: "Edit model",
  provider: "provider-a",
  supported_tasks: ["video_to_video"],
  resolutions: ["720p"]
};

const makeVideoClip = (
  overrides: Partial<TimelineClip> = {}
): TimelineClip => {
  const track = makeTrack({ type: "video", name: "V1" });
  return makeClip({
    id: "clip-1",
    trackId: track.id,
    name: "Source",
    mediaType: "video",
    sourceType: "imported",
    currentAssetId: "asset-1",
    startMs: 1000,
    durationMs: 4000,
    ...overrides
  });
};

const renderPanel = (clip: TimelineClip) => {
  act(() => {
    useTimelineStore.setState({
      sequenceId: "sequence-1",
      tracks: [],
      clips: [clip]
    });
  });
  return render(
    <ThemeProvider theme={mockTheme}>
      <AIEditClipPanel clipId={clip.id} />
    </ThemeProvider>
  );
};

describe("AIEditClipPanel", () => {
  beforeEach(() => {
    mockUseVideoModelsByProvider.mockReturnValue({
      models: [compatibleModel],
      isLoading: false,
      error: null,
      refetch: jest.fn()
    });
    mockStartEdit.mockReset().mockResolvedValue("request-1");
    mockCancel.mockReset();
    useTimelineStore.setState({ sequenceId: null, tracks: [], clips: [] });
    useDirectGenPendingStore.setState({
      pending: {},
      durationSamples: {},
      editSettlements: {},
      editFailures: {}
    });
  });

  it("exposes Edit video for imported, direct-generated, and workflow-bound clips", () => {
    const clips = [
      makeVideoClip({ sourceType: "imported" }),
      makeVideoClip({ sourceType: "generated", bindingKind: "text-to-video" }),
      makeVideoClip({
        sourceType: "generated",
        bindingKind: "workflow",
        workflowId: "workflow-1"
      })
    ];
    for (const clip of clips) {
      const view = renderPanel(clip);
      expect(screen.getByText("AI edit")).toBeTruthy();
      expect(screen.getByTestId("ai-edit-submit")).toHaveTextContent("Edit video");
      view.unmount();
    }
  });

  it("explains why audio, missing-asset, and complex-retime clips cannot be edited", () => {
    const clips = [
      makeVideoClip({ mediaType: "audio" }),
      makeVideoClip({ currentAssetId: undefined }),
      makeVideoClip({ timeRemap: { keyframes: [{ t: 0, sourceMs: 0 }] } })
    ];
    for (const clip of clips) {
      const view = renderPanel(clip);
      expect(screen.getByText("Edit video unavailable")).toBeTruthy();
      expect(screen.getByRole("status").textContent).toMatch(/Edit video/);
      view.unmount();
    }
  });

  it("explains when no compatible model is available", () => {
    mockUseVideoModelsByProvider.mockReturnValue({
      models: [],
      isLoading: false,
      error: null,
      refetch: jest.fn()
    });
    renderPanel(makeVideoClip());

    expect(screen.getByText("No compatible model")).toBeTruthy();
    expect(screen.getByText(/video_to_video/)).toBeTruthy();
    expect(screen.getByTestId("ai-edit-submit")).toBeDisabled();
  });

  it("preselects the first compatible model when the panel mounts", async () => {
    renderPanel(makeVideoClip());

    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent(
        "Edit model"
      )
    );
  });

  it("captures the same source eligibility for generated and imported clips", () => {
    const imported = getMediaEditEligibility("sequence-1", makeVideoClip());
    const generated = getMediaEditEligibility(
      "sequence-1",
      makeVideoClip({ sourceType: "generated", bindingKind: "workflow" })
    );

    expect(imported.ok).toBe(true);
    expect(generated.ok).toBe(true);
  });

  it("shows an animated loading status while an edit is generating", () => {
    const clip = makeVideoClip();
    const request = createMediaEditRequest({
      sourceContext: {
        sequenceId: "sequence-1",
        clipId: clip.id,
        sourceAssetId: clip.currentAssetId ?? "",
        sourceStartMs: 0,
        sourceEndMs: clip.durationMs,
        timelineStartMs: clip.startMs,
        timelineDurationMs: clip.durationMs,
        speedMultiplier: 1
      },
      instruction: "make it a cartoon",
      provider: "provider-a",
      model: "edit-model"
    });
    useDirectGenPendingStore.setState({
      pending: {
        "sequence-1": [
          {
            clipId: clip.id,
            requestId: "request-active",
            startedAt: Date.now(),
            bucket: "video-edit:edit-model",
            mediaEdit: request
          }
        ]
      }
    });

    renderPanel(clip);

    expect(
      screen.getByRole("status")
    ).toHaveTextContent("Editing video");
    expect(screen.getByTestId("ai-edit-submit")).toHaveTextContent("Cancel");
  });

  it("hides the previous failure while a retry is generating", () => {
    const clip = makeVideoClip();
    const request = createMediaEditRequest({
      sourceContext: {
        sequenceId: "sequence-1",
        clipId: clip.id,
        sourceAssetId: clip.currentAssetId ?? "",
        sourceStartMs: 0,
        sourceEndMs: clip.durationMs,
        timelineStartMs: clip.startMs,
        timelineDurationMs: clip.durationMs,
        speedMultiplier: 1
      },
      instruction: "make it a cartoon",
      provider: "provider-a",
      model: "edit-model"
    });
    useDirectGenPendingStore.setState({
      pending: {
        "sequence-1": [
          {
            clipId: clip.id,
            requestId: "request-retry",
            startedAt: Date.now(),
            bucket: "video-edit:edit-model",
            mediaEdit: request
          }
        ]
      },
      editSettlements: {
        "request-failed": {
          requestId: "request-failed",
          sequenceId: "sequence-1",
          clipId: clip.id,
          status: "failed",
          settledAt: Date.now() - 1_000,
          assetIds: [],
          mediaEdit: request
        }
      }
    });

    renderPanel(clip);

    expect(screen.queryByText(/provider failed this edit/i)).toBeNull();
    expect(screen.queryByText(/edit failed.*retry/i)).toBeNull();
    expect(
      screen.getByRole("status")
    ).toHaveTextContent("Editing video");
  });

  it("shows captured terminal settlement details and keeps retry actionable", async () => {
    const clip = makeVideoClip();
    const request = createMediaEditRequest({
      sourceContext: {
        sequenceId: "sequence-1",
        clipId: clip.id,
        sourceAssetId: clip.currentAssetId ?? "",
        sourceStartMs: 0,
        sourceEndMs: clip.durationMs,
        timelineStartMs: clip.startMs,
        timelineDurationMs: clip.durationMs,
        speedMultiplier: 1
      },
      instruction: "remove the crowd",
      provider: "provider-a",
      model: "edit-model"
    });
    useDirectGenPendingStore.setState({
      editSettlements: {
        "request-cancelled": {
          requestId: "request-cancelled",
          sequenceId: "sequence-1",
          clipId: clip.id,
          status: "cancelled",
          settledAt: Date.now(),
          assetIds: [],
          mediaEdit: request
        }
      }
    });

    renderPanel(clip);

    await waitFor(() => {
      expect(screen.getByTestId("ai-edit-instruction")).toHaveValue(
        "remove the crowd"
      );
    });
    expect(
      screen.getByText(/edit was cancelled.*accepted media was left unchanged/i)
    ).toBeTruthy();
    expect(screen.getByTestId("ai-edit-submit")).toHaveTextContent("Retry");
    expect(screen.getByTestId("ai-edit-submit")).not.toBeDisabled();
  });

  it("sends the edit as a take unless Replace clip is chosen", async () => {
    renderPanel(makeVideoClip());
    await waitFor(() =>
      expect(screen.getByTestId("ai-edit-submit")).toBeDisabled()
    );
    fireEvent.change(screen.getByTestId("ai-edit-instruction"), {
      target: { value: "Make it golden hour" }
    });
    await waitFor(() =>
      expect(screen.getByTestId("ai-edit-submit")).not.toBeDisabled()
    );

    fireEvent.click(screen.getByTestId("ai-edit-submit"));
    await waitFor(() => expect(mockStartEdit).toHaveBeenCalledTimes(1));
    expect(mockStartEdit.mock.calls[0]).toEqual([
      expect.objectContaining({ replaceOnLand: false })
    ]);

    fireEvent.click(screen.getByTestId("ai-edit-landing-replace"));
    expect(screen.getByText(/replaces the clip when it finishes/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("ai-edit-submit"));
    await waitFor(() => expect(mockStartEdit).toHaveBeenCalledTimes(2));
    expect(mockStartEdit.mock.calls[1]).toEqual([
      expect.objectContaining({ replaceOnLand: true })
    ]);
  });
});
