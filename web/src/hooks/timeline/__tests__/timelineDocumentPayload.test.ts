/** @jest-environment node */
import { buildTimelineDocumentPayload } from "@nodetool-ai/timeline-editor/hooks/timelineDocumentPayload";

describe("buildTimelineDocumentPayload", () => {
  const baseState = {
    tracks: [{ id: "t1", name: "Track 1", type: "video" as const, clips: [] }],
    trackFolders: [{ id: "folder-1", name: "Scene" }],
    clips: { c1: { id: "c1", trackId: "t1", startTime: 0, endTime: 5 } },
    markers: [{ id: "m1", time: 2, label: "Intro" }],
    mediaTracks: [{ id: "subject-1" }],
    transcript: { segments: [] },
    scriptEnabled: true,
    tempo: {
      bpm: 90,
      offsetMs: 0,
      timeSignature: { beatsPerBar: 4, beatUnit: 4 }
    }
  };

  it("picks exactly the document fields from state", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(Object.keys(payload).sort()).toEqual([
      "camera2d",
      "clips",
      "markers",
      "master",
      "mediaTracks",
      "music",
      "scriptEnabled",
      "setup",
      "storyboardMaterializations",
      "tempo",
      "trackFolders",
      "tracks",
      "transcript"
    ]);
  });

  it("sends the guided-setup state as undefined when there is none", () => {
    // Undefined, not null: `timelineDocument` reads an absent `setup` as a
    // sequence that never went through the flow, and null would not parse.
    expect(
      buildTimelineDocumentPayload(baseState as never).setup
    ).toBeUndefined();
  });

  it("carries the music marker through saves (CE7)", () => {
    const music = { autoCrossfadeMs: 10 };
    expect(
      buildTimelineDocumentPayload({ ...baseState, music } as never).music
    ).toBe(music);
  });

  it("preserves the tracks array by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.tracks).toBe(baseState.tracks);
  });

  it("carries storyboard ownership through saves", () => {
    const storyboardMaterializations = [{ boardId: "board-1", elementKeys: ["shot-1/product"] }];
    expect(buildTimelineDocumentPayload({ ...baseState, storyboardMaterializations } as never).storyboardMaterializations)
      .toBe(storyboardMaterializations);
  });

  it("preserves track folders by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.trackFolders).toBe(baseState.trackFolders);
  });

  it("preserves the clips object by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.clips).toBe(baseState.clips);
  });

  it("preserves the markers array by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.markers).toBe(baseState.markers);
  });

  it("preserves the media tracks array by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.mediaTracks).toBe(baseState.mediaTracks);
  });

  it("preserves the transcript by reference", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.transcript).toBe(baseState.transcript);
  });

  it("preserves the scriptEnabled flag", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.scriptEnabled).toBe(true);
  });

  it("carries the tempo — without it a midi part reloads at 120 BPM", () => {
    const payload = buildTimelineDocumentPayload(baseState as never);
    expect(payload.tempo).toBe(baseState.tempo);
  });

  it("carries the camera and explicitly clears it after undo", () => {
    const camera2d = { position: { x: 10, y: 20 }, depthPx: 50, focalLengthPx: 1000 };
    expect(buildTimelineDocumentPayload({ ...baseState, camera2d } as never).camera2d).toEqual(camera2d);
    expect(buildTimelineDocumentPayload(baseState as never).camera2d).toBeNull();
  });

  it("excludes extra state fields", () => {
    const stateWithExtras = {
      ...baseState,
      playheadTime: 3,
      zoom: 1.5,
      selectedClipId: "c1"
    };
    const payload = buildTimelineDocumentPayload(stateWithExtras as never);
    expect(payload).not.toHaveProperty("playheadTime");
    expect(payload).not.toHaveProperty("zoom");
    expect(payload).not.toHaveProperty("selectedClipId");
  });
});
