/**
 * Moving a document between projects.
 *
 * Membership is one column on the document's own table, so a move is one
 * write per document — there is no join table to keep in step. The write
 * deliberately leaves `updated_at` alone: a project is not content, and
 * bumping the column would break the compare-and-swap save of an editor that
 * has the document open.
 */

import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { readEntityMarker } from "@nodetool-ai/protocol";
import { Asset, saveAssetInProject } from "./asset.js";
import { Game } from "./game.js";
import { getPortableDb } from "./db-runtime.js";
import { applications } from "./schema/applications.js";
import { assets } from "./schema/assets.js";
import { imageDocuments } from "./schema/image-documents.js";
import { jsScripts } from "./schema/js-scripts.js";
import { scripts } from "./schema/scripts.js";
import { storyboards } from "./schema/storyboards.js";
import { timelineSequences } from "./schema/timeline-sequences.js";
import { TimelineSequence } from "./timeline-sequence.js";
import { Storyboard } from "./storyboard.js";
import { Application } from "./application.js";
import { JsScript } from "./js-script.js";
import { ImageDocument } from "./image-document.js";
import { Script } from "./script.js";
import type { ProjectDocumentType } from "./project-summary.js";
import { changingAccess } from "./access-epoch.js";

/**
 * What a project holds: its documents, plus entities — which are assets, not
 * rows in a document table, so they are their own member type rather than a
 * seventh {@link ProjectDocumentType}. Nothing opens an entity as a tab.
 */
export type ProjectMemberType = ProjectDocumentType | "entity";

/**
 * Every table that carries `project_id`. The list is the one
 * {@link moveDocumentToProject} switches over and the one the project overview
 * reads; a new document kind has to arrive in both. `assets` is here for the
 * bulk reassign a deleted project needs — an entity left naming a dead project
 * would vanish from every list, exactly as a stranded document would.
 */
const DOCUMENT_TABLES = [
  storyboards,
  scripts,
  timelineSequences,
  imageDocuments,
  applications,
  jsScripts,
  assets
] as const;

const REFERENCE_KEYS: Readonly<Record<string, ProjectMemberType>> = {
  storyboardId: "storyboard",
  storyboard_id: "storyboard",
  scriptId: "script",
  script_id: "script",
  timelineId: "timeline",
  timeline_id: "timeline",
  sketchId: "sketch",
  sketch_id: "sketch",
  applicationId: "application",
  application_id: "application",
  jsScriptId: "jsscript",
  js_script_id: "jsscript",
  entityId: "entity",
  entity_id: "entity",
  entityIds: "entity",
  entity_ids: "entity",
  assetId: "entity",
  asset_id: "entity",
  assetIds: "entity",
  asset_ids: "entity",
  currentAssetId: "entity",
  current_asset_id: "entity",
  waveformAssetId: "entity",
  waveform_asset_id: "entity",
  thumbnailAssetId: "entity",
  thumbnail_asset_id: "entity",
  referenceAssetId: "entity",
  reference_asset_id: "entity",
  referenceAssetIds: "entity",
  reference_asset_ids: "entity",
  locationId: "entity",
  location_id: "entity",
  styleEntityId: "entity",
  style_entity_id: "entity",
  sourceAssetId: "entity",
  source_asset_id: "entity",
  maskAssetId: "entity",
  mask_asset_id: "entity"
};

function matchesReference(value: unknown, id: string): boolean {
  if (typeof value === "string") {
    return value === id;
  }
  if (Array.isArray(value)) {
    return value.some((item) => matchesReference(item, id));
  }
  return false;
}

function valueIncludesReference(
  value: unknown,
  type: ProjectMemberType,
  id: string
): boolean {
  if (typeof value === "string") {
    return type === "entity" && value === `asset://${id}`;
  }
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => valueIncludesReference(item, type, id));
  }
  for (const [key, child] of Object.entries(value)) {
    if (REFERENCE_KEYS[key] === type && matchesReference(child, id)) {
      return true;
    }
    if (valueIncludesReference(child, type, id)) return true;
  }
  return false;
}

/**
 * Whether another project document names this member. Moves do not rewrite
 * references, so callers must refuse a cross-project move rather than leave a
 * document pointing into a project it no longer owns.
 */
export async function hasProjectDocumentDependents(
  userId: string,
  type: ProjectMemberType,
  id: string
): Promise<boolean> {
  const db = getPortableDb();
  const [boardRows, scriptRows, timelineRows, sketchRows, appRows, jsRows] =
    await Promise.all([
      db
        .select({ document: storyboards.document, timelineId: storyboards.timeline_id })
        .from(storyboards)
        .where(eq(storyboards.user_id, userId)),
      db
        .select({
          document: scripts.document,
          timelineId: scripts.timeline_id,
          storyboardId: scripts.storyboard_id
        })
        .from(scripts)
        .where(eq(scripts.user_id, userId)),
      db
        .select({ document: timelineSequences.document })
        .from(timelineSequences)
        .where(eq(timelineSequences.user_id, userId)),
      db
        .select({
          document: imageDocuments.document,
          thumbnailAssetId: imageDocuments.thumbnail_asset_id
        })
        .from(imageDocuments)
        .where(eq(imageDocuments.user_id, userId)),
      db
        .select({ document: applications.document })
        .from(applications)
        .where(eq(applications.user_id, userId)),
      db
        .select({ document: jsScripts.document })
        .from(jsScripts)
        .where(eq(jsScripts.user_id, userId))
    ]);
  const rows = [
    boardRows,
    scriptRows,
    timelineRows,
    sketchRows,
    appRows,
    jsRows
  ];
  return rows.some((group) =>
    group.some((row) => {
      const values = Object.values(row);
      return values.some((value) => {
        if (typeof value !== "string") return valueIncludesReference(value, type, id);
        try {
          return valueIncludesReference(JSON.parse(value), type, id);
        } catch {
          return value === id;
        }
      });
    })
  );
}

