import type { DocumentBackend } from "@nodetool-ai/document-client";
import type { DocumentsPort } from "@nodetool-ai/editor-kit/ports";
import {
  createTrpcDocumentBackend as adaptClient,
  type DocumentsLiveTrpcClient,
  type TrpcErrorMapper
} from "@nodetool-ai/editor-host-server";
import { trpcClient } from "../trpc/client";
import { subscribeToWebDocument, webDocumentFeed } from "./documentFeed";

export function createTrpcDocumentBackend(
  client?: DocumentsLiveTrpcClient,
  mapError?: TrpcErrorMapper
): DocumentBackend {
  return adaptClient(client ?? trpcClient.documents.live, mapError);
}

export interface WebSessionOptions {
  readonly documents?: DocumentsPort;
  readonly backend?: DocumentBackend;
  readonly trpcLiveClient?: DocumentsLiveTrpcClient;
  readonly mapTrpcError?: TrpcErrorMapper;
}

/** Tests and offline stores may provide a backend with prototype methods. */
export function webDocuments(options: WebSessionOptions = {}): DocumentsPort {
  if (options.documents) {
    return options.documents;
  }
  const backend = options.backend ?? createTrpcDocumentBackend(options.trpcLiveClient, options.mapTrpcError);
  return {
    backendKind: backend.backendKind,
    subscribe: options.backend ? webDocumentFeed.subscribe : subscribeToWebDocument,
    getSnapshot: (req) => backend.getSnapshot(req),
    getDeltasSince: (req) => backend.getDeltasSince(req),
    applyOp: (req) => backend.applyOp(req),
    applyBatch: (req) => backend.applyBatch(req),
    commitPatch: (req) => backend.commitPatch(req),
    undo: (req) => backend.undo(req),
    redo: (req) => backend.redo(req),
    checkpoint: (req) => backend.checkpoint(req),
    emitUiHint: (req) => backend.emitUiHint(req)
  };
}
