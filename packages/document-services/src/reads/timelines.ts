/** Timeline reads shared by the tRPC router and the read guest. */

import { TimelineSequence } from "@nodetool-ai/models/reads";
import type { TimelineSequenceListItem } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { hasDocumentRole, loadSharedDocument } from "../access.js";
import { inIdOrder, underPersonal } from "./scope.js";

type TimelineResponse = ReturnType<TimelineSequence["toTimelineSequence"]>;

export function toTimelineListItem(
  seq: Pick<TimelineSequence, "id" | "project_id" | "name" | "updated_at">
): TimelineSequenceListItem {
  return {
    id: seq.id,
    projectId: seq.project_id,
    name: seq.name,
    updatedAt: seq.updated_at
  };
}

/** A timeline the caller may view: the owner's, or one shared with them. */
export async function getTimeline(
  userId: string,
  id: string
): Promise<TimelineResponse | null> {
  const seq = await loadSharedDocument("timeline", id, userId);
  if (!seq || !(await hasDocumentRole("timeline", seq, userId, "viewer"))) return null;
  return underPersonal(seq).toTimelineSequence();
}

/** The timelines with these full ids that the caller may view. */
export async function getTimelines(
  userId: string,
  ids: readonly string[]
): Promise<TimelineResponse[]> {
  const out: TimelineResponse[] = [];
  for (const seq of inIdOrder(ids, await TimelineSequence.getMany<TimelineSequence>(ids))) {
    if (await hasDocumentRole("timeline", seq, userId, "viewer")) {
      out.push(underPersonal(seq).toTimelineSequence());
    }
  }
  return out;
}

/** The caller's timelines as list items, of one project or all. */
export async function listTimelines(
  userId: string,
  input: { projectId?: string }
): Promise<TimelineSequenceListItem[]> {
  // Names and dates only: the list never shows the document.
  const seqs = await TimelineSequence.listSummaries(userId, input.projectId || undefined);
  return seqs.map((seq) => toTimelineListItem(underPersonal(seq)));
}
