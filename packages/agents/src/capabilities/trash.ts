/**
 * The `trash` capability module — the caller's deleted workflows, timelines
 * and projects that are still inside their restore period.
 *
 * Both capabilities call `listDeletedDocuments` and `restoreDeletedDocument`
 * from `@nodetool-ai/models`, the functions the tRPC `deletedDocuments`
 * router calls, with the run's user id, so a run sees and restores only its
 * own user's rows. Ending a restore period early destroys the kept copy and
 * stays out of reach (see `sandbox-coverage.ts`).
 */

import { isFullResourceId, isShortResourceId } from "@nodetool-ai/protocol";
import type { CapabilityExport, CapabilityModule, CapabilityRun } from "./types.js";
import { resolveCapabilityMethod } from "./store-port.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import { isNonBlankString } from "../utils/type-guards.js";
import {
  DELETED_DOCUMENT_KINDS,
  listDeletedDocumentsSpec,
  restoreDeletedDocumentSpec
} from "./trash.specs.js";

type DeletedKind = (typeof DELETED_DOCUMENT_KINDS)[number];

const isDeletedKind = (value: unknown): value is DeletedKind =>
  typeof value === "string" &&
  (DELETED_DOCUMENT_KINDS as readonly string[]).includes(value);

const listDeletedDocuments: CapabilityExport = {
  spec: listDeletedDocumentsSpec,
  impl: async (run, params) => {
    const listDeletedFn = await resolveCapabilityMethod(
      run,
      "listDeletedDocuments"
    );
    if (!listDeletedFn) {
      return {
        error: "list_deleted_documents is not available on this store."
      };
    }
    const projectId = params["project_id"];
    const listArgs: Parameters<typeof listDeletedFn>[0] = {
      userId: userIdOf(run.context)
    };
    if (isNonBlankString(projectId)) {
      listArgs.projectId = projectId.trim();
    }
    const rows = await listDeletedFn(listArgs);
    return {
      documents: rows.map((row) => ({
        kind: row.kind,
        document_id: row.documentId,
        project_id: row.projectId,
        name: row.name,
        deleted_at: row.deletedAt,
        purge_at: row.purgeAt
      }))
    };
  }
};

/**
 * The full id a model's `document_id` names. Results reach the model with
 * ids shortened to 12 characters, so a short id resolves against the
 * caller's own restorable rows of that kind, and only when exactly one
 * matches.
 */
async function resolveDocumentId(
  run: CapabilityRun,
  userId: string,
  kind: DeletedKind,
  documentId: string
): Promise<string | { error: string }> {
  if (isFullResourceId(documentId) || !isShortResourceId(documentId)) {
    return documentId;
  }
  const listDeletedFn = await resolveCapabilityMethod(
    run,
    "listDeletedDocuments"
  );
  if (!listDeletedFn) return documentId;
  const matches = (await listDeletedFn({ userId })).filter(
    (row) => row.kind === kind && row.documentId.startsWith(documentId) // key-boundary-ok: documentId is an exact 12-char short id and more than one match is refused below.
  );
  if (matches.length > 1) {
    return {
      error: `document_id ${documentId} matches more than one deleted ${kind}. Pass the full id.`
    };
  }
  return matches[0]?.documentId ?? documentId;
}

const restoreDeletedDocument: CapabilityExport = {
  spec: restoreDeletedDocumentSpec,
  impl: async (run, params) => {
    const restoreDeletedFn = await resolveCapabilityMethod(
      run,
      "restoreDeletedDocument"
    );
    if (!restoreDeletedFn) {
      return {
        error: "restore_deleted_document is not available on this store."
      };
    }
    const kind = params["kind"];
    const rawId = params["document_id"];
    if (!isDeletedKind(kind)) {
      return { error: `kind must be one of ${DELETED_DOCUMENT_KINDS.join(", ")}.` };
    }
    if (!isNonBlankString(rawId)) {
      return { error: "document_id is required (use list_deleted_documents to find one)." };
    }
    const userId = userIdOf(run.context);
    const documentId = await resolveDocumentId(run, userId, kind, rawId.trim());
    if (typeof documentId !== "string") return documentId;
    const result = await restoreDeletedFn({ userId, kind, documentId });
    if (result.outcome === "not_found") {
      return { error: `No restorable deleted ${kind} ${rawId.trim()} was found.` };
    }
    if (result.outcome === "failed") {
      return { error: result.reason };
    }
    return { restored: true, kind, document_id: documentId };
  }
};

export const TRASH_CAPABILITIES: readonly CapabilityExport[] = [
  listDeletedDocuments,
  restoreDeletedDocument
];

export const module: CapabilityModule = {
  module: "trash",
  exports: TRASH_CAPABILITIES
};

export { listDeletedDocuments, restoreDeletedDocument };
