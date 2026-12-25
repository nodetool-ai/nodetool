/**
 * Reads behind a storyboard's review link.
 *
 * A `public` share token lets anyone play one storyboard: its shots in board
 * order, each with its current still and clip. It never becomes a
 * collaborator grant. Unknown, revoked, and non-public tokens all answer the
 * same NOT_FOUND, so a caller cannot tell a view or edit token from a dead
 * one.
 */

import { DocumentShare, Storyboard } from "@nodetool-ai/models";
import {
  isShortResourceId,
  resolveEffectiveProductionRequirement,
  type Shot
} from "@nodetool-ai/protocol";
import type { PublicSharedStoryboard } from "@nodetool-ai/protocol/api-schemas/document-sharing.js";

import { ApiErrorCode } from "../error-codes.js";
import { throwApiError } from "../trpc/error-formatter.js";

const UNAVAILABLE = "Share link is invalid or revoked";

/** The two pictures of a shot a review link serves. */
export type PublicShotSlot = "still" | "clip";

/** The storyboard behind an active review token, else NOT_FOUND. */
export async function loadPublicShareStoryboard(
  token: string
): Promise<Storyboard> {
  const share = await DocumentShare.findByToken(token);
  if (
    !share ||
    share.isRevoked ||
    share.role !== "public" ||
    share.document_type !== "storyboard"
  ) {
    throwApiError(ApiErrorCode.NOT_FOUND, UNAVAILABLE);
  }
  const board = await Storyboard.findById(share.document_id);
  if (!board) {
    throwApiError(ApiErrorCode.NOT_FOUND, UNAVAILABLE);
  }
  return board;
}

/** A board's shots, with the ones kept only on an older screenplay. */
function boardShots(board: Storyboard): Shot[] {
  const doc = board.toDocument();
  return doc.shots.length > 0 ? doc.shots : (doc.screenplay?.shots ?? []);
}

const STORAGE_PATH = "/api/storage/";

/**
 * The asset id a stored-file ref names: the file name of an `asset://` ref or
 * of a `/api/storage/` URL, without its extension or thumbnail suffix. Null
 * for a ref that names no stored file (a remote URL, `data:`, `package://`).
 */
function storedFileIdOf(ref: string): string | null {
  let path: string;
  if (ref.startsWith("asset://")) {
    path = ref.slice("asset://".length);
  } else if (ref.includes(STORAGE_PATH)) {
    path = ref.slice(ref.indexOf(STORAGE_PATH) + STORAGE_PATH.length);
  } else {
    return null;
  }
  const file = path.split(/[?#]/)[0].split("/").pop() ?? "";
  return file.replace(/\.[^.]*$/, "").replace(/_(?:thumb|proxy)$/, "");
}

/**
 * Whether a review link may serve `ref`. The owner's bytes are read as the
 * owner, and an owner lookup also resolves a 12-character short id. A board
 * is written by its editors too, and the rule on what an editor may add
 * (`checkAttach`) only sees full ids, so a ref that names a stored file by
 * its short id is not served.
 */
function isServableRef(ref: string): boolean {
  const id = storedFileIdOf(ref);
  return id === null || !isShortResourceId(id);
}

/**
 * The stored ref of a still or clip version, or "" when it names nothing a
 * review link may serve.
 */
function refOf(
  version: { uri?: string | null; asset_id?: string | null } | null | undefined
): string {
  if (!version) return "";
  const ref =
    version.uri || (version.asset_id ? `asset://${version.asset_id}` : "");
  return ref && isServableRef(ref) ? ref : "";
}

/** The clip a shot plays. A motion-graphics shot is shown by its still. */
function clipRef(shot: Shot): string {
  const strategy = resolveEffectiveProductionRequirement(
    undefined,
    shot.production
  )?.media_strategy;
  return strategy === "still_motion_graphics" ? "" : refOf(shot.clip);
}

/**
 * The stored ref a slot of a shot names, or null when the board has no such
 * shot or the shot has no such picture. Only the current still and clip are
 * reachable: earlier takes and every other asset of the owner are not.
 */
export function publicShotMediaRef(
  board: Storyboard,
  shotId: string,
  slot: PublicShotSlot
): string | null {
  const shot = boardShots(board).find((s) => s.id === shotId);
  if (!shot) return null;
  const ref = slot === "clip" ? clipRef(shot) : refOf(shot.keyframe);
  return ref || null;
}

/**
 * What a review link shows: the name, the frame shape and the shots in board
 * order. Scenes are numbered by the index of their first shot, as on the
 * board. Nothing about the owner, the prompts, the models or the asset ids.
 */
export async function getPublicSharedStoryboard(
  token: string
): Promise<PublicSharedStoryboard> {
  const board = await loadPublicShareStoryboard(token);
  const doc = board.toDocument();
  const groups = new Map<string | null, Shot[]>();
  for (const shot of [...boardShots(board)].sort((a, b) => a.index - b.index)) {
    const key = shot.scene_id ?? null;
    const group = groups.get(key);
    if (group) {
      group.push(shot);
    } else {
      groups.set(key, [shot]);
    }
  }
  const shots = [...groups.values()].flatMap((group, sceneIndex) =>
    group.map((shot, shotIndex) => ({
      id: shot.id,
      scene: sceneIndex + 1,
      shot: shotIndex + 1,
      action: shot.action ?? "",
      duration_seconds:
        typeof shot.duration_seconds === "number" &&
        Number.isFinite(shot.duration_seconds)
          ? shot.duration_seconds
          : null,
      has_still: refOf(shot.keyframe) !== "",
      has_clip: clipRef(shot) !== ""
    }))
  );
  return {
    name: board.name || doc.screenplay?.title || "",
    aspect_ratio: doc.aspectRatio || "16:9",
    shots
  };
}
