/**
 * An in-memory store port for the handler tests: assets with bytes, threads,
 * and the ledger rows of the generation commands. Each method keeps the
 * contract the port states, and every call is recorded by name.
 */
import { randomUUID } from "node:crypto";

import type {
  AssetInfoEntry,
  GenerationRecord,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

type Port = ProcessingContextModelInterfaces;
type GenerationRecordCreate = Parameters<NonNullable<Port["createGenerationRecord"]>>[0]["row"];

interface StoredAsset {
  userId: string;
  info: AssetInfoEntry;
  bytes: Uint8Array | null;
}

export interface MemoryPort {
  port: Port;
  assets: Map<string, StoredAsset>;
  rows: Map<string, GenerationRecord>;
  threads: Set<string>;
  calls: string[];
  /** Store an asset the user owns. `bytes: null` is a row with no file. */
  addAsset(
    userId: string,
    id: string,
    contentType: string,
    bytes: Uint8Array | null,
    metadata?: Record<string, unknown> | null
  ): void;
  /** Store a generation row with the defaults a ledger row gets. */
  addRow(userId: string, row: Partial<GenerationRecord> & { id: string }): GenerationRecord;
}

function generationRow(
  userId: string,
  row: GenerationRecordCreate & { id: string }
): GenerationRecord {
  return {
    id: row.id,
    user_id: userId,
    provider: row.provider,
    model: row.model,
    node_id: row.node_id ?? "",
    capability: row.capability ?? null,
    workflow_id: row.workflow_id ?? null,
    project_id: row.project_id ?? null,
    document_id: row.document_id ?? null,
    surface: row.surface ?? null,
    thread_id: row.thread_id ?? null,
    tool_call_id: row.tool_call_id ?? null,
    request_id: row.request_id ?? null,
    job_id: row.job_id ?? null,
    metadata: row.metadata ?? null,
    parameters: row.parameters ?? null,
    status: row.status,
    error: row.error ?? null,
    asset_ids: row.asset_ids ?? null,
    provider_request_id: row.provider_request_id ?? null,
    idempotency_key: null,
    input_fingerprint: null,
    lifecycle_owner: "legacy",
    submission_status: "not_submitted",
    provider_status: "unknown",
    output_status: "pending",
    attachment_status: "none",
    accepted_at: null,
    lease_owner: null,
    lease_expires_at: null,
    lease_version: 0,
    next_check_at: null,
    cancel_requested_at: null,
    created_at: new Date().toISOString(),
    completed_at: row.completed_at ?? null,
    node_type: row.node_type,
    cost: row.cost ?? null,
    currency: row.currency ?? null,
    billing_unit: row.billing_unit ?? null,
    quantity: row.quantity ?? null,
    unit_price: row.unit_price ?? null,
    started_at: row.started_at ?? null,
    preset_ids: row.preset_ids ?? null,
    preset_warnings: row.preset_warnings ?? null
  };
}

const OPEN_DURABLE_STATUSES = new Set([
  "pending",
  "accepted",
  "submitting",
  "submitted",
  "submission_unknown",
  "recovering",
  "running"
]);

export function createMemoryPort(): MemoryPort {
  const assets = new Map<string, StoredAsset>();
  const rows = new Map<string, GenerationRecord>();
  const threads = new Set<string>();
  const calls: string[] = [];
  const owned = (userId: string, id: string): StoredAsset | null => {
    const asset = assets.get(id);
    return asset && asset.userId === userId ? asset : null;
  };
  const ownedRow = (userId: string, id: string): GenerationRecord | null => {
    const row = rows.get(id);
    return row && row.user_id === userId ? row : null;
  };
  const withoutParameters = (row: GenerationRecord): GenerationRecord => {
    const { parameters: _parameters, ...rest } = row;
    return rest;
  };

  const port: Port = {
    createAsset: async (args) => {
      calls.push("createAsset");
      const id = randomUUID().replaceAll("-", "");
      assets.set(id, {
        userId: args.userId,
        info: {
          id,
          content_type: args.contentType,
          name: args.name,
          metadata: args.metadata ?? null
        },
        bytes: args.content
      });
      return { id };
    },
    getAssetInfo: async ({ userId, assetId }) => {
      calls.push("getAssetInfo");
      return owned(userId, assetId)?.info ?? null;
    },
    readAssetBytes: async ({ userId, id }) => {
      calls.push("readAssetBytes");
      const asset = owned(userId, id);
      return asset?.bytes ? { asset: asset.info, bytes: asset.bytes } : null;
    },
    deleteAsset: async ({ userId, id }) => {
      calls.push("deleteAsset");
      return owned(userId, id) ? assets.delete(id) : false;
    },
    getThread: async ({ userId, id }) => {
      calls.push("getThread");
      return threads.has(`${userId}:${id}`)
        ? ({ id, user_id: userId } as unknown as Awaited<
            ReturnType<NonNullable<Port["getThread"]>>
          >)
        : null;
    },
    getGeneration: async ({ userId, id, includeParameters }) => {
      calls.push("getGeneration");
      const row = ownedRow(userId, id);
      if (!row) return null;
      return includeParameters ? { ...row } : withoutParameters(row);
    },
    createGenerationRecord: async ({ userId, row }) => {
      calls.push("createGenerationRecord");
      const id = row.id ?? randomUUID().replaceAll("-", "");
      // The daemon store refuses any other id, as `rows.put` does.
      if (!/^[0-9a-f]{32}$/.test(id)) {
        throw new Error("row input.row.id must be 32 lowercase hexadecimal characters");
      }
      if (rows.has(id)) return { ok: false, error: "conflict" };
      const created = generationRow(userId, { ...row, id });
      rows.set(id, created);
      return { ok: true, row: { ...created } };
    },
    updateGenerationRecord: async ({ userId, id, set, expect }) => {
      calls.push("updateGenerationRecord");
      const row = ownedRow(userId, id);
      if (!row) return { ok: false, error: "not_found" };
      if (expect) {
        for (const [key, value] of Object.entries(expect)) {
          if ((row as unknown as Record<string, unknown>)[key] !== value) {
            return { ok: false, error: "conflict" };
          }
        }
      }
      const updated = { ...row, ...set } as GenerationRecord;
      rows.set(id, updated);
      return { ok: true, row: { ...updated } };
    },
    listGenerationsByRequestIds: async ({ userId, requestIds, includeParameters }) => {
      calls.push("listGenerationsByRequestIds");
      const wanted = new Set(requestIds);
      return [...rows.values()]
        .filter((row) => row.user_id === userId && row.request_id && wanted.has(row.request_id))
        .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
        .map((row) => (includeParameters ? { ...row } : withoutParameters(row)));
    },
    requestGenerationCancellation: async ({ userId, id, now }) => {
      calls.push("requestGenerationCancellation");
      const row = ownedRow(userId, id);
      if (!row) return { ok: false, error: "not_found" };
      if (row.lifecycle_owner !== "durable" || !OPEN_DURABLE_STATUSES.has(row.status)) {
        return { ok: false, error: "conflict" };
      }
      rows.set(id, { ...row, cancel_requested_at: now });
      return { ok: true };
    }
  };

  return {
    port,
    assets,
    rows,
    threads,
    calls,
    addAsset(userId, id, contentType, bytes, metadata = null) {
      assets.set(id, {
        userId,
        info: { id, content_type: contentType, name: id, metadata },
        bytes
      });
    },
    addRow(userId, row) {
      const created = {
        ...generationRow(userId, {
          provider: "fal_ai",
          model: "model",
          status: "running",
          ...row
        }),
        ...row
      };
      rows.set(row.id, created);
      return created;
    }
  };
}
