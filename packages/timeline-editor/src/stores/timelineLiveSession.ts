/** Optimistic session backed by the host and the browser timeline core. */
import type { DocumentsPort } from "@nodetool-ai/editor-kit/ports";
import type {
  TimelineCoreModule,
  TimelineDocumentHandle
} from "@nodetool-ai/document-cores-wasm/timeline";
import { documentConflictCodeSchema, type DocumentDelta, type DocumentOperation, type TimelineDocumentDelta, type TimelineOperation } from "@nodetool-ai/protocol";
import type { OptimisticConfirmedDeltaResult, OptimisticDocumentHandle, OptimisticHandleApplyResult, OptimisticInFlightSpec } from "@nodetool-ai/document-client";
import { LiveSession, type LiveSessionOptions, type LiveOpOptions, type BufferedAction } from "@nodetool-ai/editor-kit/liveSession";
import { isRecord, isString } from "@nodetool-ai/editor-kit/predicates";
import { structuralEqual } from "@nodetool-ai/editor-kit/documentMerge";

import { diffTimelineLiveDocuments, type TimelineLiveDocument } from "./timelineDocument.js";
export * from "./timelineDocument.js";

const NT_DOC_STATUS_OK = 0;
const NT_DOC_STATUS_OUT_OF_MEMORY = 2;

// ── Lazy Code-Split WASM Loader ─────────────────────────────────────────────

let cachedTimelineWasmPromise: Promise<TimelineCoreModule> | null = null;

/**
 * Dynamically imports `@nodetool-ai/document-cores-wasm/timeline` and instantiates the
 * code-split `timeline.wasm` module once per page.
 */
