/**
 * The `projects` capability module — list, search, create, edit, move items
 * into and delete the caller's projects.
 *
 * Reads and edits go through `Project` in `@nodetool-ai/models`, the same
 * model methods the tRPC `projects` router calls. Deletion is different: the
 * full delete also removes stored asset bytes and workspace files and stops
 * live runs, and those live in the server. The host injects that operation as
 * `run.deleteProject`, and a run without it says so.
 *
 * Ownership is the rule the router applies: another user's project reads as
 * missing rather than as forbidden.
 */

import type { ProcessingContext } from "@nodetool-ai/runtime";
import type { ProjectRow } from "@nodetool-ai/protocol/api-schemas/host.js";
import type { Project, ProjectSummary } from "@nodetool-ai/models";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import {
  requireCapabilityMethod,
  resolveCapabilityMethod
} from "./store-port.js";
import { resolveOwnedProjectIdParam } from "./project-scope.js";
import {
  listProjectsSpec,
  searchProjectsSpec,
  getProjectSpec,
  summarizeProjectsSpec,
  createProjectSpec,
  updateProjectSpec,
  moveToProjectSpec,
  deleteProjectSpec,
  MAX_PROJECTS_PER_CALL,
  MOVABLE_PROJECT_ITEM_TYPES
} from "./projects.specs.js";
import { isNonBlankString, isString } from "../utils/type-guards.js";

type ToolError = { error: string };

/** Rows `search_projects` reads before it filters. */
const SEARCH_SCAN_LIMIT = 500;

function userOf(run: CapabilityRun): string | ToolError {
  const userId = (run.context as ProcessingContext).userId;
  if (!userId) return { error: "No user is bound to this session." };
  return userId;
}

const isError = (value: unknown): value is ToolError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as ToolError).error === "string";

function clamp(value: unknown, fallback: number, max: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

function projectIdOf(params: Record<string, unknown>): string | ToolError {
  const id = params["project_id"];
  if (!isNonBlankString(id)) {
    return { error: "project_id is required (use list_projects to find one)." };
  }
  return id.trim();
}

const notFound = (id: string): ToolError => ({
  error: `Project ${id} was not found.`
});

const PERSONAL_KIND = "personal";

function projectRowFields(response: ProjectRow) {
  return {
    id: response.id,
    name: response.name,
    kind: response.kind,
    is_personal: response.isPersonal,
    archived_at: response.archivedAt ?? undefined,
    created_at: response.createdAt,
    updated_at: response.updatedAt
  };
}

function projectFields(project: Project) {
  return projectRowFields(project.toResponse());
}

const listProjects: CapabilityExport = {
  spec: listProjectsSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const listProjectsFn = await requireCapabilityMethod(run, "listProjects");
    const limit = clamp(params["limit"], 50, MAX_PROJECTS_PER_CALL);
    const rows = await listProjectsFn({
      userId,
      query: {
        limit,
        archived: params["archived"] === true
      }
    });
    return { projects: rows.map(projectRowFields) };
  }
};

