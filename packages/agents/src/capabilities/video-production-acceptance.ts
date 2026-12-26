import { productionCandidate } from "@nodetool-ai/protocol";
import { TimelineSequence } from "@nodetool-ai/models";
import {
  applyProductionDraft,
  ensureBaselineTake,
  landProductionCandidate,
  makeClipVersion,
  selectTake,
  type TimelineClip
} from "@nodetool-ai/timeline";
import type { CapabilityExport, CapabilityRun } from "./types.js";
import { isNonBlankString, isRecord } from "../utils/type-guards.js";

export const VIDEO_PRODUCTION_ACCEPTANCE_ADAPTER =
  "apply_video_production_acceptance_manifest" as const;

export type VideoProductionAcceptanceAction = "use_take" | "use_draft";

export interface VideoProductionAcceptanceManifest {
  readonly schema_version: string;
  readonly action: VideoProductionAcceptanceAction;
  readonly batch_id: string;
  readonly document_id: string;
  readonly authorization: {
    readonly owner_id: string;
    readonly project_id: string;
  };
  readonly selection: Readonly<Record<string, string>>;
  readonly targets: readonly Readonly<Record<string, unknown>>[];
  readonly candidates: readonly Readonly<Record<string, unknown>>[];
}

export interface VideoProductionAcceptanceAdapterResult {
  readonly ok: boolean;
  readonly applied?: boolean;
  readonly error?: string;
  readonly code?: string;
  readonly [key: string]: unknown;
}

export type VideoProductionAcceptanceAdapter = (
  run: CapabilityRun,
  manifest: VideoProductionAcceptanceManifest
) => Promise<VideoProductionAcceptanceAdapterResult>;

function isAcceptanceManifest(
  value: unknown
): value is VideoProductionAcceptanceManifest {
  return (
    isRecord(value) &&
    typeof value["schema_version"] === "string" &&
    (value["action"] === "use_take" || value["action"] === "use_draft") &&
    typeof value["batch_id"] === "string" &&
    typeof value["document_id"] === "string" &&
    isRecord(value["authorization"]) &&
    isRecord(value["selection"]) &&
    Array.isArray(value["targets"]) &&
    Array.isArray(value["candidates"])
  );
}

/** Wrap one host apply implementation as the private shared adapter capability. */
export function createVideoProductionAcceptanceAdapter(
  adapter: VideoProductionAcceptanceAdapter
): CapabilityExport {
  return {
    spec: {
      name: VIDEO_PRODUCTION_ACCEPTANCE_ADAPTER,
      description:
        "Host-only adapter for applying one validated AI-video acceptance manifest.",
      inputSchema: {
        type: "object",
        properties: { manifest: { type: "object" } },
        required: ["manifest"]
      },
      category: "write",
      userMessage: () => "Applying the validated AI-video selection"
    },
    impl: async (run, params) => {
      const manifest = params["manifest"];
      if (!isAcceptanceManifest(manifest)) {
        return {
          ok: false,
          code: "acceptance_manifest_invalid",
          error: "The video-production acceptance manifest is invalid."
        };
      }
      return adapter(run, manifest);
    }
  };
}

function rejected(
  code: string,
  error: string
): VideoProductionAcceptanceAdapterResult {
  return { ok: false, applied: false, code, error };
}

/**
 * Put a ready candidate on its clip as a take when no client landed it yet.
 * A headless run has no editor to land results, so acceptance lands them.
 */
