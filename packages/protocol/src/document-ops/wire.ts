/**
 * Wire and TypeScript request/response/event schemas for `documents.live.v1`
 * and `DocumentBackend` (D2 §1, D2 §3, D2 §4).
 */
import { z } from "zod";
import {
  documentDeltaSchema,
  documentOperationSchema,
  nodeTypeContractSchema,
  type DocumentDelta,
  type DocumentOperation,
  type NodeTypeContract
} from "./contracts.js";
import {
  DOCUMENT_MAX_BATCH_OPS,
  liveDocumentKindSchema,
  type LiveDocumentKind
} from "./kinds.js";

export const liveMutationIdSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, "A mutation id is 32 lowercase hex characters");

export const documentIdSeedSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, "An idSeed is 32 lowercase hex characters");

export const documentProjectScopeSchema = z.object({
  projects: z.union([z.literal("*"), z.array(z.string())])
});
export interface DocumentProjectScope {
  readonly projects: "*" | readonly string[];
}

export const documentFeedCursorSchema = z.object({
  epoch: z.string(),
  seq: z.number().int().nonnegative()
});
export interface DocumentFeedCursor {
  readonly epoch: string;
  readonly seq: number;
}

export const documentHistorySummarySchema = z.object({
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  undoLabel: z.string(),
  redoLabel: z.string(),
  undoDepth: z.number().int().nonnegative(),
  redoDepth: z.number().int().nonnegative(),
  topUndoSeq: z.number().int().positive().optional(),
  topRedoSeq: z.number().int().positive().optional(),
  topUndoMutationId: z.string().optional(),
  topRedoMutationId: z.string().optional()
});
export interface DocumentHistorySummary {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string;
  readonly redoLabel: string;
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly topUndoSeq?: number;
  readonly topRedoSeq?: number;
  readonly topUndoMutationId?: string;
  readonly topRedoMutationId?: string;
}

export const EMPTY_DOCUMENT_HISTORY_SUMMARY: DocumentHistorySummary = {
  canUndo: false,
  canRedo: false,
  undoLabel: "",
  redoLabel: "",
  undoDepth: 0,
  redoDepth: 0
};

export const documentSnapshotResultSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  projectId: z.string(),
  document: z.unknown(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.string(),
  schemaVersion: z.number().int().nonnegative(),
  history: documentHistorySummarySchema,
  cursor: documentFeedCursorSchema.optional()
});
export interface DocumentSnapshotResult<TDoc = unknown> {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly projectId: string;
  readonly document: TDoc;
  readonly revision: number;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly history: DocumentHistorySummary;
  readonly cursor?: DocumentFeedCursor;
}

export const documentTransitionTypeSchema = z.enum([
  "apply",
  "undo",
  "redo",
  "legacy_save"
]);
export type DocumentTransitionType = z.infer<typeof documentTransitionTypeSchema>;

export const documentRevisionDeltaEntrySchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  revision: z.number().int().positive(),
  transitionType: documentTransitionTypeSchema,
  mutationId: z.string().optional(),
  actorInstance: z.string(),
  delta: documentDeltaSchema.optional(),
  deltaOmitted: z.boolean().optional()
});
export interface DocumentRevisionDeltaEntry {
  readonly baseRevision: number;
  readonly revision: number;
  readonly transitionType: DocumentTransitionType;
  readonly mutationId?: string;
  readonly actorInstance: string;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted?: boolean;
}

export const documentDeltasSinceResultSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  currentRevision: z.number().int().nonnegative(),
  updatedAt: z.string(),
  fullReloadRequired: z.boolean(),
  deltas: z.array(documentRevisionDeltaEntrySchema),
  history: documentHistorySummarySchema
});
export interface DocumentDeltasSinceResult {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly currentRevision: number;
  readonly updatedAt: string;
  readonly fullReloadRequired: boolean;
  readonly deltas: readonly DocumentRevisionDeltaEntry[];
  readonly history: DocumentHistorySummary;
}

export const applyDocumentOpRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  op: documentOperationSchema,
  expectedRevision: z.number().int().nonnegative(),
  mutationId: liveMutationIdSchema,
  idSeed: documentIdSeedSchema.optional(),
  label: z.string().max(128).optional(),
  groupId: z.string().max(256).optional(),
  allowIndependent: z.boolean().optional(),
  requiresMutationId: liveMutationIdSchema.optional(),
  editingInstance: z.string().optional(),
  nodeTypeContracts: z.record(z.string(), nodeTypeContractSchema).optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface ApplyDocumentOpRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly op: DocumentOperation;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly scope?: DocumentProjectScope;
}

export const applyDocumentBatchRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  ops: z.array(documentOperationSchema).min(1).max(DOCUMENT_MAX_BATCH_OPS),
  expectedRevision: z.number().int().nonnegative(),
  mutationId: liveMutationIdSchema,
  idSeed: documentIdSeedSchema.optional(),
  label: z.string().max(128).optional(),
  groupId: z.string().max(256).optional(),
  editingInstance: z.string().optional(),
  nodeTypeContracts: z.record(z.string(), nodeTypeContractSchema).optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface ApplyDocumentBatchRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly ops: readonly DocumentOperation[];
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, NodeTypeContract>>;
  readonly scope?: DocumentProjectScope;
}

export const documentUndoPayloadFormatSchema = z.enum([
  "delta",
  "patch",
  "snapshot_ref"
]);
export type DocumentUndoPayloadFormat = z.infer<
  typeof documentUndoPayloadFormatSchema
