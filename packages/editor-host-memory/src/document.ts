import {
  DocumentConflictError,
  DocumentValidationError,
  type DocumentCheckpointOutcome,
  type DocumentCheckpointRequest,
  type DocumentDeltasSinceResult,
  type DocumentMutationOutcome,
  type DocumentSnapshotResult,
  type DocumentTransitionType,
  type DocumentUiHintRequest,
  type DocumentUndoRequest,
  type LiveDocumentKind
} from "@nodetool-ai/document-client";
import type { DocumentFeed } from "@nodetool-ai/document-client/feed";
import {
  DOCUMENT_MUTATION_ID_REPLAY_DELTA_CAP_BYTES,
  isDraftVersionedKind,
  isRecord,
  liveMarkdownMetadata,
  sha256Hex
} from "@nodetool-ai/protocol";
import { jsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { History, inlineDelta, RevisionLog } from "./history.js";
import { fingerprint, hashBytes, newId, updatedAt, type HostContext } from "./resources.js";
import type { DocumentVersion, EditRequest, Transition } from "./wasm.js";

export interface MemoryDocumentSeed {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly document: unknown;
  readonly name?: string;
  readonly projectId?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly schemaVersion?: number;
  readonly revision?: number;
  readonly collaboratorUserIds?: readonly string[];
  readonly fileBytes?: Uint8Array;
}

export interface MemoryDraftInput {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly name?: string;
  readonly document?: unknown;
  readonly baseUpdatedAt?: string;
  readonly mutationId?: string;
  readonly editingInstance?: string;
  readonly timelineId?: string | null;
  readonly storyboardId?: string | null;
}

export interface MemoryDraftResult {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly document: unknown;
  readonly replayed?: true;
  readonly timelineId?: string;
  readonly storyboardId?: string;
}

type Mutation =
  | { readonly action: "apply"; readonly request: EditRequest }
  | { readonly action: "undo" | "redo"; readonly request: DocumentUndoRequest };

async function requestKey({ action, request }: Mutation): Promise<string> {
  // The replay table belongs to one canonical document. An alias addresses the same row.
  const { id: _id, expectedRevision: _revision, editingInstance: _instance, scope: _scope, ...body } = request;
  if ("fileBytes" in body && body.fileBytes) {
    return fingerprint({ action, ...body, fileBytes: await hashBytes(body.fileBytes) });
  }
  return fingerprint({ action, ...body });
}

function documentJson(input: Pick<MemoryDocumentSeed, "kind" | "document" | "name">): string {
  const value = input.document;
  if (!isRecord(value)) {
    throw new DocumentValidationError("A document must be a JSON object");
  }
  // Live JS operations address the row name alongside the parsed document.
  if (input.kind === "jsscript") {
    return JSON.stringify({
      ...jsScriptDocument.parse(value),
      name: input.name ?? (typeof value.name === "string" ? value.name : "Untitled")
    });
  }
  return JSON.stringify(value);
}

export class MemoryDocument {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly projectId: string;
  readonly collaborators: ReadonlySet<string>;
  private readonly createdAt: string;
  private readonly schemaVersion: number;
  private name: string;
  private version: DocumentVersion;
  private revision: number;
  private updatedAt: string;
  private readonly history = new History();
  private readonly log = new RevisionLog();
  private readonly mutations = new Map<string,
    | { key: string; outcome: DocumentMutationOutcome }
    | { key: string; result: MemoryDraftResult }
  >();
  private writes = Promise.resolve();

  constructor(
    seed: MemoryDocumentSeed,
    private readonly context: HostContext,
    private readonly feed: DocumentFeed
  ) {
    this.kind = seed.kind;
    this.id = seed.id;
    this.projectId = seed.projectId ?? context.projectId;
    this.collaborators = new Set(seed.collaboratorUserIds);
    this.schemaVersion = seed.schemaVersion ?? 1;
    this.revision = seed.revision ?? 0;
    this.updatedAt = seed.updatedAt ?? updatedAt(context.now());
    this.createdAt = seed.createdAt ?? this.updatedAt;
    this.name = seed.name ?? "Untitled";
    this.version = this.withBlockMetadata(
      { json: documentJson(seed), fileBytes: seed.fileBytes?.slice() }, this.revision
    );
    if (!this.id || !Number.isSafeInteger(this.revision) || this.revision < 0 || !Number.isFinite(Date.parse(this.updatedAt))) {
      throw new DocumentValidationError("Invalid document seed identity, revision or timestamp");
    }
  }

  readFileBytes(): ArrayBuffer | undefined {
    const bytes = this.version.fileBytes;
    return bytes && new Uint8Array(bytes).buffer;
  }

  snapshot<T>(): DocumentSnapshotResult<T> {
    return {
      id: this.id, kind: this.kind, projectId: this.projectId, schemaVersion: this.schemaVersion,
      revision: this.revision, updatedAt: this.updatedAt, document: JSON.parse(this.version.json),
      history: this.history.summary()
    };
  }

  deltas(fromRevision: number): DocumentDeltasSinceResult {
    if (!Number.isSafeInteger(fromRevision) || fromRevision < 0) {
      throw new DocumentValidationError("fromRevision must be a non-negative integer");
    }
    const changes = this.log.since(fromRevision, this.revision);
    return {
      kind: this.kind, id: this.id, currentRevision: this.revision, updatedAt: this.updatedAt,
      history: this.history.summary(), fullReloadRequired: changes === null,
      deltas: changes?.map((change) => structuredClone(change.delta)) ?? []
    };
  }

  hint(request: DocumentUiHintRequest): void {
    this.feed.publish(this.kind, this.id, {
      kind: this.kind, id: this.id, baseRevision: this.revision, revision: this.revision,
      uiHint: { hintType: request.hintType, payload: request.payload },
      writerInstance: request.editingInstance
    });
  }

  // Keep the queue usable after a failed write. The caller observes the original rejection.
  private serialize<T>(write: () => T | Promise<T>): Promise<T> {
    const result = this.writes.then(() => {
      this.context.checkWritable();
      return write();
    });
    this.writes = result.then(() => undefined, () => undefined);
    return result;
  }

  private conflict(code: "revision_conflict" | "mutation_id_reused" | "dependency_failed", message: string): never {
    throw new DocumentConflictError(code, message, {
      currentRevision: this.revision,
      currentUpdatedAt: this.updatedAt
    });
  }

  private async checkRevision(request: EditRequest | DocumentUndoRequest): Promise<number | undefined> {
    if ("requiresMutationId" in request && request.requiresMutationId && !this.mutations.has(request.requiresMutationId)) {
      this.conflict("dependency_failed", "The required mutation has not committed");
    }
    if (request.expectedRevision === this.revision) {
      return undefined;
    }
    if ("op" in request && this.kind === "timeline" && request.allowIndependent) {
      const edits = this.log.entriesSince(request.expectedRevision, this.revision);
      if (edits?.every((entry) => entry.timelineOps) &&
          await this.context.checkWritable().isIndependent(request.op, edits.flatMap((entry) => entry.timelineOps ?? []))) {
        return request.expectedRevision;
      }
    }
    this.conflict("revision_conflict", `Expected revision ${request.expectedRevision}, current revision is ${this.revision}`);
  }

  mutate(mutation: Mutation): Promise<DocumentMutationOutcome> {
    return this.serialize(async () => {
      const { request } = mutation;
      const key = await requestKey(mutation);
      this.context.checkWritable();
      const prior = this.mutations.get(request.mutationId);
      if (prior) {
        if (!("outcome" in prior) || key !== prior.key) {
          this.conflict("mutation_id_reused", "Mutation ID already used for a different request");
        }
        return { ...structuredClone(prior.outcome), replayed: true };
      }
      const rebasedFrom = await this.checkRevision(request);
      const mutations = this.context.checkWritable();
      const evaluated = mutation.action === "apply"
        ? await mutations.evaluate(this.version, mutation.request)
        : this.history.move(mutation.action, mutation.request, this.updatedAt);
      const edit = this.kind === "text-document"
        ? { ...evaluated, next: this.withBlockMetadata(evaluated.next, this.revision + 1, this.version) }
        : evaluated;
      this.context.checkWritable();
      const baseRevision = this.revision;
      const delta = inlineDelta(edit.delta);
      if (edit.changed) {
        if (mutation.action === "apply") {
          this.history.record(mutation.request, this.version, edit, this.context.now());
        }
        this.commit(mutation.action, request, { ...edit, delta });
      }
      const outcome: DocumentMutationOutcome = {
        kind: this.kind, id: this.id, baseRevision, revision: this.revision,
        updatedAt: this.updatedAt, history: this.history.summary(), replayed: false,
        idMap: edit.idMap, rebasedFrom, delta, deltaOmitted: edit.changed && !delta
      };
      const replay = inlineDelta(delta, DOCUMENT_MUTATION_ID_REPLAY_DELTA_CAP_BYTES);
      this.mutations.set(request.mutationId, {
        key, outcome: { ...outcome, delta: replay, deltaOmitted: edit.changed && !replay }
      });
      return structuredClone(outcome);
    });
  }

  private commit(
    transitionType: DocumentTransitionType,
    request: EditRequest | DocumentUndoRequest | MemoryDraftInput,
    edit: Transition
  ): void {
    const baseRevision = this.revision;
    this.version = edit.next;
    this.updatedAt = updatedAt(this.context.now(), this.updatedAt);
    this.revision++;
    const change = {
      baseRevision, revision: this.revision, transitionType, mutationId: request.mutationId,
      delta: edit.delta, deltaOmitted: !edit.delta
    };
    const operation = "op" in request || "ops" in request ? request : undefined;
    this.log.append(this.kind, { ...change, actorInstance: request.editingInstance ?? "" }, operation);
    this.feed.publish(this.kind, this.id, {
      ...change, kind: this.kind, id: this.id, writerInstance: request.editingInstance,
      history: this.history.summary()
    });
  }

  private withBlockMetadata(version: DocumentVersion, revision: number, previous?: DocumentVersion): DocumentVersion {
    if (this.kind !== "text-document") {
      return version;
    }
    const raw: unknown = JSON.parse(version.json);
    if (!isRecord(raw)) {
      throw new DocumentValidationError("A text document must contain text");
    }
    const text = typeof raw.text === "string" ? raw.text : raw.content;
    if (typeof text !== "string") {
      throw new DocumentValidationError("A text document must contain text");
    }
    const prior: unknown = previous && JSON.parse(previous.json);
    const before = isRecord(prior) ? prior : {};
    const document = { ...before, ...raw, text };
    const metadata = liveMarkdownMetadata(
      this.id, revision, document, typeof before.text === "string" ? before.text : undefined
    );
    return {
      json: JSON.stringify({
        ...document, content: text, content_hash: sha256Hex(text),
        ...(metadata && { metadata })
      }),
      fileBytes: version.fileBytes ?? new TextEncoder().encode(text)
    };
  }

  draft(): MemoryDraftResult {
    const raw: unknown = JSON.parse(this.version.json);
    const linked = (this.kind === "script" || this.kind === "storyboard" || this.kind === "jsscript") && isRecord(raw) ? raw : null;
    return {
      id: this.id, projectId: this.projectId, createdAt: this.createdAt, updatedAt: this.updatedAt,
      name: typeof linked?.name === "string" ? linked.name : this.name,
      timelineId: typeof linked?.timelineId === "string" ? linked.timelineId : undefined,
      storyboardId: typeof linked?.storyboardId === "string" ? linked.storyboardId : undefined,
      document: this.kind === "jsscript" ? jsScriptDocument.parse(raw) : linked?.document ?? raw
    };
  }

  private draftVersion(input: MemoryDraftInput): DocumentVersion {
    if (this.kind === "jsscript") {
      const draft = this.draft();
      return { json: documentJson({
        kind: this.kind, name: input.name ?? draft.name, document: input.document ?? draft.document
      }) };
    }
    if (this.kind === "script" || this.kind === "storyboard") {
      const draft = this.draft();
      const document = input.document ?? draft.document;
      if (!isRecord(document)) {
        throw new DocumentValidationError("A linked document must be an object");
      }
      return { json: JSON.stringify({
        ...document,
        name: input.name ?? draft.name,
        timelineId: input.timelineId === undefined ? draft.timelineId : input.timelineId,
        storyboardId: input.storyboardId === undefined ? draft.storyboardId : input.storyboardId
      }) };
    }
    return input.document === undefined
      ? this.version
      : { json: documentJson({ kind: this.kind, document: input.document }) };
  }

  save(input: MemoryDraftInput): Promise<MemoryDraftResult> {
    return this.serialize(() => {
      const key = fingerprint({
        document: input.document, name: input.name,
        timelineId: input.timelineId, storyboardId: input.storyboardId
      });
      const prior = input.mutationId && this.mutations.get(input.mutationId);
      if (prior) {
        if (!("result" in prior) || key !== prior.key) {
          this.conflict("mutation_id_reused", "Mutation ID already used for a different save");
        }
        return { ...structuredClone(prior.result), replayed: true as const };
      }
      if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== this.updatedAt) {
        this.conflict("revision_conflict", "This document changed after it was loaded");
      }
      const next = this.withBlockMetadata(this.draftVersion(input), this.revision + 1, this.version);
      this.name = input.name ?? this.name;
      this.history.clear();
      this.commit("legacy_save", input, { next, changed: true });
      const result = this.draft();
      if (input.mutationId) {
        this.mutations.set(input.mutationId, { key, result });
      }
      return structuredClone(result);
    });
  }

  checkpoint(request: DocumentCheckpointRequest): Promise<DocumentCheckpointOutcome> {
    return this.serialize(async () => {
      if (request.expectedRevision !== undefined && request.expectedRevision !== this.revision) {
        this.conflict("revision_conflict", "The document changed before checkpoint");
      }
      const bytes = request.materializedFileBytes ?? this.version.fileBytes;
      const current: unknown = JSON.parse(this.version.json);
      const asset = this.kind === "model3d" || this.kind === "text-document";
      const fileHash = bytes
        ? await hashBytes(bytes)
        : asset && isRecord(current) && typeof current.content_hash === "string"
          ? current.content_hash
          : sha256Hex(this.version.json);
      if (request.materializedFileHash && request.materializedFileHash !== fileHash) {
        throw new DocumentValidationError("Checkpoint bytes do not match materializedFileHash");
      }
      this.context.checkWritable();
      if (request.materializedFileBytes) {
        this.version = { ...this.version, fileBytes: request.materializedFileBytes };
      }
      return {
        kind: this.kind, id: this.id, revision: this.revision, updatedAt: this.updatedAt,
        versionId: isDraftVersionedKind(this.kind) ? newId() : undefined, fileHash
      };
    });
  }
}