function landedClip(
  clip: TimelineClip,
  raw: Readonly<Record<string, unknown>>
): TimelineClip | string {
  const parsed = productionCandidate.safeParse(raw);
  if (!parsed.success) return "Candidate contract is invalid.";
  const candidate = parsed.data;
  if ((clip.versions ?? []).some((take) => take.candidateId === candidate.candidateId)) {
    return clip;
  }
  const snapshot = candidate.snapshot;
  if (!snapshot || !candidate.assetId) {
    return `Candidate ${candidate.candidateId} has no persisted asset or snapshot.`;
  }
  const outputDuration = isRecord(raw["timing"])
    ? raw["timing"]["output_duration_ms"]
    : undefined;
  const generationId = raw["generation_id"];
  const version = makeClipVersion({
    id: candidate.requestId,
    jobId: isNonBlankString(generationId) ? generationId : candidate.requestId,
    assetId: candidate.assetId,
    dependencyHash: clip.dependencyHash ?? "",
    paramOverridesSnapshot: {
      prompt: snapshot.prompt,
      provider: snapshot.provider,
      model: snapshot.model,
      referenceAssetIds: [...(snapshot.referenceAssetIds ?? [])]
    },
    source: "generated",
    ...(typeof outputDuration === "number" && { durationMs: outputDuration }),
    ...(snapshot.provider !== undefined && { provider: snapshot.provider }),
    ...(snapshot.model !== undefined && { model: snapshot.model }),
    ...(snapshot.prompt !== undefined && { prompt: snapshot.prompt })
  });
  try {
    return landProductionCandidate(clip, {
      identity: {
        candidateId: candidate.candidateId,
        batchId: candidate.batchId,
        requestId: candidate.requestId,
        variationId: candidate.variationId,
        variationIndex: candidate.variationIndex,
        destinationKind: candidate.destinationKind,
        destinationId: candidate.destinationId
      },
      version: { ...version, productionSnapshot: snapshot }
    });
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

/**
 * The built-in apply for timeline clips: land each selected candidate as a
 * take, then make it the clip's media in one compare-and-set write. `use_take`
 * keeps the replaced media as a baseline take. `use_draft` goes through
 * `applyProductionDraft`, which refuses clips that already have accepted media.
 */
export async function applyTimelineAcceptance(
  run: CapabilityRun,
  manifest: VideoProductionAcceptanceManifest
): Promise<VideoProductionAcceptanceAdapterResult> {
  const { owner_id: ownerId, project_id: projectId } = manifest.authorization;
  if (ownerId !== run.context.userId) {
    return rejected("owner_mismatch", "The acceptance owner does not match this run.");
  }
  const row = await TimelineSequence.findById(manifest.document_id);
  if (!row || row.user_id !== ownerId || row.project_id !== projectId) {
    return rejected(
      "destination_not_found",
      "The timeline destination was not found in this project."
    );
  }
  const revision = String(row.revision);
  for (const target of manifest.targets) {
    if (target["expected_target_revision"] !== revision) {
      return rejected(
        "target_revision_conflict",
        `The timeline is at revision ${JSON.stringify(revision)}. Nothing was ` +
          "accepted. Inspect the candidates again."
      );
    }
  }
  const document = row.toDocument();
  const clips = new Map(document.clips.map((clip) => [clip.id, clip]));
  for (const [clipId, candidateId] of Object.entries(manifest.selection)) {
    const clip = clips.get(clipId);
    if (!clip) {
      return rejected("target_not_found", `Timeline clip ${clipId} no longer exists.`);
    }
    const raw = manifest.candidates.find((item) => item["candidateId"] === candidateId);
    if (!raw) {
      return rejected("candidate_not_found", `Candidate ${candidateId} was not included.`);
    }
    const landed = landedClip(clip, raw);
    if (typeof landed === "string") return rejected("candidate_landing_failed", landed);
    clips.set(clipId, landed);
  }

  let nextClips: TimelineClip[];
  if (manifest.action === "use_draft") {
    const draft = applyProductionDraft(
      {
        fps: row.fps,
        width: row.width,
        height: row.height,
        tracks: document.tracks,
        clips: document.clips.map((clip) => clips.get(clip.id) ?? clip),
        markers: document.markers,
        playheadMs: 0,
        selectedClipIds: []
      },
      manifest.selection,
      manifest.batch_id
    );
    if (!draft.ok) return rejected("use_draft_conflict", draft.error);
    nextClips = draft.state.clips;
  } else {
    const [clipId, candidateId] = Object.entries(manifest.selection)[0] ?? [];
    const clip = clipId === undefined ? undefined : clips.get(clipId);
    const take = clip?.versions?.find((item) => item.candidateId === candidateId);
    if (!clip || !take) {
      return rejected("candidate_not_found", `Candidate ${candidateId} is not on its clip.`);
    }
    if (clip.mediaType === "model3d") {
      return rejected(
        "unsupported_acceptance_destination",
        `Clip "${clip.name}" cannot accept a production video candidate.`
      );
    }
    const selected = selectTake(ensureBaselineTake(clip), take.id);
    clips.set(clip.id, selected);
    nextClips = document.clips.map((item) => clips.get(item.id) ?? item);
  }

  const saved = await TimelineSequence.updateDocumentIfUnchanged(
    row.id,
    row.updated_at,
    { ...document, clips: nextClips }
  );
  if (!saved) {
    return rejected(
      "target_revision_conflict",
      "The timeline changed while the selection was applied. Nothing was " +
        "accepted. Inspect the candidates again."
    );
  }
  return {
    ok: true,
    applied: true,
    action: manifest.action,
    document_id: manifest.document_id,
    accepted_candidate_ids: Object.values(manifest.selection),
    target_revision: String(saved.revision)
  };
}