export async function loadTimelineWasmModule(): Promise<TimelineCoreModule> {
  if (!cachedTimelineWasmPromise) {
    const pending = import("@nodetool-ai/document-cores-wasm/timeline")
      .then((mod) => mod.loadTimelineWasmCore())
      .catch((error) => {
        if (cachedTimelineWasmPromise === pending) {
          cachedTimelineWasmPromise = null;
        }
        throw error;
      });
    cachedTimelineWasmPromise = pending;
  }
  return cachedTimelineWasmPromise;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractIdMap(
  raw: unknown
): Readonly<Record<string, string>> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (isString(value)) {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseCoreError(
  status: number,
  envelope: Record<string, unknown> | null
): Extract<OptimisticHandleApplyResult, { ok: false }> {
  const errObj =
    envelope && isRecord(envelope["error"]) ? envelope["error"] : null;
  const rawCode =
    errObj && isString(errObj["code"]) && errObj["code"].length > 0
      ? errObj["code"]
      : status === NT_DOC_STATUS_OUT_OF_MEMORY
        ? "out_of_memory"
        : "validation";
  const message =
    errObj && isString(errObj["message"]) && errObj["message"].length > 0
      ? errObj["message"]
      : `Timeline core call failed with status ${status} (${rawCode})`;
  const failedIndex =
    errObj &&
    typeof errObj["failedIndex"] === "number" &&
    Number.isInteger(errObj["failedIndex"])
      ? errObj["failedIndex"]
      : undefined;
  const parsedConflict = documentConflictCodeSchema.safeParse(rawCode);
  return {
    ok: false,
    code: parsedConflict.success ? parsedConflict.data : "validation",
    message,
    ...(failedIndex !== undefined && { failedIndex })
  };
}

// ── WASM OptimisticDocumentHandle Adapter ───────────────────────────────────

/**
 * `OptimisticDocumentHandle<TimelineLiveDocument>` backed by two
 * `TimelineDocumentHandle` instances in WASM linear memory (`confirmedHandle`
 * and `optimisticHandle`).
 */
export class WasmTimelineOptimisticHandle
  implements OptimisticDocumentHandle<TimelineLiveDocument>
{
  private readonly core: TimelineCoreModule;
  private confirmedHandle: TimelineDocumentHandle;
  private optimisticHandle: TimelineDocumentHandle;
  // The pending queue retains operation objects across retries and grouping.
  // Keep the precondition local to the handle and release it with the edit.
  private readonly replacementBases = new WeakMap<DocumentOperation, TimelineLiveDocument>();
  private replayPrevDoc: TimelineLiveDocument | null = null;
  private pendingResetPrevDoc: TimelineLiveDocument | null = null;
  private postInFlightSnapshotJson: string | null = null;
  private _disposed = false;

  constructor(
    core: TimelineCoreModule,
    initialDocument: TimelineLiveDocument
  ) {
    this.core = core;
    const initialJson = JSON.stringify(initialDocument);
    this.confirmedHandle = core.createTimelineHandle(initialJson);
    try {
      this.optimisticHandle = core.createTimelineHandle(initialJson);
    } catch (error) {
      this.confirmedHandle.dispose();
      throw error;
    }
  }

  get disposed(): boolean {
    return this._disposed;
  }

  private readSnapshot(handle: TimelineDocumentHandle): TimelineLiveDocument {
    const res = handle.getSnapshot(0);
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(
        `Failed to read timeline snapshot from WASM: ${res.json}`
      );
    }
    if (isString(envelope["snapshot"])) {
      const parsed = parseJsonRecord(envelope["snapshot"]);
      if (parsed) {
        return parsed as unknown as TimelineLiveDocument;
      }
    }
    if (isRecord(envelope["document"])) {
      return envelope["document"] as unknown as TimelineLiveDocument;
    }
    throw new Error(`Failed to read timeline snapshot from WASM: ${res.json}`);
  }

  getConfirmedDoc(): TimelineLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.confirmedHandle);
  }

  getOptimisticDoc(): TimelineLiveDocument {
    this.assertNotDisposed();
    return this.readSnapshot(this.optimisticHandle);
  }

  resetConfirmed(doc: TimelineLiveDocument): void {
    this.assertNotDisposed();
    const json = JSON.stringify(doc);
    const nextConfirmed = this.core.createTimelineHandle(json);
    let nextOptimistic: TimelineDocumentHandle;
    try {
      nextOptimistic = this.core.createTimelineHandle(json);
    } catch (error) {
      nextConfirmed.dispose();
      throw error;
    }
    // Preserve the pre-recovery optimistic document until replay finishes so
    // `finishReplay()` diffs the replacement snapshot against what the UI
    // currently displays instead of diffing the replacement against itself.
    if (this.pendingResetPrevDoc === null) {
      this.pendingResetPrevDoc = this.readSnapshot(this.optimisticHandle);
    }
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
    this.confirmedHandle = nextConfirmed;
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  applyConfirmedDelta(delta: DocumentDelta): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();
    const res = this.confirmedHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      throw new Error(`Failed to apply confirmed timeline delta: ${res.json}`);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return { ...(inverseDelta !== undefined && { inverseDelta }) };
  }

  promotePostInFlightToConfirmed(
    spec: OptimisticInFlightSpec
  ): OptimisticConfirmedDeltaResult {
    this.assertNotDisposed();

    if (spec.deltas && spec.deltas.length > 0) {
      let lastInverse: DocumentDelta | undefined;
      for (const delta of spec.deltas) {
        const res = this.applyConfirmedDelta(delta);
        if (res.inverseDelta) {
          lastInverse = res.inverseDelta;
        }
      }
      this.postInFlightSnapshotJson = null;
      return { ...(lastInverse !== undefined && { inverseDelta: lastInverse }) };
    }

    if (spec.kind === "op" && spec.op && spec.idSeed) {
      const res = this.confirmedHandle.applyOp(
        JSON.stringify(spec.op),
        spec.idSeed,
        0
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    } else if (spec.kind === "batch" && spec.ops && spec.idSeed) {
      const res = this.confirmedHandle.applyBatch(
        JSON.stringify(spec.ops),
        spec.idSeed
      );
      const envelope = parseJsonRecord(res.json);
      this.postInFlightSnapshotJson = null;
      if (res.status === NT_DOC_STATUS_OK && envelope && envelope["ok"] === true) {
        const inverseDelta = isRecord(envelope["inverseDelta"])
          ? (envelope["inverseDelta"] as DocumentDelta)
          : undefined;
        return { ...(inverseDelta !== undefined && { inverseDelta }) };
      }
    }

    if (this.postInFlightSnapshotJson !== null) {
      const nextConfirmed = this.core.createTimelineHandle(
        this.postInFlightSnapshotJson
      );
      this.confirmedHandle.dispose();
      this.confirmedHandle = nextConfirmed;
      this.postInFlightSnapshotJson = null;
    }
    return {};
  }

  applyOptimisticMutation(args: {
    readonly kind: "op" | "batch";
    readonly op?: DocumentOperation;
    readonly ops?: readonly DocumentOperation[];
    readonly idSeed: string;
  }): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const replacement = args.kind === "op"
      ? args.op
      : args.ops?.find((op) => op.op === "replaceTimeline");
    if (replacement?.op === "replaceTimeline") {
      // Unlike a field patch, replaying an absolute snapshot over a different
      // base would erase remote edits even if the core accepts the document.
      const current = this.getOptimisticDoc();
      const base = this.replacementBases.get(replacement);
      if (base && !structuralEqual(base, current)) {
        return {
          ok: false,
          code: "revision_conflict",
          message: "The timeline changed before this replacement could be saved."
        };
      }
      this.replacementBases.set(replacement, current);
    }
    const res =
      args.kind === "op"
        ? this.optimisticHandle.applyOp(JSON.stringify(args.op), args.idSeed, 0)
        : this.optimisticHandle.applyBatch(
            JSON.stringify(args.ops ?? []),
            args.idSeed
          );
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const delta = isRecord(envelope["delta"])
      ? (envelope["delta"] as DocumentDelta)
      : undefined;
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    const idMap = extractIdMap(envelope["idMap"]);
    return {
      ok: true,
      changed: envelope["changed"] === true,
      ...(delta !== undefined && { delta }),
      ...(inverseDelta !== undefined && { inverseDelta }),
      ...(idMap !== undefined && { idMap })
    };
  }

  applyOptimisticDelta(delta: DocumentDelta): OptimisticHandleApplyResult {
    this.assertNotDisposed();
    const res = this.optimisticHandle.applyDelta(JSON.stringify(delta));
    const envelope = parseJsonRecord(res.json);
    if (res.status !== NT_DOC_STATUS_OK || !envelope || envelope["ok"] !== true) {
      return parseCoreError(res.status, envelope);
    }
    const inverseDelta = isRecord(envelope["inverseDelta"])
      ? (envelope["inverseDelta"] as DocumentDelta)
      : undefined;
    return {
      ok: true,
      changed: envelope["changed"] === true,
      delta,
      ...(inverseDelta !== undefined && { inverseDelta })
    };
  }

  beginReplayFromConfirmed(): void {
    this.assertNotDisposed();
    this.replayPrevDoc =
      this.pendingResetPrevDoc ?? this.readSnapshot(this.optimisticHandle);
    this.pendingResetPrevDoc = null;
    const confirmedDoc = this.readSnapshot(this.confirmedHandle);
    const nextOptimistic = this.core.createTimelineHandle(
      JSON.stringify(confirmedDoc)
    );
    this.optimisticHandle.dispose();
    this.optimisticHandle = nextOptimistic;
    this.postInFlightSnapshotJson = null;
  }

  markPostInFlightRoot(): void {
    this.postInFlightSnapshotJson = null;
  }

  finishReplay(): DocumentDelta | undefined {
    this.assertNotDisposed();
    const prevDoc = this.replayPrevDoc;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    if (!prevDoc) {
      return undefined;
    }
    const nextDoc = this.readSnapshot(this.optimisticHandle);
    return diffTimelineLiveDocuments(prevDoc, nextDoc);
  }

  /** Idempotent disposal (safe across React StrictMode double-unmount). */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this.replayPrevDoc = null;
    this.pendingResetPrevDoc = null;
    this.postInFlightSnapshotJson = null;
    this.confirmedHandle.dispose();
    this.optimisticHandle.dispose();
  }

  private assertNotDisposed(): void {
    if (this._disposed) {
      throw new Error("WasmTimelineOptimisticHandle has been disposed");
    }
  }
}

export type TimelineLiveOpOptions = LiveOpOptions;
export type TimelineBufferedAction = BufferedAction<TimelineOperation>;

export interface TimelineLiveSessionOptions
  extends LiveSessionOptions<TimelineLiveDocument, TimelineOperation, TimelineDocumentDelta> {
  readonly documents: DocumentsPort;
  readonly sequenceId: string;
  readonly loadTimelineCore?: () => Promise<TimelineCoreModule>;
}

export class TimelineLiveSession extends LiveSession<TimelineLiveDocument, TimelineOperation, TimelineDocumentDelta> {
  readonly sequenceId: string;

  constructor(options: TimelineLiveSessionOptions) {
    super({
      ...options,
      kind: "timeline",
      id: options.sequenceId,
      documents: options.documents,
      loadHandle: async () => {
        const core = await (options.loadTimelineCore ?? loadTimelineWasmModule)();
        return (doc) => new WasmTimelineOptimisticHandle(core, doc);
      }
    });
    this.sequenceId = options.sequenceId;
  }
}

export function createTimelineLiveSession(options: TimelineLiveSessionOptions): TimelineLiveSession {
  return new TimelineLiveSession(options);
}
