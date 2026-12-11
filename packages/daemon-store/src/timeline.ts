/**
 * The timeline attachment of sidecar.md 3.4: read the destination timeline
 * with its revision, and save the recovered take against that revision with
 * the daemon's compare-and-set `documents.save`.
 */
import { isRecord } from "@nodetool-ai/protocol";
import { timelineDocument, type TimelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import { codeOf, orNull, resultOf, text, trusted, type DaemonCall } from "./wire.js";
import { refused } from "./rows.js";

/** The fields of a timeline document. The other fields of a sequence are its row columns. */
const DOCUMENT_FIELDS = Object.keys(timelineDocument.shape);

/**
 * The document of the flat sequence that documents.load answers. It keeps
 * the document fields only, as the stored document holds them, so a save of
 * it passes the strict update schema.
 */
function documentOf(sequence: Record<string, unknown>): TimelineDocument {
  const document: Record<string, unknown> = {};
  for (const field of DOCUMENT_FIELDS) {
    if (sequence[field] !== undefined) document[field] = sequence[field];
  }
  // The daemon checked the stored document when it read the row.
  return trusted<TimelineDocument>(document);
}

import type { GenericDocumentWriters } from "./document-writer.js";

type TimelineMethods = Pick<ProcessingContextModelInterfaces, "loadTimelineDocument" | "saveTimelineDocument">;

export function timelineMethods(
  call: DaemonCall,
  newId: () => string,
  writers?: Pick<GenericDocumentWriters, "saveTimelineDocument">
): TimelineMethods {
  return {
    async loadTimelineDocument({ id }) {
      const reply = await orNull(call("documents.load", { kind: "timeline", id }));
      if (!reply || !isRecord(reply.payload)) return null;
      const sequence = reply.payload;
      const revision = resultOf(reply).revision;
      const updatedAt = isRecord(revision) && typeof revision.updatedAt === "string" ? revision.updatedAt : text(sequence, "updatedAt");
      return {
        id: text(sequence, "id") || id,
        projectId: text(sequence, "projectId"),
        updatedAt,
        document: documentOf(sequence)
      };
    },
    async saveTimelineDocument({ id, baseUpdatedAt, document, ops }) {
      if (writers) {
        return writers.saveTimelineDocument({
          id,
          baseUpdatedAt,
          document: document as unknown as Record<string, unknown>,
          ops
        });
      }
      // The one `updated` event of documents.save carries the ops, so an open
      // editor merges the take into its draft (documents.ops.v1, G2).
      const body = ops && ops.length > 0 ? { document, ops: [...ops] } : { document };
      try {
        const reply = await call("documents.save", { kind: "timeline", id, mutationId: newId(), base: { updatedAt: baseUpdatedAt } }, body);
        const revision = resultOf(reply).revision;
        const updatedAt = isRecord(revision) && typeof revision.updatedAt === "string" ? revision.updatedAt : "";
        return { ok: true, updatedAt };
      } catch (error) {
        const code = codeOf(error);
        if (code === "conflict" || code === "not_found") return refused(code);
        throw error;
      }
    }
  };
}
