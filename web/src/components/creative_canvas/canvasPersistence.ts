/**
 * Server-backed persistence for creative canvas documents.
 *
 * Each canvas is stored as a NodeTool project asset with MIME type
 * `application/vnd.nodetool.canvas+json` and filename `<title>.canvas.json`.
 */

import { emptyDocument } from "./CreativeCanvasStore";
import type { CanvasDocument } from "./types";
import { trpcClient } from "../../trpc/client";
import { useAssetStore } from "../../stores/AssetStore";
import { queryClient } from "../../queryClient";
import { resolveMediaUri } from "../../utils/resolveMediaUri";

export const CANVAS_MIME_TYPE = "application/vnd.nodetool.canvas+json";
export const CANVAS_FILE_SUFFIX = ".canvas.json";

export const canvasFileName = (title: string): string => {
  const clean = title.trim().replace(/\.canvas\.json$/i, "") || "Untitled canvas";
  return `${clean}${CANVAS_FILE_SUFFIX}`;
};

export const canvasDisplayTitle = (name: string): string =>
  name.replace(/\.canvas\.json$/i, "").trim() || "Untitled canvas";

export interface LoadedCanvas {
  doc: CanvasDocument;
  serverUpdatedAt: string | null;
}

/** Create a new server-backed `.canvas.json` project asset. */
export const createServerCanvas = async (options: {
  title?: string;
  projectId?: string;
}): Promise<{ id: string; title: string; doc: CanvasDocument; updatedAt: string | null }> => {
  const title = options.title?.trim() || "Untitled canvas";
  const initialDoc = emptyDocument("pending", options.projectId);
  initialDoc.title = title;
  const blob = new Blob([JSON.stringify(initialDoc)], { type: CANVAS_MIME_TYPE });
  const file = new File([blob], canvasFileName(title), { type: CANVAS_MIME_TYPE });
  const asset = await useAssetStore
    .getState()
    .createAsset(file, undefined, undefined, undefined, "file", options.projectId);

  const resolvedProjectId = options.projectId ?? asset.project_id ?? undefined;
  const doc: CanvasDocument = {
    ...initialDoc,
    id: asset.id,
    projectId: resolvedProjectId,
    updatedAt: asset.updated_at ?? asset.created_at ?? new Date().toISOString()
  };

  // Write the final document carrying the minted asset id.
  const updated = await trpcClient.assets.update.mutate({
    id: asset.id,
    data: JSON.stringify(doc)
  });

  void queryClient.invalidateQueries({ queryKey: [["assets"]] });
  void queryClient.invalidateQueries({ queryKey: [["documents"]] });
  void queryClient.invalidateQueries({ queryKey: [["projects"]] });

  return {
    id: asset.id,
    title,
    doc,
    updatedAt: updated.updated_at ?? asset.updated_at ?? null
  };
};

/** Load a canvas document from the server asset store. */
export const loadServerCanvas = async (
  canvasId: string,
  projectId?: string
): Promise<LoadedCanvas> => {
  const asset = await trpcClient.assets.get.query({ id: canvasId });
  if (
    !asset ||
    (asset.content_type !== CANVAS_MIME_TYPE && !asset.name.endsWith(CANVAS_FILE_SUFFIX))
  ) {
    throw new Error("Canvas document not found");
  }
  const resolvedUrl = await resolveMediaUri(asset.get_url ?? `asset://${asset.id}`);
  if (!resolvedUrl) {
    throw new Error("Could not resolve canvas document URL");
  }
  const sep = resolvedUrl.includes("?") ? "&" : "?";
  const version = asset.updated_at ?? asset.created_at ?? String(Date.now());
  const response = await fetch(`${resolvedUrl}${sep}v=${encodeURIComponent(version)}`);
  if (!response.ok) {
    throw new Error(`Could not load canvas document (${response.status})`);
  }
  const parsed = (await response.json()) as Partial<CanvasDocument>;
  const doc: CanvasDocument = {
    ...emptyDocument(canvasId, projectId),
    ...parsed,
    id: canvasId,
    title: canvasDisplayTitle(parsed.title || asset.name),
    projectId: parsed.projectId ?? asset.project_id ?? projectId,
    updatedAt: asset.updated_at ?? asset.created_at ?? parsed.updatedAt
  };
  return {
    doc,
    serverUpdatedAt: asset.updated_at ?? asset.created_at ?? null
  };
};

/** Save a canvas document back to its server asset. */
export const saveServerCanvas = async (
  doc: CanvasDocument,
  _serverUpdatedAt?: string | null
): Promise<string | null> => {
  const updated = await trpcClient.assets.update.mutate({
    id: doc.id,
    name: canvasFileName(doc.title),
    data: JSON.stringify(doc)
  });
  void queryClient.invalidateQueries({ queryKey: [["assets"]] });
  return updated.updated_at ?? new Date().toISOString();
};
