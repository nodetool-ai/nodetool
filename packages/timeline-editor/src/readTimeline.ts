import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import type { TimelineLiveDocument } from "./stores/timelineDocument.js";

/** A live document carries the timeline data. Its envelope supplies identity and revision. */
export async function readTimeline(host: CoreHost, id: string): Promise<TimelineSequence> {
  const snapshot = await host.documents.getSnapshot<TimelineLiveDocument>({
    kind: "timeline", id, userId: host.userId ?? "current"
  });
  const doc = snapshot.document;
  return {
    ...doc,
    setup: doc.setup ?? undefined,
    id: snapshot.id,
    projectId: snapshot.projectId,
    name: doc.name ?? snapshot.id,
    createdAt: snapshot.updatedAt,
    updatedAt: snapshot.updatedAt,
    schemaVersion: snapshot.schemaVersion,
    fps: doc.fps ?? 30,
    width: doc.width ?? 1920,
    height: doc.height ?? 1080,
    durationMs: doc.durationMs ?? 0,
    clips: doc.clips ?? [],
    tracks: doc.tracks ?? [],
    markers: doc.markers ?? []
  };
}