>;

export const commitDocumentPatchFormatSchema = z.enum(["patch", "snapshot_ref"]);
export type CommitDocumentPatchFormat = z.infer<
  typeof commitDocumentPatchFormatSchema
>;

const uint8ArraySchema = z.custom<Uint8Array>(
  (value): value is Uint8Array => value instanceof Uint8Array,
  "Expected Uint8Array"
);

export const commitDocumentPatchRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
  mutationId: liveMutationIdSchema,
  payloadFormat: commitDocumentPatchFormatSchema,
  nextDocumentJson: z.string().optional(),
  fileBytes: uint8ArraySchema.optional(),
  forwardPayload: z.string(),
  inversePayload: z.string(),
  delta: documentDeltaSchema.optional(),
  label: z.string().max(128).optional(),
  groupId: z.string().max(256).optional(),
  editingInstance: z.string().optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface CommitDocumentPatchRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly payloadFormat: CommitDocumentPatchFormat;
  readonly nextDocumentJson?: string;
  readonly fileBytes?: Uint8Array;
  readonly forwardPayload: string;
  readonly inversePayload: string;
  readonly delta?: DocumentDelta;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly scope?: DocumentProjectScope;
}

export const documentUndoRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
  mutationId: liveMutationIdSchema,
  targetSeq: z.number().int().positive().optional(),
  targetMutationId: liveMutationIdSchema.optional(),
  allowCrossUserUndo: z.boolean().optional(),
  editingInstance: z.string().optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface DocumentUndoRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly targetSeq?: number;
  readonly targetMutationId?: string;
  readonly allowCrossUserUndo?: boolean;
  readonly editingInstance?: string;
  readonly scope?: DocumentProjectScope;
}

export const documentCheckpointSaveTypeSchema = z.enum([
  "autosave",
  "manual",
  "checkpoint"
]);
export type DocumentCheckpointSaveType = z.infer<
  typeof documentCheckpointSaveTypeSchema
>;

export const documentCheckpointRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  expectedRevision: z.number().int().nonnegative().optional(),
  name: z.string().optional(),
  saveType: documentCheckpointSaveTypeSchema.optional(),
  materializedFileBytes: uint8ArraySchema.optional(),
  materializedFileHash: z.string().optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface DocumentCheckpointRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly expectedRevision?: number;
  readonly name?: string;
  readonly saveType?: DocumentCheckpointSaveType;
  readonly materializedFileBytes?: Uint8Array;
  readonly materializedFileHash?: string;
  readonly scope?: DocumentProjectScope;
}

export const documentCheckpointOutcomeSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  revision: z.number().int().nonnegative(),
  updatedAt: z.string(),
  fileHash: z.string().optional(),
  versionId: z.string().optional()
});
export interface DocumentCheckpointOutcome {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly fileHash?: string;
  readonly versionId?: string;
}

export const documentUiHintTypeSchema = z.enum([
  "focus_nodes",
  "timeline_seek",
  "switch_tab"
]);
export type DocumentUiHintType = z.infer<typeof documentUiHintTypeSchema>;

export const documentUiHintRequestSchema = z.object({
  userId: z.string().min(1),
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  hintType: documentUiHintTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  editingInstance: z.string().optional(),
  scope: documentProjectScopeSchema.optional()
});
export interface DocumentUiHintRequest {
  readonly userId: string;
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly hintType: DocumentUiHintType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly editingInstance?: string;
  readonly scope?: DocumentProjectScope;
}

export const documentMutationOutcomeSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  baseRevision: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  rebasedFrom: z.number().int().nonnegative().optional(),
  updatedAt: z.string(),
  delta: documentDeltaSchema.optional(),
  deltaOmitted: z.boolean().optional(),
  history: documentHistorySummarySchema,
  idMap: z.record(z.string(), z.string()).optional(),
  replayed: z.boolean()
});
export interface DocumentMutationOutcome {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly rebasedFrom?: number;
  readonly updatedAt: string;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted?: boolean;
  readonly history: DocumentHistorySummary;
  readonly idMap?: Readonly<Record<string, string>>;
  readonly replayed: boolean;
}

export const documentUiHintEventSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  hintType: documentUiHintTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  writerInstance: z.string().optional()
});
export interface DocumentUiHintEvent {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly hintType: DocumentUiHintType;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly writerInstance?: string;
}

/**
 * Live change-feed event broadcast on `changes.subscribe` / `ResourceChangeBus`
 * and consumed by `OptimisticDocumentSession` (D2 §3, D2 §5).
 */
export const documentChangeEventSchema = z.object({
  kind: liveDocumentKindSchema,
  id: z.string().min(1),
  baseRevision: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  transitionType: documentTransitionTypeSchema.optional(),
  mutationId: z.string().optional(),
  writerInstance: z.string().optional(),
  delta: documentDeltaSchema.optional(),
  deltaOmitted: z.boolean().optional(),
  history: documentHistorySummarySchema.optional(),
  uiHint: z
    .object({
      hintType: documentUiHintTypeSchema,
      payload: z.record(z.string(), z.unknown())
    })
    .optional()
});
export interface DocumentChangeEvent {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly transitionType?: DocumentTransitionType;
  readonly mutationId?: string;
  readonly writerInstance?: string;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted?: boolean;
  readonly history?: DocumentHistorySummary;
  readonly uiHint?: {
    readonly hintType: DocumentUiHintType;
    readonly payload: Readonly<Record<string, unknown>>;
  };
}
