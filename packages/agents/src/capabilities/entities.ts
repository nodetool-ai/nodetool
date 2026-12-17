/**
 * The `entities` capability module — the ingredients library, headlessly.
 *
 * An entity is an ordinary image asset carrying a marker under
 * `metadata.nodetool_entity`: the kind, the name, and the descriptor that gets
 * pasted into every prompt naming it. That is what holds a character or a look
 * steady from shot to shot.
 *
 * The browser reads the library through `ui_entity_list` / `ui_entity_apply`,
 * which need an open app. These six answer the same questions with no
 * browser: list, read one, season a prompt, tag an asset as an entity,
 * edit one (its fields, or the picture it shows), and untag one. The injection rule itself is `injectEntities` in
 * `@nodetool-ai/protocol`, shared with the browser tool and the Director node,
 * so a prompt seasoned here and one seasoned in the editor come out the same.
 */

import {
  ENTITY_KINDS,
  ENTITY_METADATA_KEY,
  readEntityMarker,
  type Entity,
  type EntityKind,
  type ImageRef
} from "@nodetool-ai/protocol";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import { requireCapabilityMethod } from "./store-port.js";
import {
  applyEntitiesSpec,
  getEntitySpec,
  listEntitiesSpec,
  DEFAULT_LIMIT,
  MAX_LIMIT
} from "./entities.specs.js";
import {
  createEntitySpec,
  deleteEntitySpec,
  updateEntitySpec
} from "./entities.specs.js";
import { userIdOf } from "../tools/mcp-tool-support.js";
import { isRecord, isString } from "../utils/type-guards.js";
import { DEFAULT_PROJECT_ID, resolveProjectId } from "./project-scope.js";

export { ENTITY_KINDS, ENTITY_METADATA_KEY };

/**
 * The marker field naming the image an entity shows, when it is not the marker
 * asset's own bytes. Swapping the picture writes this rather than moving the
 * marker, so the entity id — which boards and scripts store — never moves.
 */
export const REFERENCE_ASSET_KEY = "reference_asset_id";

type ToolError = { error: string };

const stringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : undefined;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif"
};

/**
 * Pure reader of an entity's marker from an asset row, matching
 * `@nodetool-ai/models`'s `entityFromAsset` without coupling to Drizzle.
 */
export function entityFromAsset(asset: {
  id: string;
  content_type: string;
  metadata?: Record<string, unknown> | null;
  created_at?: string;
  project_id?: string;
}): Entity | null {
  const marker = readEntityMarker(asset.metadata);
  if (!marker) return null;

  const { reference_asset_id: swapped, thumbnail, ...fields } = marker;
  const ext = MIME_TO_EXT[asset.content_type] ?? "png";
  const referenceImage: ImageRef =
    swapped && swapped !== asset.id
      ? { type: "image", asset_id: swapped, uri: `asset://${swapped}` }
      : thumbnail
        ? { type: "image", uri: thumbnail }
        : {
            type: "image",
            asset_id: asset.id,
            uri: `asset://${asset.id}.${ext}`
          };
  const entity: Entity = {
    ...fields,
    type: "entity",
    id: asset.id,
    project_id: asset.project_id || DEFAULT_PROJECT_ID,
    reference_images: [referenceImage]
  };
  if (asset.created_at) {
    entity.created_at = asset.created_at;
  }
  return entity;
}

/** Optional filters pushed into `listEntities` when loading the library. */
export interface LoadEntitiesFilter {
  projectId?: string;
  kind?: EntityKind;
  tags?: string[];
  nameContains?: string;
  limit?: number;
}

/**
 * Every entity in the caller's library, or only those matching `filter`.
 * The library is shared across projects on purpose — an entity is reusable,
 * and seasoning a prompt must find one wherever it was made — so nothing here
 * filters unless a caller asks.
 */