/**
 * Point every document of one project at another — the bulk form of
 * {@link moveDocumentToProject}, used when a project goes away and its
 * documents must land back in the loose bucket rather than keep naming an id
 * that resolves to nothing. Scoped to the owner, and `updated_at` is left alone
 * for the same reason a single move leaves it alone.
 *
 * Returns how many rows moved.
 */
export async function reassignProjectDocuments(
  userId: string,
  fromProjectId: string,
  toProjectId: string
): Promise<number> {
  return changingAccess([{ kind: "project", id: fromProjectId }, { kind: "project", id: toProjectId }], async () => {
    if ((await Game.listByProject(userId, fromProjectId)).length > 0) {
      throw new Error("Moving games requires moving their workspace source");
    }
    const db = getPortableDb();
    let moved = 0;
    // An asset that is a file in the project's folder takes its file along, one
    // asset at a time. A column write would leave the file behind.
    const fileAssets = await db
      .select()
      .from(assets)
      .where(
        and(
          eq(assets.project_id, fromProjectId),
          eq(assets.user_id, userId),
          isNotNull(assets.workspace_path)
        )
      );
    for (const row of fileAssets) {
      await saveAssetInProject(new Asset(row), toProjectId);
      moved += 1;
    }
    // A document that is a file in its project's folder takes the file along,
    // one document at a time.
    const fileKinds = [
      [timelineSequences, TimelineSequence],
      [storyboards, Storyboard],
      [scripts, Script],
      [applications, Application],
      [jsScripts, JsScript],
      [imageDocuments, ImageDocument]
    ] as const;
    for (const [table, model] of fileKinds) {
      const owned = await db
        .select({ id: table.id })
        .from(table)
        .where(
          and(eq(table.project_id, fromProjectId), eq(table.user_id, userId))
        );
      for (const { id } of owned) {
        if (await model.moveToProject(userId, id, toProjectId)) moved += 1;
      }
    }
    for (const table of DOCUMENT_TABLES) {
      if (fileKinds.some(([fileTable]) => fileTable === table)) continue;
      const owned = and(
        eq(table.project_id, fromProjectId),
        eq(table.user_id, userId)
      );
      // Only the id comes back: a moved document would otherwise ship its whole
      // stored text column across just to be counted.
      const rows = await db
        .update(table)
        .set({ project_id: toProjectId })
        .where(table === assets ? and(owned, isNull(assets.workspace_path)) : owned)
        .returning({ id: table.id });
      moved += rows.length;
    }
    return moved;
  });
}

/**
 * Point one document at `projectId`. Pass {@link LOOSE_PROJECT_ID} to move it
 * back out of every project. Returns false when the caller owns no such
 * document, so a wrong id reads as a miss rather than as a silent no-op.
 */
export async function moveDocumentToProject(
  userId: string,
  type: ProjectMemberType,
  documentId: string,
  projectId: string
): Promise<boolean> {
  switch (type) {
    case "entity": {
      // An entity is its asset. Only the assets carrying the marker are
      // entities, and an asset that carries none reads as a miss rather than
      // being quietly filed into a project that would never show it. An asset
      // that is a file in its project folder takes the file along.
      const asset = await Asset.find(userId, documentId);
      if (!asset || !readEntityMarker(asset.metadata)) return false;
      return changingAccess([{ kind: "entity", id: asset.id }], async () => {
        await saveAssetInProject(asset, projectId);
        return true;
      });
    }
    case "storyboard": {
      // A storyboard is a file in its project's folder, which moves with it.
      const row = await Storyboard.getForUser<Storyboard>(userId, documentId);
      if (!row) return false;
      return changingAccess([{ kind: "storyboard", id: row.id }], () =>
        Storyboard.moveToProject(userId, row.id, projectId)
      );
    }
    case "script": {
      // A script is a file in its project's folder, which moves with it.
      const row = await Script.getForUser<Script>(userId, documentId);
      if (!row) return false;
      return changingAccess([{ kind: "script", id: row.id }], () =>
        Script.moveToProject(userId, row.id, projectId)
      );
    }
    case "timeline": {
      // A timeline is a file in its project's folder, which moves with it.
      const row = await TimelineSequence.getForUser<TimelineSequence>(
        userId,
        documentId
      );
      if (!row) return false;
      return TimelineSequence.moveToProject(userId, row.id, projectId);
    }
    case "sketch": {
      // A sketch is a file in its project's folder, which moves with it.
      const row = await ImageDocument.getForUser<ImageDocument>(
        userId,
        documentId
      );
      if (!row) return false;
      return changingAccess([{ kind: "sketch", id: row.id }], () =>
        ImageDocument.moveToProject(userId, row.id, projectId)
      );
    }
    case "application": {
      // An app is a file in its project's folder, which moves with it.
      const row = await Application.getForUser<Application>(userId, documentId);
      if (!row) return false;
      return changingAccess([{ kind: "application", id: row.id }], () =>
        Application.moveToProject(userId, row.id, projectId)
      );
    }
    case "jsscript": {
      // A JS script is a file in its project's folder, which moves with it.
      const row = await JsScript.getForUser<JsScript>(userId, documentId);
      if (!row) return false;
      return changingAccess([{ kind: "jsscript", id: row.id }], () =>
        JsScript.moveToProject(userId, row.id, projectId)
      );
    }
    case "game": {
      return false;
    }
    default: {
      const exhaustive: never = type;
      return exhaustive;
    }
  }
}
