/** Image document (sketch) reads shared by the tRPC router and the read guest. */

import { ImageDocument } from "@nodetool-ai/models/reads";
import type { ImageDocumentListItem } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import { effectiveAccess, hasDocumentRole, loadSharedDocument, mayReadHistory } from "../access.js";
import { inIdOrder, underPersonal } from "./scope.js";

type ImageDocumentResponse = ReturnType<ImageDocument["toResponse"]>;

export function toImageDocumentListItem(doc: ImageDocument): ImageDocumentListItem {
  return {
    id: doc.id,
    projectId: doc.project_id,
    name: doc.name,
    updatedAt: doc.updated_at
  };
}

/**
 * The response for a caller who may view the document. A layer's generations
 * are history: a viewer without the history option gets the layers without
 * them, as `versions.list` refuses that viewer.
 */
async function viewedResponse(
  userId: string,
  doc: ImageDocument
): Promise<ImageDocumentResponse> {
  const response = underPersonal(doc).toResponse();
  if (doc.user_id === userId || mayReadHistory(await effectiveAccess(userId, "sketch", doc.id))) {
    return response;
  }
  return {
    ...response,
    document: {
      ...response.document,
      layerBindings: response.document.layerBindings.map((binding) => ({
        ...binding,
        versions: []
      }))
    }
  };
}

/** An image document the caller may view: the owner's, or one shared with them. */
export async function getImageDocument(
  userId: string,
  id: string
): Promise<ImageDocumentResponse | null> {
  const doc = await loadSharedDocument("sketch", id, userId);
  if (!doc || !(await hasDocumentRole("sketch", doc, userId, "viewer"))) return null;
  return viewedResponse(userId, doc);
}

/** The image documents with these full ids that the caller may view. */
export async function getImageDocuments(
  userId: string,
  ids: readonly string[]
): Promise<ImageDocumentResponse[]> {
  const out: ImageDocumentResponse[] = [];
  for (const doc of inIdOrder(ids, await ImageDocument.getMany<ImageDocument>(ids))) {
    if (await hasDocumentRole("sketch", doc, userId, "viewer")) {
      out.push(await viewedResponse(userId, doc));
    }
  }
  return out;
}

/** The caller's image documents as list items, of one project or all. */
export async function listImageDocuments(
  userId: string,
  input: { projectId?: string }
): Promise<ImageDocumentListItem[]> {
  const docs = input.projectId
    ? await ImageDocument.listByProject(input.projectId, userId)
    : await ImageDocument.listByUser(userId);
  return docs.map((doc) => toImageDocumentListItem(underPersonal(doc)));
}
