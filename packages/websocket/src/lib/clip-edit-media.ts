/**
 * The media work of storyboard range edits for one caller: fit a model's
 * answer to its range, and compose the playable clip from the base clip and
 * the kept edits. Every asset read here must belong to the caller, and the
 * result is a video asset in the board's project.
 */

import { Asset, Storyboard } from "@nodetool-ai/models";
import { getAssetAdapter } from "@nodetool-ai/asset-services/storage";
import { retrieveAssetBytes } from "@nodetool-ai/asset-services/asset-paths";
import { saveProjectAsset } from "@nodetool-ai/asset-services/project-asset";
import {
  ClipEditInputError,
  composeClipEdits,
  fitClipEditResult
} from "@nodetool-ai/runtime/compose-clip-edits";
import type {
  ClipMediaOutput,
  ComposeClipInput,
  FitClipEditInput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { ApiErrorCode } from "../error-codes.js";
import { throwApiError } from "../trpc/error-formatter.js";
import { hasDocumentRole } from "./document-access.js";

async function editableBoard(
  userId: string,
  storyboardId: string
): Promise<Storyboard> {
  const board = await Storyboard.findById(storyboardId);
  if (
    !board ||
    !(await hasDocumentRole("storyboard", board, userId, "editor"))
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Storyboard not found");
  }
  return board;
}

async function ownedVideoBytes(
  userId: string,
  assetId: string
): Promise<Uint8Array> {
  const asset = await Asset.find(userId, assetId);
  if (!asset || !asset.content_type.startsWith("video/")) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Video asset not found");
  }
  const bytes = await retrieveAssetBytes(
    getAssetAdapter(),
    userId,
    asset.id,
    asset.content_type
  );
  if (!bytes) {
    throwApiError(ApiErrorCode.NOT_FOUND, "Video bytes not found");
  }
  return bytes;
}

async function storeClip(
  userId: string,
  board: Storyboard,
  name: string,
  bytes: Uint8Array
): Promise<ClipMediaOutput> {
  const asset = await saveProjectAsset({
    projectId: board.project_id,
    userId,
    name,
    contentType: "video/mp4",
    bytes
  });
  const { probeDurationSec } = await import("@nodetool-ai/runtime/media");
  return {
    assetId: asset.id,
    durationSeconds: (await probeDurationSec(bytes)) ?? 0
  };
}

function mapClipEditError(error: unknown): never {
  if (error instanceof ClipEditInputError) {
    throwApiError(
      error.code === "not_found"
        ? ApiErrorCode.NOT_FOUND
        : ApiErrorCode.INVALID_INPUT,
      error.message
    );
  }
  throw error;
}

export async function composeBoardClip(
  userId: string,
  input: ComposeClipInput,
  signal?: AbortSignal
): Promise<ClipMediaOutput> {
  const board = await editableBoard(userId, input.storyboardId);
  const ranges = new Map(
    input.results.map((r) => [r.asset_id, r.range_seconds])
  );
  for (const segment of input.segments) {
    const known = segment.edit_id
      ? ranges.has(segment.asset_id)
      : segment.asset_id === input.baseAssetId;
    if (!known) {
      throwApiError(
        ApiErrorCode.INVALID_INPUT,
        "A segment names a video that is neither the base clip nor a result."
      );
    }
  }
  const base = await ownedVideoBytes(userId, input.baseAssetId);
  const results = new Map<string, { bytes: Uint8Array; rangeSeconds: number }>();
  for (const [assetId, rangeSeconds] of ranges) {
    results.set(assetId, {
      bytes: await ownedVideoBytes(userId, assetId),
      rangeSeconds
    });
  }
  let composed: Uint8Array;
  try {
    composed = await composeClipEdits({
      base,
      segments: input.segments,
      results,
      signal
    });
  } catch (error) {
    mapClipEditError(error);
  }
  return storeClip(userId, board, "Edited clip", composed);
}

export async function fitBoardClipEdit(
  userId: string,
  input: FitClipEditInput,
  signal?: AbortSignal
): Promise<ClipMediaOutput> {
  const board = await editableBoard(userId, input.storyboardId);
  const resultBytes = await ownedVideoBytes(userId, input.assetId);
  let fitted: Uint8Array;
  try {
    fitted = await fitClipEditResult({
      result: resultBytes,
      sliceSeconds: input.sliceSeconds,
      offsetSeconds: input.offsetSeconds,
      durationSeconds: input.durationSeconds,
      signal
    });
  } catch (error) {
    mapClipEditError(error);
  }
  return storeClip(userId, board, "Clip edit", fitted);
}
