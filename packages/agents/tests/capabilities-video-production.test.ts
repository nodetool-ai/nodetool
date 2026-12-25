import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  ModelObserver,
  Storyboard,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";

import {
  prepareVideoProduction,
  preflightVideoProduction,
  previewVideoProductionSelection,
  acceptVideoProductionCandidates,
  inspectVideoProductionCandidates,
  submitVideoProduction,
  validateVideoProductionAcceptance,
  type VideoProductionCandidate
} from "../src/capabilities/video-production.js";

const REQUEST = {
  batch_id: "batch-1",
  authorization: { owner_id: "owner-1", project_id: "project-1" },
  destination: {
    document_id: "storyboard-1",
    target_type: "storyboard_shot" as const,
    target_id: "shot-1",
    target_revision: "revision-1"
  },
  review: { status: "reviewed" as const, plan_fingerprint: "plan-1" },
  operation: "initial_generation" as const,
  visual_treatment: "product_close_up" as const,
  speech_mode: "none" as const,
  route: "reference_to_video" as const,
  provider: "fake",
  model: "reference-model",
  prompt: "A product rotates on a clean studio table.",
  required_reference_asset_ids: ["product-asset"],
  reference_asset_ids: ["product-asset"],
  candidate_count: 2,
  timing: {
    requested_duration_ms: 5_000,
    playable_start_ms: 0,
    playable_duration_ms: 5_000
  },
  output_format: "video/mp4",
  generation_params: { aspect_ratio: "9:16" }
};

function readyCandidates(
  request: Record<string, unknown> & typeof REQUEST = REQUEST
): VideoProductionCandidate[] {
  const prepared = prepareVideoProduction(request);
  if ("code" in prepared) {
    throw new Error(prepared.message);
  }
  return prepared.candidate_requests.map((candidate) => ({
    ...candidate,
    status: "ready",
    assetId: `asset-${candidate.variationIndex}`,
    asset_ids: [`asset-${candidate.variationIndex}`],
    documentId: request.destination.document_id,
    document_id: request.destination.document_id,
    authorization: REQUEST.authorization,
    preconditions: candidate.snapshot.preconditions,
    active: false,
    accepted: false,
    timing: {
      requested_duration_ms: 5_000,
      playable_duration_ms: 5_000,
      output_duration_ms: 5_000,
      status: "valid"
    }
  }));
}