const searchProjects: CapabilityExport = {
  spec: searchProjectsSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const query = params["query"];
    const words = isString(query)
      ? query.toLowerCase().split(/\s+/).filter((word) => word !== "")
      : [];
    if (words.length === 0) {
      return { error: "query is required (use list_projects to see them all)." };
    }
    const listProjectsFn = await requireCapabilityMethod(run, "listProjects");
    const limit = clamp(params["limit"], 20, MAX_PROJECTS_PER_CALL);
    const active = await listProjectsFn({
      userId,
      query: { limit: SEARCH_SCAN_LIMIT, archived: false }
    });
    const archived =
      params["include_archived"] === false
        ? []
        : await listProjectsFn({
            userId,
            query: { limit: SEARCH_SCAN_LIMIT, archived: true }
          });
    const matches = [...active, ...archived].filter((project) => {
      const haystack = `${project.name} ${project.kind}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
    return { projects: matches.slice(0, limit).map(projectRowFields) };
  }
};

/** Rounds a USD amount to cents, so a sum of float prices reads cleanly. */
const usd = (amount: number): number => Math.round(amount * 100) / 100;

/**
 * A summary without the card art: thumbnails and previews are for the
 * overview's montage, and a run reads a document it needs through its own
 * capability.
 */
function describeContents(summary: ProjectSummary) {
  return {
    documents: summary.documents.map((document) => ({
      type: document.type,
      id: document.ref,
      name: document.name,
      updated_at: document.updatedAt,
      file: document.file?.path ?? undefined,
      status: document.status ?? undefined,
      spend_usd: usd(document.spendUsd),
      unpriced_count: document.unpricedCount
    })),
    documents_partial: summary.documentsPartial,
    entities: summary.entities.map((entity) => ({
      id: entity.id,
      name: entity.name,
      kind: entity.kind
    })),
    spend: {
      total_usd: usd(summary.spend.totalUsd),
      unpriced_count: summary.spend.unpricedCount,
      partial: summary.spend.partial,
      by_category: summary.spend.byCategory.map((row) => ({
        category: row.category,
        usd: usd(row.usd),
        unpriced_count: row.unpricedCount
      }))
    }
  };
}

const getProject: CapabilityExport = {
  spec: getProjectSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const id = projectIdOf(params);
    if (isError(id)) return id;
    if (run.store !== undefined) {
      const getProjectFn = await requireCapabilityMethod(run, "getProject");
      const project = await getProjectFn({ userId, id });
      if (!project) return notFound(id);
      const listEntitiesFn = await resolveCapabilityMethod(run, "listEntities");
      const entities = listEntitiesFn
        ? await listEntitiesFn({ userId, projectId: project.id })
        : [];
      return {
        project: projectRowFields(project),
        documents: [],
        documents_partial: true,
        entities: entities.map((entity) => ({
          id: entity.id,
          name: entity.name,
          kind: entity.kind
        })),
        spend: {
          total_usd: 0,
          unpriced_count: 0,
          partial: true,
          by_category: []
        }
      };
    }
    const { Project, summarizeProject } = await import("@nodetool-ai/models");
    await Project.preparePersonal(userId);
    const project = await Project.findOwned(userId, id);
    if (!project) return notFound(id);
    const summary = await summarizeProject(userId, project.id);
    return { project: projectFields(project), ...describeContents(summary) };
  }
};

const summarizeProjects: CapabilityExport = {
  spec: summarizeProjectsSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    if (run.store !== undefined) {
      return {
        error: "summarize_projects is not available on this store."
      };
    }
    const { Project, summarizeProject } = await import("@nodetool-ai/models");
    await Project.preparePersonal(userId);
    const limit = clamp(params["limit"], 20, MAX_PROJECTS_PER_CALL);
    const rows = await Project.listByUser(userId, limit, false);
    const projects = [];
    // One project at a time: each summary reads every document table and
    // the spend ledger, and a parallel fan-out would hold that many reads open.
    for (const project of rows) {
      const summary = await summarizeProject(userId, project.id);
      const documentsByType: Record<string, number> = {};
      for (const document of summary.documents) {
        documentsByType[document.type] = (documentsByType[document.type] ?? 0) + 1;
      }
      projects.push({
        ...projectFields(project),
        documents_by_type: documentsByType,
        documents_partial: summary.documentsPartial,
        entity_count: summary.entities.length,
        spend_usd: usd(summary.spend.totalUsd),
        unpriced_count: summary.spend.unpricedCount,
        spend_partial: summary.spend.partial
      });
    }
    return { projects };
  }
};

const updateProject: CapabilityExport = {
  spec: updateProjectSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const id = projectIdOf(params);
    if (isError(id)) return id;

    const fields: { name?: string; kind?: string } = {};
    const name = params["name"];
    if (name !== undefined) {
      if (!isString(name) || name.trim() === "" || name.length > 200) {
        return { error: "name must be 1 to 200 characters." };
      }
      fields.name = name;
    }
    const kind = params["kind"];
    if (kind !== undefined) {
      if (!isString(kind) || kind.length > 64) {
        return { error: "kind must be a string of at most 64 characters." };
      }
      fields.kind = kind;
    }
    const archived = params["archived"];
    if (archived !== undefined && typeof archived !== "boolean") {
      return { error: "archived must be true or false." };
    }
    if (Object.keys(fields).length === 0 && archived === undefined) {
      return { error: "Pass at least one of name, kind or archived." };
    }

    const getProjectFn = await requireCapabilityMethod(run, "getProject");
    const updateProjectFn = await requireCapabilityMethod(run, "updateProject");
    const existing = await getProjectFn({ userId, id });
    if (!existing) return notFound(id);
    if (
      fields.kind !== undefined &&
      fields.kind !== existing.kind &&
      (existing.kind === PERSONAL_KIND || fields.kind === PERSONAL_KIND)
    ) {
      return {
        error: `The "${PERSONAL_KIND}" kind is reserved for the Personal project and cannot be set or changed.`
      };
    }

    let updated: ProjectRow | null = existing;
    const archiveFn =
      archived === undefined
        ? null
        : archived === true
          ? run.store !== undefined
            ? run.store.archiveProject ?? null
            : await requireCapabilityMethod(run, "archiveProject")
          : run.store !== undefined
            ? run.store.restoreProject ?? null
            : await requireCapabilityMethod(run, "restoreProject");
    if (archived !== undefined && !archiveFn) {
      return {
        error: "Archiving or restoring projects is not available on this store."
      };
    }
    if (Object.keys(fields).length > 0) {
      updated = await updateProjectFn({
        userId,
        id: existing.id,
        patch: fields
      });
    }
    if (updated && archiveFn) {
      updated = await archiveFn({ userId, id: existing.id });
    }
    if (!updated) return notFound(id);
    return { project: projectRowFields(updated) };
  }
};

const createProject: CapabilityExport = {
  spec: createProjectSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const name = params["name"];
    if (!isString(name) || name.trim() === "" || name.length > 200) {
      return { error: "name must be 1 to 200 characters." };
    }
    const kind = params["kind"] ?? "";
    if (!isString(kind) || kind.length > 64) {
      return { error: "kind must be a string of at most 64 characters." };
    }
    if (kind === PERSONAL_KIND) {
      return {
        error: `The "${PERSONAL_KIND}" kind is reserved for the Personal project.`
      };
    }
    if (run.store !== undefined) {
      const createProjectFn = await requireCapabilityMethod(run, "createProject");
      const created = await createProjectFn({
        userId,
        input: { name: name.trim(), kind }
      });
      return { project: projectRowFields(created) };
    }
    const { Project } = await import("@nodetool-ai/models");
    const project = await Project.insertNew({
      user_id: userId,
      name: name.trim(),
      kind
    });
    if (!project) return { error: "The project could not be created." };
    // The folder is part of the create, as in the projects router: a project
    // whose folder cannot be made is removed again.
    const { ensureProjectFolder } = await import(
      "@nodetool-ai/execution/service"
    );
    try {
      await ensureProjectFolder(project);
    } catch (error) {
      await project.delete();
      return {
        error: `The project folder could not be created: ${error instanceof Error ? error.message : String(error)}`
      };
    }
    return { project: projectFields(project) };
  }
};

type MovableType = (typeof MOVABLE_PROJECT_ITEM_TYPES)[number];

const isMovableType = (value: unknown): value is MovableType =>
  isString(value) &&
  (MOVABLE_PROJECT_ITEM_TYPES as readonly string[]).includes(value);

/**
 * The full id of an item the caller owns, from a full id or a 12-char prefix.
 * Null when the caller owns no such item.
 */
async function ownedItemId(
  userId: string,
  type: Exclude<MovableType, "asset" | "entity">,
  id: string
): Promise<string | null> {
  const models = await import("@nodetool-ai/models");
  const getters: Record<
    typeof type,
    () => Promise<{ id: string; user_id: string } | null>
  > = {
    storyboard: () => models.Storyboard.get(id),
    script: () => models.Script.get(id),
    timeline: () => models.TimelineSequence.get(id),
    sketch: () => models.ImageDocument.get(id),
    application: () => models.Application.get(id),
    jsscript: () => models.JsScript.get(id)
  };
  const row = await getters[type]();
  return row && row.user_id === userId ? row.id : null;
}

const moveToProject: CapabilityExport = {
  spec: moveToProjectSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const named = projectIdOf(params);
    if (isError(named)) return named;
    const type = params["type"];
    if (!isMovableType(type)) {
      return {
        error: `type must be one of ${MOVABLE_PROJECT_ITEM_TYPES.join(", ")}.`
      };
    }
    const rawId = params["id"];
    if (!isNonBlankString(rawId)) return { error: "id is required." };
    const itemId = rawId.trim();

    if (run.store !== undefined) {
      if (
        type === "asset" &&
        run.store.updateAsset !== undefined &&
        run.store.getProject !== undefined
      ) {
        const resolved = await resolveOwnedProjectIdParam(run, {
          project_id: named
        });
        if ("error" in resolved || !resolved.projectId) {
          return "error" in resolved ? resolved : notFound(named);
        }
        try {
          let existingProjectId: string | null | undefined;
          if (run.store.getAsset !== undefined) {
            const existing = await run.store.getAsset({ userId, id: itemId });
            if (!existing) return { error: `Asset ${itemId} was not found.` };
            if (
              existing.project_id !== resolved.projectId &&
              existing.content_type === "folder"
            ) {
              return {
                error:
                  "Folders cannot be moved to another project directly — move their assets instead."
              };
            }
            existingProjectId = existing.project_id;
          }
          const updated = await run.store.updateAsset({
            userId,
            id: itemId,
            projectId: resolved.projectId,
            ...(existingProjectId !== resolved.projectId && {
              parentId: userId
            })
          });
          if (!updated) return { error: `Asset ${itemId} was not found.` };
          return {
            moved: true,
            type,
            id: updated.id,
            project_id: resolved.projectId
          };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error)
          };
        }
      }
      return {
        error: "move_to_project is not available on this store."
      };
    }

    const models = await import("@nodetool-ai/models");
    let target;
    try {
      target =
        named === `personal:${userId}`
          ? await models.Project.ensurePersonal(userId)
          : await models.Project.findOwned(userId, named);
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
    if (!target) return notFound(named);

    try {
      if (type === "asset") {
        const asset = await models.Asset.find(userId, itemId);
        if (!asset) return { error: `Asset ${itemId} was not found.` };
        if (asset.project_id !== target.id) {
          if (asset.content_type === "folder") {
            return {
              error:
                "Folders cannot be moved to another project directly — move their assets instead."
            };
          }
          // Reset folder parent to the destination project's Home root so the
          // moved asset is never left attached to a folder in the old project.
          asset.parent_id = userId;
        }
        await models.saveAssetInProject(asset, target.id);
        return { moved: true, type, id: asset.id, project_id: target.id };
      }
      let fullId = itemId;
      if (type === "entity") {
        const asset = await models.Asset.find(userId, itemId);
        if (!asset) return { error: `Entity ${itemId} was not found.` };
        fullId = asset.id;
      } else {
        const owned = await ownedItemId(userId, type, itemId);
        if (!owned) return { error: `${type} ${itemId} was not found.` };
        fullId = owned;
      }
      if (await models.hasProjectDocumentDependents(userId, type, fullId)) {
        return {
          error:
            "Other documents reference this item, so it cannot move. Copy it into the destination project instead."
        };
      }
      // The assets only this document uses move with it.
      const { moveDocumentWithAssets } = await import(
        "@nodetool-ai/asset-services/move-document-with-assets"
      );
      const { moved, movedAssetIds } = await moveDocumentWithAssets(
        userId,
        type,
        fullId,
        target.id
      );
      if (!moved) return { error: `${type} ${itemId} was not found.` };
      return {
        moved: true,
        type,
        id: fullId,
        project_id: target.id,
        moved_asset_ids: movedAssetIds
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
};

const deleteProject: CapabilityExport = {
  spec: deleteProjectSpec,
  impl: async (run, params) => {
    const userId = userOf(run);
    if (isError(userId)) return userId;
    const named = projectIdOf(params);
    if (isError(named)) return named;
    // The model names projects by the 12-char prefix CodeAct hands it. Resolve
    // the row once, so the guard and the host compare and delete the full id.
    let id: string;
    if (run.store !== undefined) {
      const getProjectFn = await requireCapabilityMethod(run, "getProject");
      const target = await getProjectFn({ userId, id: named });
      if (!target) return notFound(named);
      id = target.id;
    } else {
      const { Project } = await import("@nodetool-ai/models");
      const target = await Project.findOwnedIncludingDeleted(userId, named);
      if (!target) return notFound(named);
      id = target.id;
    }
    // Deleting the run's own project would abort the conversation that asked,
    // before it can report what happened.
    if (isNonBlankString(run.projectId) && run.projectId.trim() === id) {
      return {
        error:
          "This conversation belongs to that project, so it cannot delete it. Delete it from another conversation or from the projects page."
      };
    }
    const deleter = run.deleteProject;
    if (!deleter) {
      return {
        error:
          "Project deletion is not available in this host. Delete the project from the projects page."
      };
    }
    const report = await deleter(userId, id);
    if (report.outcome !== "deleted") {
      return report.outcome === "personal"
        ? { error: "The Personal project cannot be deleted." }
        : notFound(id);
    }
    return { project_id: id, deleted: true, folder: report.folder };
  }
};

/** Every project capability, in declaration order. */
export const PROJECT_CAPABILITIES: readonly CapabilityExport[] = [
  listProjects,
  searchProjects,
  getProject,
  summarizeProjects,
  createProject,
  updateProject,
  moveToProject,
  deleteProject
];

export const module: CapabilityModule = {
  module: "projects",
  exports: PROJECT_CAPABILITIES
};

export {
  listProjects,
  searchProjects,
  getProject,
  summarizeProjects,
  createProject,
  updateProject,
  moveToProject,
  deleteProject
};
