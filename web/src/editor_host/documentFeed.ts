import { createDocumentFeed } from "@nodetool-ai/editor-kit/feed";
import {
  documentTransitionTypeSchema,
  liveDocumentKindSchema,
  type DocumentChangeEvent,
  type DocumentDelta,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import type { ResourceChangeUpdate } from "../stores/ApiTypes";
import { ensureLiveWebSocketConnection } from "../stores/liveWebSocketConnection";

export const webDocumentFeed = createDocumentFeed();

export const subscribeToWebDocument: typeof webDocumentFeed.subscribe = (...args) => {
  const close = webDocumentFeed.subscribe(...args);
  ensureLiveWebSocketConnection();
  return close;
};

function normalizeKind(value: unknown): LiveDocumentKind | undefined {
  switch (value) {
    case "timelinesequence":
      return "timeline";
    case "imagedocument":
    case "sketch":
      return "image_document";
    default:
      return liveDocumentKindSchema.safeParse(value).data;
  }
}

function resourceKinds(update: ResourceChangeUpdate): readonly LiveDocumentKind[] {
  if (update.resource_type === "asset") {
    const kind = normalizeKind(update.delta?.kind);
    if (kind) {
      return kind === "model3d" || kind === "text-document" ? [kind] : [];
    }
    return ["model3d", "text-document"];
  }
  const kind = normalizeKind(update.resource_type);
  return kind ? [kind] : [];
}

export function toDocumentChange(
  kind: LiveDocumentKind,
  update: ResourceChangeUpdate
): DocumentChangeEvent | null {
  if (
    typeof update.resource?.id !== "string" ||
    (update.event !== "updated" && update.event !== "ui_hint") ||
    !resourceKinds(update).includes(kind) ||
    (update.delta?.kind !== undefined && normalizeKind(update.delta.kind) !== kind) ||
    (typeof update.revision !== "number" && !update.ui_hint)
  ) {
    return null;
  }
  const revision = update.revision ?? 0;
  const transition = documentTransitionTypeSchema.safeParse(update.transition_type);
  return {
    kind,
    id: update.resource.id,
    revision,
    baseRevision: update.base_revision ?? Math.max(0, revision - 1),
    ...(transition.success && { transitionType: transition.data }),
    ...(update.mutation_id !== undefined && { mutationId: update.mutation_id }),
    ...(update.writer_instance !== undefined && { writerInstance: update.writer_instance }),
    ...(update.delta && { delta: { ...update.delta, kind } as DocumentDelta }),
    ...(update.delta_omitted && { deltaOmitted: true }),
    ...(update.history && { history: update.history }),
    ...(update.ui_hint && { uiHint: update.ui_hint })
  };
}

/** A missing revision asks the live session to catch up from its own cursor. */
export function publishResourceChange(update: ResourceChangeUpdate): boolean {
  if ((update.event !== "updated" && update.event !== "ui_hint") || !update.resource?.id) {
    return false;
  }
  let handled = false;
  for (const kind of resourceKinds(update)) {
    const event = toDocumentChange(kind, update);
    if (event || update.event === "updated") {
      handled = webDocumentFeed.publish(kind, update.resource.id, event) || handled;
    }
  }
  return handled;
}