describe("AI-video production capability contract", () => {
  it("prepare_video_production requires a reviewed request and validates its references", () => {
    expect(preflightVideoProduction(REQUEST)).toMatchObject({
      ok: true,
      request: { prompt: REQUEST.prompt }
    });

    expect(
      preflightVideoProduction({
        ...REQUEST,
        review: { status: "draft", plan_fingerprint: "plan-1" }
      })
    ).toMatchObject({ ok: false, error: { code: "review_required" } });

    expect(
      preflightVideoProduction({
        ...REQUEST,
        reference_asset_ids: []
      })
    ).toMatchObject({
      ok: false,
      error: { code: "required_reference_assets_missing" }
    });
  });

  it("prepare_video_production freezes stable candidate identities before dispatch", () => {
    const prepared = prepareVideoProduction(REQUEST);
    if ("code" in prepared) {
      throw new Error(prepared.message);
    }

    expect(prepared.candidate_requests).toEqual([
      expect.objectContaining({
        candidateId:
          "candidate:variation:batch-1:storyboard_shot:shot-1:1",
        requestId:
          "request:candidate:variation:batch-1:storyboard_shot:shot-1:1",
        variationIndex: 1
      }),
      expect.objectContaining({
        candidateId:
          "candidate:variation:batch-1:storyboard_shot:shot-1:2",
        requestId:
          "request:candidate:variation:batch-1:storyboard_shot:shot-1:2",
        variationIndex: 2
      })
    ]);
    expect(prepared.candidate_requests[0]?.snapshot).toMatchObject({
      documentId: "storyboard-1",
      referenceAssetIds: ["product-asset"],
      requestedDurationMs: 5_000
    });
    expect(Object.isFrozen(prepared.candidate_requests[0]?.snapshot)).toBe(
      true
    );
  });

  it("prepare_video_production rejects text-only routes when references would be dropped", () => {
    expect(
      preflightVideoProduction({ ...REQUEST, route: "text_to_video" })
    ).toMatchObject({ ok: false, error: { code: "text_only_route_rejected" } });
  });

  it("prepare_video_production rejects unsupported on-camera fallback and speech that exceeds the slot", () => {
    const speechRequest = {
      ...REQUEST,
      speech_mode: "on_camera" as const,
      route: "reference_to_video" as const,
      speech_snapshot: {
        text: "Watch this.",
        audio_asset_id: "audio-1",
        entity_id: "character-1",
        measured_duration_ms: 6_000,
        word_timings: []
      },
      character_reference_asset_id: "character-1",
      performance_source_asset_id: "face-video-1",
      reference_asset_ids: ["product-asset", "character-1", "face-video-1"],
      required_reference_asset_ids: ["face-video-1"]
    };
    expect(preflightVideoProduction(speechRequest)).toMatchObject({
      ok: false,
      error: { code: "on_camera_route_required" }
    });
  });

  it("submit_video_production rejects malformed manifests, inspect_video_production_candidates returns preview-only selections, and accept_video_production_candidates validates an explicit acceptance set", async () => {
    const candidates = readyCandidates();
    const preview = previewVideoProductionSelection(candidates, {
      kind: "preview_take",
      batch_id: "batch-1",
      document_id: "storyboard-1",
      selection: {
        "shot-1": candidates[0]?.candidateId
      }
    });
    expect(preview).toMatchObject({
      kind: "preview_take",
      persisted: false,
      autosave: false,
      exportable: false
    });

    const accepted = validateVideoProductionAcceptance(
      candidates,
      [candidates[0]?.candidateId ?? ""],
      "revision-1"
    );
    expect(accepted).toMatchObject({ ok: true });

    await expect(
      submitVideoProduction.impl({} as never, { prepared: {} })
    ).resolves.toMatchObject({
      ok: false,
      code: "prepared_schema_unsupported"
    });
    await expect(
      inspectVideoProductionCandidates.impl({} as never, { candidates: [] })
    ).resolves.toMatchObject({ ok: false, code: "candidates_required" });
    await expect(
      acceptVideoProductionCandidates.impl({} as never, {})
    ).resolves.toMatchObject({ ok: false, code: "acceptance_request_invalid" });
  });
});

/**
 * A revision conflict names the revision the target is at and the one the
 * caller held, and says nothing was written, so the caller can re-read instead
 * of repeating the same stale call.
 */
describe("video production revision conflicts", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  const run = () =>
    createCapabilityRun({
      context: { userId: "owner-1" } as unknown as ProcessingContext,
      gate: UNGATED
    });

  /** A storyboard row the destination resolves, at revision 1. */
  async function destinationBoard() {
    return Storyboard.create<Storyboard>({
      id: "storyboard-1",
      user_id: "owner-1",
      project_id: "project-1",
      name: "Board",
      document: JSON.stringify({
        screenplay: null,
        entityIds: [],
        aspectRatio: "9:16",
        shots: [
          {
            type: "shot",
            id: "shot-1",
            index: 0,
            action: "beat",
            status: "planned",
            duration_seconds: 5
          }
        ]
      })
    });
  }

  it("names both revisions when a selected candidate targets another one", () => {
    const candidates = readyCandidates();
    const result = validateVideoProductionAcceptance(
      candidates,
      [candidates[0]?.candidateId ?? ""],
      "revision-2"
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "target_revision_conflict",
        message: expect.stringContaining('targets revision "revision-1", not "revision-2"')
      }
    });
  });

  it("submit names the target's revision and the prepared one", async () => {
    const board = await destinationBoard();
    const prepared = prepareVideoProduction(REQUEST);
    if ("code" in prepared) throw new Error(prepared.message);
    const result = await submitVideoProduction.impl(run(), { prepared });
    expect(result).toMatchObject({
      ok: false,
      code: "target_revision_conflict",
      target_revision: String(board.revision),
      error:
        `The target is at revision "${board.revision}", but the request was ` +
        `prepared against "revision-1". Nothing was submitted. Prepare the ` +
        `request again.`
    });
  });

  it("accept names the destination's revision and the expected one", async () => {
    const board = await destinationBoard();
    const candidates = readyCandidates().map((candidate) => ({
      ...candidate,
      result: {
        sourceDurationMs: 5_000,
        playableWindow: { startMs: 0, endMs: 5_000 }
      }
    }));
    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_take",
      batch_id: "batch-1",
      document_id: "storyboard-1",
      project_id: "project-1",
      candidates,
      selection: { "shot-1": candidates[0]?.candidateId },
      targets: [
        {
          destination_id: "shot-1",
          destination_kind: "storyboard_shot",
          expected_target_revision: "revision-1"
        }
      ]
    });
    expect(result).toMatchObject({
      ok: false,
      code: "target_revision_conflict",
      error:
        `Destination shot-1 is at revision "${board.revision}", not ` +
        `"revision-1". Nothing was accepted. Inspect the candidates again.`
    });
  });
});