export async function loadEntities(
  run: CapabilityRun,
  filter?: string | LoadEntitiesFilter
): Promise<Entity[] | ToolError> {
  const userId = userIdOf(run.context);
  if (!userId) return { error: "No user is bound to this session." };
  const listEntitiesFn = await requireCapabilityMethod(run, "listEntities");
  const normalized: LoadEntitiesFilter =
    typeof filter === "string" ? { projectId: filter } : (filter ?? {});
  const listArgs: Parameters<typeof listEntitiesFn>[0] = { userId };
  if (normalized.projectId !== undefined) {
    listArgs.projectId = normalized.projectId;
  }
  if (normalized.kind !== undefined) {
    listArgs.kind = normalized.kind;
  }
  if (normalized.tags !== undefined) {
    listArgs.tags = normalized.tags;
  }
  if (normalized.nameContains !== undefined) {
    listArgs.nameContains = normalized.nameContains;
  }
  if (normalized.limit !== undefined) {
    listArgs.limit = normalized.limit;
  }
  return listEntitiesFn(listArgs);
}

const isError = (value: unknown): value is ToolError =>
  isRecord(value) && isString((value as ToolError).error);

/** The summary shape `list_entities` returns, one row per entity. */
const entityRow = (entity: Entity) => ({
  id: entity.id,
  asset_id: entity.id,
  name: entity.name,
  kind: entity.kind,
  descriptor: entity.descriptor,
  project_id: entity.project_id ?? DEFAULT_PROJECT_ID
});

const listEntities: CapabilityExport = {
  spec: listEntitiesSpec,
  impl: async (run, params) => {
    const scoped = params["project_id"];
    if (scoped !== undefined && !isString(scoped)) {
      return { error: "project_id must be a string." };
    }
    const requested = Number(params["limit"] ?? DEFAULT_LIMIT);
    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 1), MAX_LIMIT)
      : DEFAULT_LIMIT;
    const kind = isString(params["kind"]) ? params["kind"].trim() : "";
    const query = isString(params["query"])
      ? params["query"].trim().toLowerCase()
      : "";
    if (kind && !ENTITY_KINDS.has(kind)) {
      return { entities: [], count: 0, total: 0 };
    }

    const filter: LoadEntitiesFilter = {};
    if (isString(scoped) && scoped.trim() !== "") {
      filter.projectId = scoped.trim();
    }
    if (kind) {
      filter.kind = kind as EntityKind;
    }

    const entities = await loadEntities(run, filter);
    if (isError(entities)) return entities;

    const matched = entities.filter((entity) => {
      if (kind && entity.kind !== kind) return false;
      if (!query) return true;
      return (
        entity.name.toLowerCase().includes(query) ||
        entity.descriptor.toLowerCase().includes(query)
      );
    });
    return {
      entities: matched.slice(0, limit).map(entityRow),
      count: Math.min(matched.length, limit),
      total: matched.length
    };
  }
};

const getEntity: CapabilityExport = {
  spec: getEntitySpec,
  impl: async (run, params) => {
    const entityId = params["entity_id"];
    if (!isString(entityId) || entityId.trim() === "") {
      return { error: "entity_id is required (use list_entities to find one)." };
    }
    const userId = userIdOf(run.context);
    if (!userId) return { error: "No user is bound to this session." };

    const getEntityFn = await requireCapabilityMethod(run, "getEntity");
    const entity = await getEntityFn({ userId, id: entityId.trim() });
    if (!entity) {
      return { error: `Entity ${entityId} was not found.` };
    }
    return { entity };
  }
};

const applyEntities: CapabilityExport = {
  spec: applyEntitiesSpec,
  impl: async (run, params) => {
    const text = params["text"];
    if (!isString(text)) {
      return { error: "text is required and must be a string." };
    }
    const entityIds = stringArray(params["entity_ids"]);

    const { injectEntities } = await import("@nodetool-ai/protocol");
    let entities: Entity[];
    let resolvedIds: string[] | undefined;
    const missing: string[] = [];

    if (entityIds && entityIds.length > 0) {
      const userId = userIdOf(run.context);
      if (!userId) return { error: "No user is bound to this session." };
      const getEntityFn = await requireCapabilityMethod(run, "getEntity");
      const uniqueIds = [...new Set(entityIds.map((id) => id.trim()))];
      const fetched = await Promise.all(
        uniqueIds.map(async (id) => ({
          requestedId: id,
          entity: id ? await getEntityFn({ userId, id }) : null
        }))
      );
      const byRequested = new Map<string, Entity | null>(
        fetched.map((entry) => [entry.requestedId, entry.entity])
      );
      const seenEntityIds = new Set<string>();
      entities = [];
      resolvedIds = [];
      for (const rawId of entityIds) {
        const trimmed = rawId.trim();
        const found = byRequested.get(trimmed) ?? null;
        if (!found) {
          missing.push(rawId);
          continue;
        }
        if (!seenEntityIds.has(found.id)) {
          seenEntityIds.add(found.id);
          entities.push(found);
          resolvedIds.push(found.id);
        }
      }
    } else {
      const loaded = await loadEntities(run);
      if (isError(loaded)) return loaded;
      entities = loaded;
    }

    const injection = injectEntities(text, entities, resolvedIds);
    const result: Record<string, unknown> = {
      prompt: injection.prompt,
      referenceAssetIds: injection.referenceAssetIds,
      applied: injection.applied.map(entityRow)
    };
    // Named ids that resolve to nothing are the one failure a caller cannot
    // see from the prompt alone: the text comes back unseasoned and looks fine.
    if (missing.length > 0) {
      result.missing_entity_ids = missing;
    }
    return result;
  }
};

