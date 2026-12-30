import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import {
  StoryboardLiveSession as PortableSession,
  type StoryboardLiveSessionOptions as PortableOptions
} from "@nodetool-ai/storyboard-editor/live";
import type { ResourceChangeUpdate } from "../../stores/ApiTypes";
import { toDocumentChange } from "../documentFeed";
import { webDocuments, type WebSessionOptions } from "../liveDocuments";

export * from "@nodetool-ai/storyboard-editor/live";

export function resourceChangeToStoryboardChangeEvent(update: ResourceChangeUpdate): DocumentChangeEvent | null {
  return toDocumentChange("storyboard", update);
}

export interface StoryboardLiveSessionOptions extends Omit<PortableOptions, "documents">, WebSessionOptions {}

export class StoryboardLiveSession extends PortableSession {
  constructor(options: StoryboardLiveSessionOptions) {
    super({ ...options, documents: webDocuments(options) });
  }
}

export function createStoryboardLiveSession(options: StoryboardLiveSessionOptions): StoryboardLiveSession {
  return new StoryboardLiveSession(options);
}
