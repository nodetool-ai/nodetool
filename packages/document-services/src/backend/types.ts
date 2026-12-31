import type {
  DocumentBackend as LiveDocumentBackend,
  DocumentErrorDetails,
  CommitDocumentPatchRequest,
  DocumentConflictCode,
  DocumentDelta,
  DocumentOperation,
  DocumentRevisionDeltaEntry,
  DocumentUndoPayloadFormat,
  LiveDocumentKind,
  NodeTypeContract
} from "@nodetool-ai/document-client";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import type { SaveDocumentRequest, SaveDocumentResult } from "../save.js";

export type {
  ApplyDocumentBatchRequest,
  ApplyDocumentOpRequest,
  CommitDocumentPatchRequest,
  DocumentChangeEvent,
  DocumentCheckpointOutcome,
  DocumentCheckpointRequest,
  DocumentConflictCode,
  DocumentDelta,
  DocumentDeltasSinceResult,
  DocumentFeedCursor,
  DocumentHistorySummary,
  DocumentMutationOutcome,
  DocumentOperation,
  DocumentRevisionDeltaEntry,
  DocumentSnapshotResult,
  DocumentTransitionType,
  DocumentUiHintEvent,
  DocumentUiHintRequest,
  DocumentUndoPayloadFormat,
  DocumentUndoRequest,
  LiveDocumentKind,
  NodeTypeContract
} from "@nodetool-ai/document-client";

/** Full server backends also support legacy saves with persistence hooks and model rows. */
export interface DocumentBackend extends LiveDocumentBackend {
  saveLegacy<K extends RefDocumentKind = RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ): Promise<SaveDocumentResult<K>>;
}

// ── DI contracts for document cores and Stage-A patch reducers ──────────────

export type DocumentCoreTransitionResult =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly nextDocument: unknown;
      readonly nextDocumentJson: string;
      readonly payloadFormat: DocumentUndoPayloadFormat;
      readonly forwardPayload: string;
      readonly inversePayload: string;
      readonly delta?: DocumentDelta;
      readonly idMap?: Readonly<Record<string, string>>;
      readonly fileBytes?: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly errorCode: DocumentConflictCode | "validation";
      readonly message: string;
      readonly failedIndex?: number;
      readonly details?: DocumentErrorDetails;
    };

export type DocumentCoreApplyPayloadResult =
  | {
      readonly ok: true;
      readonly nextDocument: unknown;
      readonly nextDocumentJson: string;
      readonly delta?: DocumentDelta;
      readonly deltaOmitted?: boolean;
      readonly fileBytes?: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly errorCode: DocumentConflictCode | "validation";
      readonly message: string;
      readonly details?: DocumentErrorDetails;
    };

export interface DocumentCoreOpEvalArgs {
  readonly kind: LiveDocumentKind;
  readonly document: unknown;
  readonly op: DocumentOperation;
  readonly idSeed: string;
  readonly batchOpIndex?: number;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly allowIndependent?: boolean;
}

export interface DocumentCoreBatchEvalArgs {
  readonly kind: LiveDocumentKind;
  readonly document: unknown;
  readonly ops: readonly DocumentOperation[];
  readonly idSeed: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
}

export interface DocumentCoreRebaseOpArgs extends DocumentCoreOpEvalArgs {
  readonly baseRevision: number;
  readonly currentRevision: number;
  readonly interveningDeltas: readonly DocumentRevisionDeltaEntry[];
}

export interface DocumentCoreApplyPayloadArgs {
  readonly kind: LiveDocumentKind;
  readonly document: unknown;
  readonly payloadFormat: DocumentUndoPayloadFormat;
  readonly payload: string;
  readonly userId?: string;
  readonly projectId?: string;
}

export interface DocumentCoreComposeForwardArgs {
  readonly kind: LiveDocumentKind;
  readonly payloadFormat: DocumentUndoPayloadFormat;
  readonly earlierForwardPayload: string;
  readonly earlierInversePayload?: string;
  readonly nextForwardPayload: string;
  /** Document state `S1` between the earlier transition (`S0 -> S1`) and the next transition (`S1 -> S2`). */
  readonly intermediateDocument?: unknown;
  readonly nextDocument: unknown;
}

export interface DocumentCoreComposeInverseArgs {
  readonly kind: LiveDocumentKind;
  readonly payloadFormat: DocumentUndoPayloadFormat;
  readonly nextPayloadFormat?: DocumentUndoPayloadFormat;
  readonly earlierInversePayload: string;
  readonly nextInversePayload: string;
  /** Document state `S1` between the earlier transition (`S0 -> S1`) and the next transition (`S1 -> S2`). */
  readonly intermediateDocument?: unknown;
  /** Document state `S2` after the next transition. */
  readonly afterDocument?: unknown;
}

