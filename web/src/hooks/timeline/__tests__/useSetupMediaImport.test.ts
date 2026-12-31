import { describe, it, expect, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";
import {
  createTimelineStore,
  useTimelineStore
} from "../../../editor_host/timeline/TimelineStore";
import type { Asset } from "../../../stores/ApiTypes";

const importVideoWithAudioMock =
  jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock("../../../editor_host/timeline/hooks/useVideoAudioImport", () => ({
  importVideoWithAudio: (...args: unknown[]) =>
    importVideoWithAudioMock(...args)
}));

type UploadInput = {
  file: File;
  onCompleted: (asset: Asset) => void;
  onFailed: (error: string) => void;
};
const uploadAssetMock = jest.fn<(input: UploadInput) => void>();
jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (
    selector: (state: { uploadAsset: (input: UploadInput) => void }) => unknown
  ) => selector({ uploadAsset: (input) => uploadAssetMock(input) })
}));

import {
  importSetupMedia,
  useSetupMediaImport,
  type SetupMediaImportResult
} from "../../../editor_host/timeline/hooks/useSetupMediaImport";

const asset = (id: string, contentType: string, duration = 2): Asset =>
  ({
    id,
    user_id: "u1",
    parent_id: "root",
    name: `${id}`,
    content_type: contentType,
    workflow_id: null,
    created_at: "2026-01-01T00:00:00Z",
    get_url: `https://cdn.example.com/${id}`,
    thumb_url: null,
    duration
  }) as Asset;

/**
 * PRD § 8.7 criterion 1: dropped media lands as clips in drop order, **before
 * any beat exists**. The ordering is the assertion that matters — the plan
 * written afterwards describes this footage rather than inventing shots over
 * it.
 */
describe("importSetupMedia (criterion 1)", () => {
  it("places clips in drop order before any beat exists", async () => {
    const store = createTimelineStore();
    importVideoWithAudioMock.mockReset();

    await importSetupMedia(store, [
      asset("first", "image/png"),
      asset("second", "image/jpeg", 3),
      asset("third", "audio/wav", 5)
    ]);

    const state = store.getState();
    expect(state.clips.length).toBeGreaterThan(0);
    // No beat, and no plan: the flow has not asked the Director anything yet.
    expect(state.setup?.beats).toBeUndefined();

    const picture = state.clips.filter((clip) => clip.mediaType === "image");
    expect(picture.map((clip) => clip.currentAssetId)).toEqual([
      "first",
      "second"
    ]);
    expect(picture.map((clip) => clip.startMs)).toEqual([0, 2000]);
  });

  it("moves the flow on to the format step once there is a brief", async () => {
    const store = createTimelineStore();
    store.getState().setSetup({ stage: "idea", brief: "a paper boat" });
    const result = await importSetupMedia(store, [asset("only", "image/png")]);
    expect(result.advanced).toBe(true);
    expect(store.getState().setup?.stage).toBe("format");
  });

  it("leaves the stage alone when the upload finishes after the creator moved on", async () => {
    const store = createTimelineStore();
    store.getState().setSetup({ stage: "review", brief: "a paper boat" });
    const result = await importSetupMedia(store, [asset("late", "image/png")]);
    expect(result.advanced).toBe(false);
    expect(store.getState().setup?.stage).toBe("review");
    expect(store.getState().clips.length).toBe(1);
  });

  // F10: step 2 ends in the Director, which refuses an empty brief. Footage
  // dropped with nothing said about it stays on step 1 rather than landing on
  // a button that cannot run.
  it("stays on the idea step when nothing says what to make of the footage", async () => {
    const store = createTimelineStore();
    store.getState().setSetup({ stage: "idea", brief: "  " });
    const result = await importSetupMedia(store, [asset("only", "image/png")]);
    expect(result.advanced).toBe(false);
    expect(store.getState().setup?.stage).toBe("idea");
    expect(store.getState().clips.length).toBe(1);
  });

  it("reports what it placed, in drop order", async () => {
    const store = createTimelineStore();
    const result = await importSetupMedia(store, [
      asset("one", "image/png"),
      asset("notes", "application/pdf"),
      asset("two", "audio/wav")
    ]);
    expect(result.placed.map((a) => a.id)).toEqual(["one", "two"]);
    expect(result.skipped.map((a) => a.id)).toEqual(["notes"]);
  });

  it("puts audio on an audio track and pictures on a video track", async () => {
    const store = createTimelineStore();
    await importSetupMedia(store, [
      asset("pic", "image/png"),
      asset("sound", "audio/mpeg")
    ]);
    const state = store.getState();
    const trackType = (clipId: string) => {
      const clip = state.clips.find((candidate) => candidate.id === clipId);
      return state.tracks.find((track) => track.id === clip?.trackId)?.type;
    };
    const pic = state.clips.find((clip) => clip.currentAssetId === "pic");
    const sound = state.clips.find((clip) => clip.currentAssetId === "sound");
    expect(trackType(pic?.id ?? "")).toBe("video");
    expect(trackType(sound?.id ?? "")).toBe("audio");
  });

  it("sends a video through the existing import, so its audio comes with it", async () => {
    const store = createTimelineStore();
    importVideoWithAudioMock.mockReset();
    importVideoWithAudioMock.mockResolvedValue(undefined);

    await importSetupMedia(store, [asset("movie", "video/mp4", 4)]);

    expect(importVideoWithAudioMock).toHaveBeenCalledTimes(1);
    const [, dropped, , startMs] = importVideoWithAudioMock.mock.calls[0];
    expect((dropped as Asset).id).toBe("movie");
    expect(startMs).toBe(0);
  });

  it("reports a file it cannot place rather than dropping it silently", async () => {
    const store = createTimelineStore();
    const result = await importSetupMedia(store, [
      asset("notes", "application/pdf")
    ]);
    expect(result.skipped.map((a) => a.id)).toEqual(["notes"]);
    expect(store.getState().clips).toEqual([]);
  });
});

describe("useSetupMediaImport", () => {
  it("places the files that uploaded and reports the one that failed", async () => {
    useTimelineStore.getState().reset();
    useTimelineStore.getState().setSetup({ stage: "idea", brief: "a boat" });
    uploadAssetMock.mockReset();
    uploadAssetMock.mockImplementation(({ file, onCompleted, onFailed }) => {
      if (file.name === "broken.png") {
        onFailed("Upload rejected");
        return;
      }
      onCompleted(asset(file.name, "image/png"));
    });
    const { result } = renderHook(() => useSetupMediaImport());

    let outcome: SetupMediaImportResult | undefined;
    await act(async () => {
      outcome = await result.current.importFiles(
        ["first.png", "broken.png", "last.png"].map(
          (name) => new File(["x"], name, { type: "image/png" })
        )
      );
    });

    expect(outcome?.placed.map((placed) => placed.id)).toEqual([
      "first.png",
      "last.png"
    ]);
    expect(outcome?.failed).toEqual([
      { name: "broken.png", reason: "Upload rejected" }
    ]);
    // The failure is listed on step 1, so the flow does not move on.
    expect(outcome?.advanced).toBe(false);
    expect(useTimelineStore.getState().setup?.stage).toBe("idea");
    expect(
      useTimelineStore.getState().clips.map((clip) => clip.currentAssetId)
    ).toEqual(["first.png", "last.png"]);
  });
});
