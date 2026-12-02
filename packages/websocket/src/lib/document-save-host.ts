/** What this server adds to a document save. */
import { createLogger } from "@nodetool-ai/config";
import type { SaveHost } from "@nodetool-ai/document-services/save";

const log = createLogger("nodetool.websocket.document-save");

export const documentSaveHost: SaveHost = {
  afterCommitFailed(step, documentId, error) {
    log.warn("A step after a document save failed", {
      step,
      documentId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
};
