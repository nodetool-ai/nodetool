/** Storyboard reads shared by the tRPC router and the read guest. */

import { Storyboard, answeredProjectId } from "@nodetool-ai/models/reads";
import {
  storyboardResponse,
  type StoryboardListItem
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { StoryboardRecastFilter } from "@nodetool-ai/protocol/api-schemas/host.js";
import { hasDocumentRole, loadSharedDocument } from "../access.js";
import { inIdOrder, underPersonal } from "./scope.js";

type StoryboardResponse = ReturnType<typeof storyboardResponse.parse>;

/** A storyboard the caller may view: the owner's, or one shared with them. */
export async function getStoryboard(
  userId: string,
  id: string
): Promise<StoryboardResponse | null> {
  const board = await loadSharedDocument("storyboard", id, userId);
  if (!board || !(await hasDocumentRole("storyboard", board, userId, "viewer"))) {
    return null;
  }
  return storyboardResponse.parse(underPersonal(board).toResponse());
}

/** The storyboards with these full ids that the caller may view. */
export async function getStoryboards(
  userId: string,
  ids: readonly string[]
): Promise<StoryboardResponse[]> {
  const out: StoryboardResponse[] = [];
  for (const board of inIdOrder(ids, await Storyboard.getMany<Storyboard>(ids))) {
    if (await hasDocumentRole("storyboard", board, userId, "viewer")) {
      out.push(storyboardResponse.parse(underPersonal(board).toResponse()));
    }
  }
  return out;
}

/**
 * The caller's storyboards as list items, of one project or all. `recastOf`
 * answers the newest recast of a template for one key, or nothing. The shot
 * count comes from the database, so a listing reads no whole document.
 */
export async function listStoryboards(
  userId: string,
  input: { projectId?: string; recastOf?: StoryboardRecastFilter }
): Promise<StoryboardListItem[]> {
  if (input.recastOf) {
    const found = await Storyboard.findRecast({
      userId,
      projectId: input.projectId,
      templateId: input.recastOf.templateId,
      recastKey: input.recastOf.recastKey
    });
    if (!found) return [];
    const board = underPersonal(found);
    return [
      {
        id: board.id,
        projectId: board.project_id,
        name: board.name,
        shotCount: board.toDocument().shots.length,
        updatedAt: board.updated_at
      }
    ];
  }
  const summaries = input.projectId
    ? await Storyboard.listSummaries({ userId, projectId: input.projectId })
    : await Storyboard.listSummaries({ userId });
  return summaries.map((summary) => ({
    ...summary,
    projectId: answeredProjectId(userId, summary.projectId)
  }));
}
