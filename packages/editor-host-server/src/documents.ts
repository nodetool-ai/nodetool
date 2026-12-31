import { z } from "zod";
import {
  documentCheckpointOutcomeSchema,
  documentDeltasSinceResultSchema,
  documentMutationOutcomeSchema,
  documentSnapshotResultSchema
} from "@nodetool-ai/protocol";
import type {
  ApplyDocumentBatchRequest,
  ApplyDocumentOpRequest,
  CommitDocumentPatchRequest,
  DocumentBackend,
  DocumentCheckpointOutcome,
  DocumentCheckpointRequest,
  DocumentDeltasSinceResult,
  DocumentMutationOutcome,
  DocumentSnapshotResult,
  DocumentUiHintRequest,
  DocumentUndoRequest,
  ProjectScope
} from "@nodetool-ai/document-client";
import { mapTrpcLiveError, type TrpcErrorMapper } from "./errors.js";
import type { Transport } from "./transport.js";

type SnapshotRequest = Parameters<DocumentBackend["getSnapshot"]>[0];
// tRPC marks unknown JSON fields optional when serializing router outputs.
type SnapshotResponse = Omit<DocumentSnapshotResult, "document"> & {
  document?: unknown;
};
type DeltasRequest = Parameters<DocumentBackend["getDeltasSince"]>[0];
type Authenticated<T> = Omit<T, "userId" | "scope"> & {
  scope?: { projects: "*" | string[] };
};
type BatchInput = Omit<ApplyDocumentBatchRequest, "ops"> & {
  ops: ApplyDocumentBatchRequest["ops"][number][];
};
type PatchInput = Omit<CommitDocumentPatchRequest, "fileBytes"> & {
  fileBytesBase64?: string;
};
type CheckpointInput = Omit<
  DocumentCheckpointRequest,
  "materializedFileBytes"
> & {
  materializedFileBytesBase64?: string;
};

interface Query<I, O> {
  query(input: Authenticated<I>): Promise<O>;
}

interface Mutation<I, O = DocumentMutationOutcome> {
  mutate(input: Authenticated<I>): Promise<O>;
}

/** Structural subset of both the SDK and web clients' documents.live router. */
export interface DocumentsLiveTrpcClient {
  readonly getSnapshot: Query<SnapshotRequest, SnapshotResponse>;
  readonly getDeltasSince: Query<DeltasRequest, DocumentDeltasSinceResult>;
  readonly applyOp: Mutation<ApplyDocumentOpRequest>;
  readonly applyBatch: Mutation<BatchInput>;
  readonly commitPatch: Mutation<PatchInput>;
  readonly undo: Mutation<DocumentUndoRequest>;
  readonly redo: Mutation<DocumentUndoRequest>;
  readonly checkpoint: Mutation<CheckpointInput, DocumentCheckpointOutcome>;
  readonly uiHint: Mutation<DocumentUiHintRequest, { ok: true }>;
}

export function createLiveClient(
  transport: Transport
): DocumentsLiveTrpcClient {
  type Command = "applyOp" | "applyBatch" | "commitPatch" | "undo" | "redo";
  const command = <K extends Command>(name: K) => ({
    mutate: (input: Parameters<DocumentsLiveTrpcClient[K]["mutate"]>[0]) =>
      transport.mutate(
        `documents.live.${name}`,
        input,
        documentMutationOutcomeSchema
      )
  });
  return {
    getSnapshot: {
      query: (input) =>
        transport.query(
          "documents.live.getSnapshot",
          input,
          documentSnapshotResultSchema
        )
    },
    getDeltasSince: {
      query: (input) =>
        transport.query(
          "documents.live.getDeltasSince",
          input,
          documentDeltasSinceResultSchema
        )
    },
    applyOp: command("applyOp"),
    applyBatch: command("applyBatch"),
    commitPatch: command("commitPatch"),
    undo: command("undo"),
    redo: command("redo"),
    checkpoint: {
      mutate: (input) =>
        transport.mutate(
          "documents.live.checkpoint",
          input,
          documentCheckpointOutcomeSchema
        )
    },
    uiHint: {
      mutate: (input) =>
        transport.mutate(
          "documents.live.uiHint",
          input,
          z.object({ ok: z.literal(true) })
        )
    }
  };
}

function authenticated<T extends { userId: string; scope?: ProjectScope }>(
  request: T
): Authenticated<T> {
  const { userId: _userId, scope, ...body } = request;
  return {
    ...body,
    scope: scope && {
      projects: scope.projects === "*" ? "*" : [...scope.projects]
    }
  };
}

function base64(bytes: Uint8Array): string {
  // Avoid spreading a large binary document into a single JS argument list.
  const chunkSize = 3 * 8192;
  let encoded = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return encoded;
}

export function createTrpcDocumentBackend(
  liveClient: DocumentsLiveTrpcClient,
  mapError: TrpcErrorMapper = mapTrpcLiveError
): DocumentBackend {
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw mapError(error);
    }
  };
  return {
    async getSnapshot<TDoc>(
      req: SnapshotRequest
    ): Promise<DocumentSnapshotResult<TDoc>> {
      const result = await wrap(() =>
        liveClient.getSnapshot.query(authenticated(req))
      );
      // The protocol checks the envelope. Each document core owns its payload schema.
      return documentSnapshotResultSchema.parse(
        result
      ) as DocumentSnapshotResult<TDoc>;
    },
    getDeltasSince: (req) =>
      wrap(() => liveClient.getDeltasSince.query(authenticated(req))),
    applyOp: (req) => wrap(() => liveClient.applyOp.mutate(authenticated(req))),
    applyBatch: (req) =>
      wrap(() =>
        liveClient.applyBatch.mutate({
          ...authenticated(req),
          ops: [...req.ops]
        })
      ),
    commitPatch(req) {
      const { fileBytes, ...body } = authenticated(req);
      return wrap(() =>
        liveClient.commitPatch.mutate({
          ...body,
          ...(fileBytes && { fileBytesBase64: base64(fileBytes) })
        })
      );
    },
    undo: (req) => wrap(() => liveClient.undo.mutate(authenticated(req))),
    redo: (req) => wrap(() => liveClient.redo.mutate(authenticated(req))),
    checkpoint(req) {
      const { materializedFileBytes, ...body } = authenticated(req);
      return wrap(() =>
        liveClient.checkpoint.mutate({
          ...body,
          ...(materializedFileBytes && {
            materializedFileBytesBase64: base64(materializedFileBytes)
          })
        })
      );
    },
    async emitUiHint(req) {
      await wrap(() => liveClient.uiHint.mutate(authenticated(req)));
    }
  };
}