/**
 * Copy the optional marker fields present in params into the marker object,
 * validating each. A present-and-null optional clears the field, matching the
 * web library's marker shape (`EntityMarker` in `useEntities.ts`). Returns the
 * first problem found, or null; bumps `touched` once per applied field.
 */
const applyOptionalMarkerFields = (
  marker: Record<string, unknown>,
  params: Record<string, unknown>,
  touched: { value: number }
): string | null => {
  const description = params["description"];
  if (description !== undefined) {
    if (!isString(description)) return "description must be a string.";
    marker["description"] = description;
    touched.value += 1;
  }
  const voiceId = params["voice_id"];
  if (voiceId !== undefined) {
    if (!isString(voiceId) && voiceId !== null) {
      return "voice_id must be a string or null.";
    }
    if (voiceId === null) delete marker["voice_id"];
    else marker["voice_id"] = voiceId;
    touched.value += 1;
  }
  const tags = params["tags"];
  if (tags !== undefined) {
    if (tags === null) delete marker["tags"];
    else {
      if (!Array.isArray(tags)) {
        return "tags must be an array of strings or null.";
      }
      const cleaned = stringArray(tags);
      if (!cleaned || cleaned.length !== tags.length) {
        return "tags must be an array of strings or null.";
      }
      marker["tags"] = cleaned;
    }
    touched.value += 1;
  }
  const lora = params["lora"];
  if (lora !== undefined) {
    if (lora === null) delete marker["lora"];
    else {
      if (!isRecord(lora)) {
        return "lora must be an object ({url?, asset_id?, scale?}) or null.";
      }
      marker["lora"] = lora;
    }
    touched.value += 1;
  }
  const palette = params["palette"];
  if (palette !== undefined) {
    if (palette === null) delete marker["palette"];
    else {
      if (!Array.isArray(palette)) {
        return "palette must be an array of {name?, hex} swatches or null.";
      }
      marker["palette"] = palette;
    }
    touched.value += 1;
  }
  return null;
};

const requireKindNameDescriptor = (
  params: Record<string, unknown>
): { kind: string; name: string; descriptor: string } | ToolError => {
  const kind = params["kind"];
  if (!isString(kind) || !ENTITY_KINDS.has(kind)) {
    return {
      error: `kind must be one of: ${[...ENTITY_KINDS].join(", ")}.`
    };
  }
  for (const field of ["name", "descriptor"] as const) {
    const value = params[field];
    if (!isString(value) || value.trim() === "") {
      return { error: `${field} is required and must be a non-empty string.` };
    }
  }
  return {
    kind,
    name: params["name"] as string,
    descriptor: params["descriptor"] as string
  };
};

/**
 * The project a write puts the entity in, or null to leave it where it is.
 *
 * A create always lands somewhere: the project the call named, else the one
 * the run is bound to, else the loose bucket — the same rule every other
 * document creation follows, so an entity made inside a project's agent panel
 * shows up in that project without anyone saying so. An update only moves the
 * entity when the call names a project.
 */
const projectForWrite = (
  run: CapabilityRun,
  params: Record<string, unknown>,
  creating: boolean
): string | null | ToolError => {
  const named = params["project_id"];
  if (named !== undefined && !isString(named)) {
    return { error: "project_id must be a string." };
  }
  if (isString(named) && named.trim() !== "") return named.trim();
  return creating ? resolveProjectId(run, {}) : null;
};

