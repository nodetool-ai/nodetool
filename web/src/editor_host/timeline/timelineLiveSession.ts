import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import {
  TimelineLiveSession as PortableTimelineSession,
  type TimelineLiveSessionOptions as PortableOptions
} from "@nodetool-ai/timeline-editor/live";
import type { ResourceChangeUpdate } from "../../stores/ApiTypes";
import { toDocumentChange } from "../documentFeed";
import { webDocuments, type WebSessionOptions } from "../liveDocuments";

export * from "@nodetool-ai/timeline-editor/live";

export function resourceChangeToTimelineChangeEvent(update: ResourceChangeUpdate): DocumentChangeEvent | null {
  return toDocumentChange("timeline", update);
}

export interface TimelineLiveSessionOptions extends Omit<PortableOptions, "documents">, WebSessionOptions {}

export class TimelineLiveSession extends PortableTimelineSession {
  constructor(options: TimelineLiveSessionOptions) {
    super({ ...options, documents: webDocuments(options) });
  }
}

export function createTimelineLiveSession(options: TimelineLiveSessionOptions): TimelineLiveSession {
  return new TimelineLiveSession(options);
}
