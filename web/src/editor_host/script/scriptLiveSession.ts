import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import {
  ScriptLiveSession as PortableSession,
  type ScriptLiveSessionOptions as PortableOptions
} from "@nodetool-ai/script-editor/live";
import type { ResourceChangeUpdate } from "../../stores/ApiTypes";
import { toDocumentChange } from "../documentFeed";
import { webDocuments, type WebSessionOptions } from "../liveDocuments";

export * from "@nodetool-ai/script-editor/live";

export function resourceChangeToScriptChangeEvent(update: ResourceChangeUpdate): DocumentChangeEvent | null {
  return toDocumentChange("script", update);
}

export interface ScriptLiveSessionOptions extends Omit<PortableOptions, "documents">, WebSessionOptions {}

export class ScriptLiveSession extends PortableSession {
  constructor(options: ScriptLiveSessionOptions) {
    super({ ...options, documents: webDocuments(options) });
  }
}

export function createScriptLiveSession(options: ScriptLiveSessionOptions): ScriptLiveSession {
  return new ScriptLiveSession(options);
}
