/**
 * Move a document into another project together with the assets it uses.
 *
 * `moveDocumentToProject` moves the document row and its file. The assets the
 * document references stay in the old project, so the destination's asset
 * list misses them. This moves each referenced asset of the old project that
 * no other document or asset there references. An asset still used in the old
 * project stays where it is, so that document keeps it.
 */
import {
  Application,
  Asset,
  ImageDocument,
  JsScript,
  Script,
  Storyboard,
  TimelineSequence,
  Workflow,
  moveDocumentToProject,
  type ProjectMemberType
} from "@nodetool-ai/models";
import { readEntityMarker } from "@nodetool-ai/protocol";
import { findAssetReferences, type DocumentJson } from "./asset-references.js";
import { resolveAssetBackend } from "./backend/resolver.js";

/** A row limit above any project's document count, for the list queries. */
const ALL_ROWS = 1_000_000;

interface DocumentSnapshot {
  readonly projectId: string | null;
  readonly referenced: ReadonlySet<string>;
}

function parseDocument(text: string | null | undefined): DocumentJson {
  if (!text) return null;
  try {
    // SAFETY: JSON.parse returns JSON.
    return JSON.parse(text) as DocumentJson;
  } catch {
    return null;
  }
}

function snapshotOf(
  row: { user_id: string; project_id?: string | null; document?: string | null } | null,
  userId: string,
  extraIds: readonly (string | null | undefined)[] = []
): DocumentSnapshot | null {
  if (!row || row.user_id !== userId) return null;
  const referenced = findAssetReferences(parseDocument(row.document));
  for (const id of extraIds) {
    if (id) referenced.add(id);
  }
  return { projectId: row.project_id ?? null, referenced };
}

/** The document's project and the asset ids it references, before it moves. */
async function snapshotDocument(
  userId: string,
  type: ProjectMemberType,
  id: string
): Promise<DocumentSnapshot | null> {
  switch (type) {
    case "storyboard":
      return snapshotOf(await Storyboard.findById(id), userId);
    case "script":
      return snapshotOf(await Script.findById(id), userId);
    case "timeline":
      return snapshotOf(await TimelineSequence.findById(id), userId);
    case "sketch": {
      const row = await ImageDocument.findById(id);
      return snapshotOf(row, userId, [row?.thumbnail_asset_id]);
    }
    case "application":
      return snapshotOf(await Application.findById(id), userId);
    case "jsscript":
      return snapshotOf(await JsScript.findById(id), userId);
    case "entity":
    case "game":
      return null;
  }
}

/**
 * Every asset id that a document or an asset of `projectId` references.
 * Asset metadata counts, since an entity names its reference images there.
 */
async function referencesInProject(
  userId: string,
  projectId: string
): Promise<Set<string>> {
  const [boards, scriptRows, timelines, sketches, apps, jsRows, workflows, assetRows] =
    await Promise.all([
      Storyboard.listByProject(projectId, userId, ALL_ROWS),
      Script.listByProject(projectId, userId, ALL_ROWS),
      TimelineSequence.listByProject(projectId, userId, ALL_ROWS),
      ImageDocument.listByProject(projectId, userId, ALL_ROWS),
      Application.listByProject(projectId, userId, ALL_ROWS),
      JsScript.listByProject(projectId, userId, ALL_ROWS),
      Workflow.listForProjects(userId, [projectId]),
      Asset.listByProject(userId, projectId)
    ]);
  const found = new Set<string>();
  for (const row of [...boards, ...scriptRows, ...timelines, ...apps, ...jsRows]) {
    for (const id of findAssetReferences(parseDocument(row.document))) found.add(id);
  }
  for (const row of sketches) {
    for (const id of findAssetReferences(parseDocument(row.document))) found.add(id);
    if (row.thumbnail_asset_id) found.add(row.thumbnail_asset_id);
  }
  for (const row of workflows) {
    // SAFETY: graph, app_doc, settings, thumbnail and thumbnail_url are JSON-serializable workflow fields.
    const workflowJson = JSON.parse(
      JSON.stringify({
        graph: row.graph ?? null,
        app_doc: row.app_doc ?? null,
        settings: row.settings ?? null,
        thumbnail: row.thumbnail ?? null,
        thumbnail_url: row.thumbnail_url ?? null
      })
    ) as DocumentJson;
    for (const id of findAssetReferences(workflowJson)) found.add(id);
  }
  for (const row of assetRows) {
    if (!row.metadata) continue;
    // SAFETY: metadata is a JSON column, so it round-trips as JSON.
    const metadata = JSON.parse(JSON.stringify(row.metadata)) as DocumentJson;
    for (const id of findAssetReferences(metadata)) {
      if (id !== row.id) found.add(id);
    }
  }
  return found;
}

export interface MoveDocumentWithAssetsResult {
  /** False when the caller owns no such document. */
  readonly moved: boolean;
  /** The ids of the assets that moved with the document. */
  readonly movedAssetIds: readonly string[];
}

/**
 * Move one document to `projectId`, as `moveDocumentToProject` does, and then
 * move the assets of its old project that only this document used through the
 * active `AssetBackend.moveToProject`.
 *
 * Throws what `moveDocumentToProject` and `AssetBackend.moveToProject` throw.
 * An asset that fails to move stops the rest, and the document stays moved.
 */
export async function moveDocumentWithAssets(
  userId: string,
  type: ProjectMemberType,
  id: string,
  projectId: string
): Promise<MoveDocumentWithAssetsResult> {
  if (type === "entity") {
    const backend = resolveAssetBackend(userId);
    const asset = await backend.get({ userId, id });
    if (!asset || !readEntityMarker(asset.metadata)) {
      return { moved: false, movedAssetIds: [] };
    }
    await backend.moveToProject({ userId, assetId: asset.id, projectId });
    return { moved: true, movedAssetIds: [] };
  }
  const before = await snapshotDocument(userId, type, id);
  const moved = await moveDocumentToProject(userId, type, id, projectId);
  const fromProjectId = before?.projectId ?? null;
  if (!moved || !before || !fromProjectId || fromProjectId === projectId) {
    return { moved, movedAssetIds: [] };
  }
  const candidates = [...before.referenced];
  if (candidates.length === 0) return { moved, movedAssetIds: [] };
  const stillUsed = await referencesInProject(userId, fromProjectId);
  const backend = resolveAssetBackend(userId);
  const movedAssetIds: string[] = [];
  for (let start = 0; start < candidates.length; start += 900) {
    const rows = await backend.getMany({
      userId,
      ids: candidates.slice(start, start + 900)
    });
    for (const asset of rows) {
      if (asset.project_id !== fromProjectId || stillUsed.has(asset.id)) continue;
      await backend.moveToProject({
        userId,
        assetId: asset.id,
        projectId
      });
      movedAssetIds.push(asset.id);
    }
  }
  return { moved, movedAssetIds };
}
