import {
  DocumentConflictError,
  isDocumentBackendError,
  type DocumentBackend
} from "@nodetool-ai/document-client";

const conflict = new DocumentConflictError("revision_conflict", "Concurrent edit", { currentRevision: 7 });
const operation: keyof DocumentBackend = "getSnapshot";
if (!isDocumentBackendError(conflict) || conflict.status !== 409 || conflict.currentRevision !== 7) {
  throw new Error("Failed to recognize a document conflict during " + operation);
}
document.body.dataset.ready = "true";