/**
 * Stateless document core evaluator injected into `WorkspaceDocumentBackend`
 * (backed by `@nodetool-ai/document-cores` N-API addon or WASM fallback in full hosts).
 */
export interface DocumentCoreEvaluator {
  supportsKind(kind: LiveDocumentKind): boolean;
  applyOp(args: DocumentCoreOpEvalArgs): Promise<DocumentCoreTransitionResult> | DocumentCoreTransitionResult;
  applyBatch(
    args: DocumentCoreBatchEvalArgs
  ): Promise<DocumentCoreTransitionResult> | DocumentCoreTransitionResult;
  applyUndoPayload(
    args: DocumentCoreApplyPayloadArgs
  ): Promise<DocumentCoreApplyPayloadResult> | DocumentCoreApplyPayloadResult;
  /**
   * Optional disjoint-domain rebase hook for `allowIndependent: true` (e.g.
   * timeline `markers` vs `clips`). Return `null` if the domains overlap.
   */
  tryRebaseIndependentOp?(
    args: DocumentCoreRebaseOpArgs
  ): Promise<DocumentCoreTransitionResult | null> | DocumentCoreTransitionResult | null;
  /**
   * Optional forward-payload composition when coalescing matching `groupId` entries.
   * Return `null` when the transition cannot be reversibly coalesced.
   */
  composeForwardPayload?(args: DocumentCoreComposeForwardArgs): string | null;
  /**
   * Optional inverse-payload composition when coalescing matching `groupId` entries.
   * Return `null` when the transition cannot be reversibly coalesced.
   */
  composeInversePayload?(args: DocumentCoreComposeInverseArgs): string | null;
}

/**
 * Per-kind TypeScript reducer registered via DI in `@nodetool-ai/websocket`
 * or `cli-*` for Stage-A Phase 5 kinds (`sketch`, `application`, `jsscript`,
 * `game`, `model3d`, `text-document`), keeping `document-services` lean.
 */
export interface DocumentPatchReducer {
  readonly kind: LiveDocumentKind;
  applyOp?(
    args: Omit<DocumentCoreOpEvalArgs, "kind">
  ): Promise<DocumentCoreTransitionResult> | DocumentCoreTransitionResult;
  applyBatch?(
    args: Omit<DocumentCoreBatchEvalArgs, "kind">
  ): Promise<DocumentCoreTransitionResult> | DocumentCoreTransitionResult;
  applyPayload?(
    args: Omit<DocumentCoreApplyPayloadArgs, "kind">
  ): Promise<DocumentCoreApplyPayloadResult> | DocumentCoreApplyPayloadResult;
  validatePatch?(args: {
    readonly document: unknown;
    readonly request: CommitDocumentPatchRequest;
    readonly userId?: string;
    readonly projectId?: string;
  }):
    | Promise<
        | {
            readonly ok: true;
            readonly nextDocument: unknown;
            readonly nextDocumentJson: string;
            readonly forwardPayload?: string;
            readonly inversePayload?: string;
          }
        | { readonly ok: false; readonly message: string }
      >
    | {
        readonly ok: true;
        readonly nextDocument: unknown;
        readonly nextDocumentJson: string;
        readonly forwardPayload?: string;
        readonly inversePayload?: string;
      }
    | { readonly ok: false; readonly message: string };
}

export interface DocumentPatchReducerRegistry {
  register(reducer: DocumentPatchReducer): void;
  unregister(kind: LiveDocumentKind): boolean;
  get(kind: LiveDocumentKind): DocumentPatchReducer | undefined;
  has(kind: LiveDocumentKind): boolean;
  listKinds(): readonly LiveDocumentKind[];
}

/** Default in-memory DI registry for Stage-A patch reducers. */
export class InMemoryDocumentPatchReducerRegistry
  implements DocumentPatchReducerRegistry
{
  private readonly reducers = new Map<LiveDocumentKind, DocumentPatchReducer>();

  constructor(initial: readonly DocumentPatchReducer[] = []) {
    for (const reducer of initial) {
      this.reducers.set(reducer.kind, reducer);
    }
  }

  register(reducer: DocumentPatchReducer): void {
    this.reducers.set(reducer.kind, reducer);
  }

  unregister(kind: LiveDocumentKind): boolean {
    return this.reducers.delete(kind);
  }

  get(kind: LiveDocumentKind): DocumentPatchReducer | undefined {
    return this.reducers.get(kind);
  }

  has(kind: LiveDocumentKind): boolean {
    return this.reducers.has(kind);
  }

  listKinds(): readonly LiveDocumentKind[] {
    return [...this.reducers.keys()];
  }
}