const createEntity: CapabilityExport = {
  spec: createEntitySpec,
  impl: async (run, params) => {
    const fields = requireKindNameDescriptor(params);
    if ("error" in fields) return fields;
    const project = projectForWrite(run, params, true);
    if (isError(project)) return project;

    const assetId = params["asset_id"];
    if (!isString(assetId) || assetId.trim() === "") {
      return { error: "asset_id is required (the id of an image asset)." };
    }
    const userId = userIdOf(run.context);
    if (!userId) return { error: "No user is bound to this session." };
    const getEntityFn = await requireCapabilityMethod(run, "getEntity");
    if (await getEntityFn({ userId, id: assetId.trim() })) {
      return {
        error: "That asset is already an entity — use update_entity to change it."
      };
    }
    const marker: Record<string, unknown> = {};
    const problem = applyOptionalMarkerFields(marker, params, { value: 0 });
    if (problem) return { error: problem };
    const upsertEntityFn = await requireCapabilityMethod(run, "upsertEntity");
    try {
      const result = await upsertEntityFn({
        userId,
        projectId: project ?? undefined,
        kind: fields.kind as EntityKind,
        name: fields.name,
        descriptor: fields.descriptor,
        imageAssetId: assetId.trim(),
        ...(isString(marker["description"]) && {
          description: marker["description"]
        }),
        ...(params["tags"] !== undefined && {
          tags: params["tags"] === null ? [] : (marker["tags"] as string[])
        }),
        ...(params["voice_id"] !== undefined && {
          voiceId: params["voice_id"] as string | null
        }),
        ...(params["lora"] !== undefined && {
          lora:
            params["lora"] === null
              ? null
              : (marker["lora"] as Entity["lora"])
        }),
        ...(params["palette"] !== undefined && {
          palette:
            params["palette"] === null
              ? null
              : (marker["palette"] as Entity["palette"])
        })
      });
      return {
        entity: result.entity,
        entity_id: result.entity.id,
        id: result.entity.id
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
};

/**
 * The asset a swap points the entity's picture at: it must be the caller's and
 * must be an image. Returns the error to hand back, or null when it is usable.
 */
const referenceAssetProblem = async (
  run: CapabilityRun,
  assetId: string
): Promise<string | null> => {
  const userId = userIdOf(run.context);
  if (!userId) return "No user is bound to this session.";
  const getAssetFn = await requireCapabilityMethod(run, "getAsset");
  const asset = await getAssetFn({ userId, id: assetId });
  if (!asset) {
    return `Asset ${assetId} was not found.`;
  }
  if (!asset.content_type.startsWith("image/")) {
    return `${asset.name || asset.id} is a ${asset.content_type} asset; entities are image assets. Generate or upload an image first.`;
  }
  return null;
};

const updateEntity: CapabilityExport = {
  spec: updateEntitySpec,
  impl: async (run, params) => {
    const entityId = params["entity_id"];
    if (!isString(entityId) || entityId.trim() === "") {
      return { error: "entity_id is required (use list_entities to find one)." };
    }

    const project = projectForWrite(run, params, false);
    if (isError(project)) return project;

    // A swap changes which picture the entity shows, never which asset carries
    // the marker: boards and scripts store the entity id, and moving it would
    // leave every one of those references pointing at nothing. Accept
    // `reference_asset_id` as an alias for `asset_id` so callers following the
    // entity metadata shape succeed without a second round-trip.
    const rawAssetId =
      params["asset_id"] !== undefined
        ? params["asset_id"]
        : params["reference_asset_id"];
    let swapTo: string | null | undefined;
    if (rawAssetId !== undefined) {
      if (rawAssetId === null) {
        swapTo = null;
      } else if (!isString(rawAssetId) || rawAssetId.trim() === "") {
        return {
          error:
            "asset_id must be a non-empty string, or null to go back to the entity's own image."
        };
      } else {
        swapTo = rawAssetId.trim();
        if (swapTo !== entityId.trim()) {
          const problem = await referenceAssetProblem(run, swapTo);
          if (problem) return { error: problem };
        }
      }
    }

    const userId = userIdOf(run.context);
    if (!userId) return { error: "No user is bound to this session." };
    const getEntityFn = await requireCapabilityMethod(run, "getEntity");
    const existing = await getEntityFn({ userId, id: entityId.trim() });
    if (!existing) {
      return {
        error: `Asset ${entityId} is not an entity — use create_entity to tag it.`
      };
    }

    const marker: Record<string, unknown> = {};
    const touched = { value: project === null ? 0 : 1 };
    let problem: string | null = null;
    let nextImageAssetId: string | undefined;
    if (swapTo !== undefined) {
      nextImageAssetId = swapTo === null ? entityId.trim() : swapTo;
      touched.value += 1;
    }
    const kind = params["kind"];
    if (kind !== undefined) {
      if (!isString(kind) || !ENTITY_KINDS.has(kind)) {
        problem = `kind must be one of: ${[...ENTITY_KINDS].join(", ")}.`;
      } else {
        marker["kind"] = kind;
        touched.value += 1;
      }
    }
    for (const field of ["name", "descriptor", "description"] as const) {
      const value = params[field];
      if (value === undefined) continue;
      if (
        !isString(value) ||
        (field !== "description" && value.trim() === "")
      ) {
        problem =
          problem ??
          `${field} must be${field === "description" ? " a string" : " a non-empty string"}.`;
        break;
      }
      marker[field] = value;
      touched.value += 1;
    }
    if (problem) return { error: problem };
    problem = applyOptionalMarkerFields(marker, params, touched);
    if (problem) return { error: problem };
    if (touched.value === 0) {
      return {
        error:
          "Nothing to update — pass at least one field to change (kind, " +
          "name, descriptor, description, voice_id, tags, lora, palette, " +
          "project_id, asset_id)."
      };
    }
    const updateEntityFn = await requireCapabilityMethod(run, "updateEntity");
    try {
      const updated = await updateEntityFn({
        userId,
        id: entityId.trim(),
        ...(project !== null && { projectId: project }),
        ...(isString(marker["kind"]) && { kind: marker["kind"] as EntityKind }),
        ...(isString(marker["name"]) && { name: marker["name"] }),
        ...(isString(marker["descriptor"]) && {
          descriptor: marker["descriptor"]
        }),
        ...(isString(marker["description"]) && {
          description: marker["description"]
        }),
        ...(params["voice_id"] !== undefined && {
          voiceId: params["voice_id"] as string | null
        }),
        ...(params["tags"] !== undefined && {
          tags: params["tags"] === null ? [] : (marker["tags"] as string[])
        }),
        ...(params["lora"] !== undefined && {
          lora:
            params["lora"] === null
              ? null
              : (marker["lora"] as Entity["lora"])
        }),
        ...(params["palette"] !== undefined && {
          palette:
            params["palette"] === null
              ? null
              : (marker["palette"] as Entity["palette"])
        }),
        ...(nextImageAssetId !== undefined && {
          imageAssetId: nextImageAssetId
        })
      });
      if (!updated) {
        return {
          error: `Asset ${entityId} is not an entity — use create_entity to tag it.`
        };
      }
      return { entity: updated, entity_id: updated.id, id: updated.id };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
};


const deleteEntity: CapabilityExport = {
  spec: deleteEntitySpec,
  impl: async (run, params) => {
    const entityId = params["entity_id"];
    if (!isString(entityId) || entityId.trim() === "") {
      return { error: "entity_id is required (use list_entities to find one)." };
    }
    const userId = userIdOf(run.context);
    if (!userId) return { error: "No user is bound to this session." };

    const deleteEntityFn = await requireCapabilityMethod(run, "deleteEntity");
    try {
      const deleted = await deleteEntityFn({ userId, id: entityId.trim() });
      if (!deleted) {
        return { error: `Entity ${entityId} was not found.` };
      }
      return { ok: true, entity_id: entityId.trim(), asset_id: entityId.trim() };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
};

/** Every entity capability, in declaration order. */
export const ENTITY_CAPABILITIES: readonly CapabilityExport[] = [
  listEntities,
  getEntity,
  applyEntities,
  createEntity,
  updateEntity,
  deleteEntity
];

export const module: CapabilityModule = {
  module: "entities",
  exports: ENTITY_CAPABILITIES
};

export {
  listEntities,
  getEntity,
  applyEntities,
  createEntity,
  updateEntity,
  deleteEntity
};
