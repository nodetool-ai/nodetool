/** What this server adds to a document save. */
import { createLogger } from "@nodetool-ai/config";
import type { SaveHost } from "@nodetool-ai/document-services/save";
import { documents, saveThrough } from "@nodetool-ai/document-services/module";
import { createNodeSaveHost } from "@nodetool-ai/document-services/node-host";
import { createNodeClient } from "@nodetool-ai/service-module";

const log = createLogger("nodetool.websocket.document-save");

export const documentSaveHost: SaveHost = createNodeSaveHost({
  afterCommitFailed(step, documentId, error) {
    log.warn("A step after a document save failed", {
      step,
      documentId,
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

/**
 * Saves a document through the `documents` module, for a host with `host`.
 * The router's `.input` checked the input already (D6).
 */
export function documentSaver(host: SaveHost = documentSaveHost) {
  return saveThrough(createNodeClient(documents, host, { inputChecked: true }));
}

export const saveDocumentOf = documentSaver();