describe("accept_video_production_candidates on timeline clips", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  const run = () =>
    createCapabilityRun({
      context: { userId: "owner-1" } as unknown as ProcessingContext,
      gate: UNGATED
    });

  /** A timeline with two empty video clips, or one holding `currentAssetId`. */
  async function destinationTimeline(currentAssetId?: string) {
    const track = makeTrack({ id: "track-1", type: "video" });
    const clip = (id: string, startMs: number) =>
      makeClip({
        id,
        name: id,
        trackId: track.id,
        mediaType: "video",
        startMs,
        durationMs: 5_000,
        ...(currentAssetId !== undefined && id === "clip-1" && { currentAssetId })
      });
    return TimelineSequence.create<TimelineSequence>({
      id: "timeline-1",
      user_id: "owner-1",
      project_id: "project-1",
      name: "Cut",
      fps: 30,
      width: 1080,
      height: 1920,
      duration_ms: 10_000,
      document: JSON.stringify({
        tracks: [track],
        clips: [clip("clip-1", 0), clip("clip-2", 5_000)],
        markers: []
      })
    });
  }

  /** Ready candidates with the measured media a ready timed candidate needs. */
  const measured = (candidates: VideoProductionCandidate[]) =>
    candidates.map((candidate) => ({
      ...candidate,
      result: { sourceDurationMs: 5_000, playableWindow: { startMs: 0, endMs: 5_000 } }
    }));

  function timelineCandidates(clipId: string, revision: string, batchId = "batch-1") {
    return measured(readyCandidates({
      ...REQUEST,
      batch_id: batchId,
      destination: {
        document_id: "timeline-1",
        target_type: "timeline_clip",
        target_id: clipId,
        target_revision: revision
      }
    } as typeof REQUEST));
  }

  async function clipsOf() {
    const row = await TimelineSequence.findById("timeline-1");
    if (!row) throw new Error("timeline is gone");
    return { row, clips: row.toDocument().clips };
  }

  it("use_take lands the chosen candidate and makes it the clip's media", async () => {
    const timeline = await destinationTimeline();
    const revision = String(timeline.revision);
    const candidates = timelineCandidates("clip-1", revision);
    const chosen = candidates[1];
    if (!chosen) throw new Error("expected two candidates");

    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_take",
      batch_id: "batch-1",
      document_id: "timeline-1",
      project_id: "project-1",
      candidates,
      selection: { "clip-1": chosen.candidateId },
      targets: [
        {
          destination_id: "clip-1",
          destination_kind: "timeline_clip",
          expected_target_revision: revision
        }
      ]
    });

    expect(result).toMatchObject({
      ok: true,
      applied: true,
      accepted_candidate_ids: [chosen.candidateId]
    });
    const { row, clips } = await clipsOf();
    expect(row.revision).toBe(timeline.revision + 1);
    const [clip1, clip2] = clips;
    expect(clip1?.currentAssetId).toBe("asset-2");
    expect(clip1?.versions?.map((take) => take.candidateId)).toEqual([chosen.candidateId]);
    expect(clip1?.activeTakeId).toBe(chosen.requestId);
    expect(clip2?.currentAssetId).toBeUndefined();
    expect(clip2?.versions ?? []).toEqual([]);
  });

  it("use_take keeps the replaced media as a baseline take", async () => {
    const timeline = await destinationTimeline("original-asset");
    const revision = String(timeline.revision);
    const candidates = timelineCandidates("clip-1", revision);
    const chosen = candidates[0];
    if (!chosen) throw new Error("expected a candidate");

    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_take",
      batch_id: "batch-1",
      document_id: "timeline-1",
      project_id: "project-1",
      candidates,
      selection: { "clip-1": chosen.candidateId },
      targets: [
        {
          destination_id: "clip-1",
          destination_kind: "timeline_clip",
          expected_target_revision: revision
        }
      ]
    });

    expect(result).toMatchObject({ ok: true, applied: true });
    const clip = (await clipsOf()).clips[0];
    expect(clip?.currentAssetId).toBe("asset-1");
    expect(clip?.versions?.map((take) => take.assetId).sort()).toEqual([
      "asset-1",
      "original-asset"
    ]);
  });

  it("use_draft applies one candidate per clip in one write", async () => {
    const timeline = await destinationTimeline();
    const revision = String(timeline.revision);
    const first = timelineCandidates("clip-1", revision)[0];
    const second = timelineCandidates("clip-2", revision)[1];
    if (!first || !second) throw new Error("expected candidates");

    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_draft",
      batch_id: "batch-1",
      document_id: "timeline-1",
      project_id: "project-1",
      candidates: [first, second],
      selection: { "clip-1": first.candidateId, "clip-2": second.candidateId },
      targets: ["clip-1", "clip-2"].map((id) => ({
        destination_id: id,
        destination_kind: "timeline_clip",
        expected_target_revision: revision
      }))
    });

    expect(result).toMatchObject({ ok: true, applied: true });
    const { row, clips } = await clipsOf();
    expect(row.revision).toBe(timeline.revision + 1);
    expect(clips.map((clip) => clip.currentAssetId)).toEqual(["asset-1", "asset-2"]);
  });

  it("use_draft refuses a clip that already has accepted media and writes nothing", async () => {
    const timeline = await destinationTimeline("original-asset");
    const revision = String(timeline.revision);
    const first = timelineCandidates("clip-1", revision)[0];
    const second = timelineCandidates("clip-2", revision)[0];
    if (!first || !second) throw new Error("expected candidates");

    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_draft",
      batch_id: "batch-1",
      document_id: "timeline-1",
      project_id: "project-1",
      candidates: [first, second],
      selection: { "clip-1": first.candidateId, "clip-2": second.candidateId },
      targets: ["clip-1", "clip-2"].map((id) => ({
        destination_id: id,
        destination_kind: "timeline_clip",
        expected_target_revision: revision
      }))
    });

    expect(result).toMatchObject({ ok: false, code: "use_draft_conflict" });
    const { row, clips } = await clipsOf();
    expect(row.revision).toBe(timeline.revision);
    expect(clips.map((clip) => clip.currentAssetId)).toEqual(["original-asset", undefined]);
    expect(clips.every((clip) => (clip.versions ?? []).length === 0)).toBe(true);
  });

  it("still refuses storyboard shots, naming the supported destination", async () => {
    const board = await Storyboard.create<Storyboard>({
      id: "storyboard-1",
      user_id: "owner-1",
      project_id: "project-1",
      name: "Board",
      document: JSON.stringify({
        screenplay: null,
        entityIds: [],
        aspectRatio: "9:16",
        shots: [
          {
            type: "shot",
            id: "shot-1",
            index: 0,
            action: "beat",
            status: "planned",
            duration_seconds: 5
          }
        ]
      })
    });
    const revision = String(board.revision);
    const candidates = measured(
      readyCandidates({
        ...REQUEST,
        destination: { ...REQUEST.destination, target_revision: revision }
      })
    );

    const result = await acceptVideoProductionCandidates.impl(run(), {
      action: "use_take",
      batch_id: "batch-1",
      document_id: "storyboard-1",
      project_id: "project-1",
      candidates,
      selection: { "shot-1": candidates[0]?.candidateId },
      targets: [
        {
          destination_id: "shot-1",
          destination_kind: "storyboard_shot",
          expected_target_revision: revision
        }
      ]
    });

    expect(result).toMatchObject({
      ok: false,
      code: "unsupported_acceptance_destination",
      unsupported_destination_kinds: ["storyboard_shot"]
    });
  });
});
