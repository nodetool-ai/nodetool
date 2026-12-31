import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import {
  createExtraDocumentLiveSession as attach,
  type ExtraDocumentLiveSessionOptions as PortableOptions,
  type ExtraDocumentLiveSession,
  type ExtraLiveDocumentKind
} from "@nodetool-ai/editor-kit/extras";
import type { ResourceChangeUpdate } from "./ApiTypes";
import { toDocumentChange } from "../editor_host/documentFeed";
import { webDocuments, type WebSessionOptions } from "../editor_host/liveDocuments";

export * from "@nodetool-ai/editor-kit/extras";

export type ExtraDocumentLiveSessionOptions<TDoc = Record<string, unknown>> =
  Omit<PortableOptions<TDoc>, "documents"> & WebSessionOptions;

export function resourceChangeToExtraChangeEvent(kind: ExtraLiveDocumentKind, update: ResourceChangeUpdate): DocumentChangeEvent | null {
  return toDocumentChange(kind, update);
}

export function createExtraDocumentLiveSession<TDoc = Record<string, unknown>>(
  options: ExtraDocumentLiveSessionOptions<TDoc>
): ExtraDocumentLiveSession<TDoc> {
  return attach({ ...options, documents: webDocuments(options) });
}
