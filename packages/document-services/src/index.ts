/**
 * The model interfaces a graph uses to reach the documents a director approves:
 * storyboards and the entity library.
 *
 * They live here rather than in `session/model-interfaces.ts` so the CLI's
 * local (no-server) runs get the same implementations — a `nodetool debug` run
 * of a graph that recasts a board has to write the same rows the server does,
 * or the harness proves nothing about the server.
 */

import {
  Asset,
  ImageDocument,
  Script,
  Setting,
  Storyboard,
  TimelineSequence,
  entityFromAsset,
  saveAssetInProject
} from "@nodetool-ai/models";
import {
  ENTITY_METADATA_KEY,
  isRecord,
  isString,
  readEntityMarker,
  type Entity,
  type EntityMarker
} from "@nodetool-ai/protocol";
import type {
  AssetRow as HostAssetRow,
  SettingRow as HostSettingRow
} from "@nodetool-ai/protocol/api-schemas/host.js";
import type {
  EntityUpsertArgs,
  ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

/** How many of the caller's image assets a library scan reads. */
const ENTITY_ASSET_LIMIT = 1000;

const norm = (value: string): string => value.trim().toLowerCase();

/**
 * The entity row an upsert writes to: the one a previous run of the same graph
 * made (`source.key`), else the one with the same kind and name in the same
 * project. Null when neither exists and the entity is new.
 *
 * A caller that gives a key never lands on a row carrying a *different* key.
 * Two SKUs of one product share a display name, so name matching would make the
 * second SKU overwrite the first's descriptor, picture and key — and inherit
 * its recast mapping. A row carrying no key of its own is still fair game: that
 * is how an entity a person made by hand becomes the graph's on the first keyed
 * run, instead of gaining a duplicate beside it.
 */
async function findUpsertTarget(args: EntityUpsertArgs): Promise<Asset | null> {
  const [assets] = await Asset.paginate(args.userId, {
    contentType: "image",
    projectId: args.projectId,
    limit: ENTITY_ASSET_LIMIT
  });
  const markers = assets.map(
    (asset) => [asset, readEntityMarker(asset.metadata)] as const
  );
  const key = args.source?.key?.trim();
  if (key) {
    const bySource = markers.find(([, marker]) => marker?.source?.key === key);
    if (bySource) return bySource[0];
  }
  const name = norm(args.name);
  const byName = markers.find(
    ([, marker]) =>
      !!marker &&
      marker.kind === args.kind &&
      norm(marker.name) === name &&
      (!key || !marker.source?.key?.trim())
  );
  return byName?.[0] ?? null;
}

/**
 * Write the marker fields onto an asset's metadata and save it. Optional
 * fields are left alone when the caller did not pass them, so a re-run that
 * only knows the name and descriptor does not wipe a hand-written description.
 */
async function writeEntityMarker(
  asset: Asset,
  args: EntityUpsertArgs
): Promise<Entity> {
  const refusal = Asset.systemEntityRefusal(asset);
  if (refusal) {
    throw new Error(refusal);
  }
  const raw = asset.metadata?.[ENTITY_METADATA_KEY];
  // SAFETY: a stored marker is a JSON object whose keys follow EntityMarker.
  // Unknown keys are kept, and kind, name and descriptor are overwritten below.
  const marker = (isRecord(raw) ? { ...raw } : {}) as Partial<EntityMarker>;
  marker["kind"] = args.kind;
  marker["name"] = args.name;
  marker["descriptor"] = args.descriptor;
  if (args.description !== undefined) marker["description"] = args.description;
  if (args.tags !== undefined) marker["tags"] = args.tags;
  if (args.voiceId !== undefined) {
    if (args.voiceId === null) delete marker["voice_id"];
    else marker["voice_id"] = args.voiceId;
  }
  if (args.source !== undefined) marker["source"] = { ...args.source };
  // A swap points the entity's picture at another asset rather than moving the
  // marker: the id boards and scripts store is the marker asset's, and moving
  // it would leave every one of those references dangling.
  if (args.imageAssetId && args.imageAssetId !== asset.id) {
    marker["reference_asset_id"] = args.imageAssetId;
  } else {
    delete marker["reference_asset_id"];
  }

  asset.metadata = { ...(asset.metadata ?? {}), [ENTITY_METADATA_KEY]: marker };
  if (args.projectId) {
    // Takes the asset's file along when it is a file in its project folder.
    await saveAssetInProject(asset, args.projectId);
  } else {
    await asset.save();
  }

  const entity = entityFromAsset(asset);
  if (!entity) {
    throw new Error(`Entity marker on asset ${asset.id} was not readable`);
  }
  return entity;
}

/** Storyboards, mirroring the script trio: owner-scoped reads, CAS updates. */
export function storyboardModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  | "getStoryboard"
  | "listStoryboards"
  | "findRecastStoryboard"
  | "createStoryboard"
  | "updateStoryboard"
  | "deleteStoryboard"
> {
  return {
    getStoryboard: async ({ userId, id }) => {
      const board = await Storyboard.findById(id);
      if (!board || board.user_id !== userId) return null;
      return board.toResponse();
    },
    listStoryboards: async ({ userId, projectId, limit }) => {
      const boards = projectId
        ? await Storyboard.listByProject(projectId, userId, limit)
        : await Storyboard.listByUser(userId, limit);
      return boards.map((board) => board.toResponse());
    },
    // Scoped, not listed: `listStoryboards` answers with a window of the most
    // recently updated rows, and a catalog batch bigger than that window would
    // stop finding the copies it made and re-render them every pass.
    findRecastStoryboard: async ({
      userId,
      projectId,
      templateId,
      recastKey
    }) => {
      const board = await Storyboard.findRecast({
        userId,
        projectId,
        templateId,
        recastKey
      });
      return board ? board.toResponse() : null;
    },
    createStoryboard: async ({ userId, id, name, projectId, document }) => {
      if (id) {
        const existing = await Storyboard.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Storyboard not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const board = new Storyboard({
        id,
        user_id: userId,
        name: name ?? "Untitled storyboard",
        project_id: projectId ?? "default",
        document: JSON.stringify(document)
      });
      await board.save();
      return board.toResponse();
    },
    updateStoryboard: async ({
      userId,
      id,
      name,
      document,
      timelineId,
      baseUpdatedAt
    }) => {
      const existing = await Storyboard.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof Storyboard.updateFieldsIfUnchanged>[2] =
        {};
      if (name !== undefined) fields.name = name;
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (timelineId !== undefined) fields.timeline_id = timelineId;
      const updated = await Storyboard.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? updated.toResponse() : null;
    },
    deleteStoryboard: async ({ userId, id }) => {
      return Storyboard.deleteOwned(userId, id);
    }
  };
}

/**
 * The entity library. An entity is an image asset carrying a marker, so every
 * read here is an owner-scoped asset read and every write is a metadata write —
 * the same path the `entities` agent capability takes.
 */
export function entityModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  "listEntities" | "getEntity" | "upsertEntity" | "updateEntity" | "deleteEntity"
> {
  return {
    listEntities: async ({
      userId,
      projectId,
      kind,
      tags,
      nameContains,
      limit
    }) => {
      const [assets] = await Asset.paginate(userId, {
        contentType: "image",
        projectId,
        limit: ENTITY_ASSET_LIMIT
      });
      const wanted = nameContains ? norm(nameContains) : "";
      const matched = assets
        .map((asset) => entityFromAsset(asset))
        .filter((entity): entity is Entity => entity !== null)
        .filter((entity) => {
          if (kind && entity.kind !== kind) return false;
          if (wanted && !norm(entity.name).includes(wanted)) return false;
          if (tags && tags.length > 0) {
            const own = entity.tags ?? [];
            if (!tags.every((tag) => own.includes(tag))) return false;
          }
          return true;
        });
      return limit !== undefined
        ? matched.slice(0, Math.max(limit, 0))
        : matched;
    },
    getEntity: async ({ userId, id }) => {
      // An asset owned by someone else reads as missing, and an untagged one is
      // not an entity — the library only sees assets carrying the marker.
      const asset = await Asset.find(userId, id);
      return asset ? entityFromAsset(asset) : null;
    },
    upsertEntity: async (args) => {
      const asset = await Asset.find(args.userId, args.imageAssetId);
      if (!asset) {
        throw new Error(`Asset ${args.imageAssetId} was not found`);
      }
      if (!asset.content_type.startsWith("image/")) {
        throw new Error(
          `${asset.name || asset.id} is a ${asset.content_type} asset; entities are image assets`
        );
      }
      const validatedArgs = { ...args, imageAssetId: asset.id };
      const existing = await findUpsertTarget(validatedArgs);
      if (existing) {
        return {
          entity: await writeEntityMarker(existing, validatedArgs),
          created: false
        };
      }
      return {
        entity: await writeEntityMarker(asset, validatedArgs),
        created: true
      };
    },
    updateEntity: async (args) => {
      const asset = await Asset.find(args.userId, args.id);
      if (!asset) return null;
      const existing = entityFromAsset(asset);
      if (!existing) return null;
      const existingMarker = readEntityMarker(asset.metadata);
      let nextImageAssetId = existingMarker?.reference_asset_id ?? asset.id;
      if (args.imageAssetId !== undefined) {
        const imgAsset = await Asset.find(args.userId, args.imageAssetId);
        if (!imgAsset) {
          throw new Error(`Asset ${args.imageAssetId} was not found`);
        }
        if (!imgAsset.content_type.startsWith("image/")) {
          throw new Error(
            `${imgAsset.name || imgAsset.id} is a ${imgAsset.content_type} asset; entities are image assets`
          );
        }
        nextImageAssetId = imgAsset.id;
      }
      return writeEntityMarker(asset, {
        userId: args.userId,
        projectId: args.projectId ?? existing.project_id,
        kind: args.kind ?? existing.kind,
        name: args.name ?? existing.name,
        descriptor: args.descriptor ?? existing.descriptor,
        imageAssetId: nextImageAssetId,
        description: args.description,
        tags: args.tags,
        voiceId: args.voiceId,
        source: args.source
      });
    },
    deleteEntity: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      if (!asset || !entityFromAsset(asset)) return false;
      const refusal = Asset.systemEntityRefusal(asset);
      if (refusal) {
        throw new Error(refusal);
      }
      const nextMetadata = { ...(asset.metadata ?? {}) };
      delete nextMetadata[ENTITY_METADATA_KEY];
      asset.metadata = nextMetadata;
      await asset.save();
      return true;
    }
  };
}

type SequenceDoc = Parameters<typeof TimelineSequence.fromTimelineSequence>[1];

/** All three groups, for a host installing the whole document surface. */
/**
 * Scripts and timeline sequences, owner-scoped with CAS updates.
 *
 * These live here rather than beside the server session because the CLI
 * installs this module: without them `nodetool debug` cannot run a single
 * `nodetool.script.*` or `nodetool.timeline.*` node, which is most of what the
 * graph-resource fixtures do.
 */
export function scriptModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  | "getTimelineSequence"
  | "listTimelineSequences"
  | "createTimelineSequence"
  | "updateTimelineSequence"
  | "deleteTimelineSequence"
  | "getScript"
  | "listScripts"
  | "createScript"
  | "updateScript"
  | "deleteScript"
> {
  return {
    getTimelineSequence: async ({ userId, id }) => {
      const seq = await TimelineSequence.findById(id);
      if (!seq || seq.user_id !== userId) return null;
      return seq.toTimelineSequence();
    },
    listTimelineSequences: async ({ userId, projectId, limit }) => {
      const sequences = projectId
        ? await TimelineSequence.listByProject(projectId, userId, limit)
        : await TimelineSequence.listByUser(userId, limit);
      return sequences.map((seq) => seq.toTimelineSequence());
    },
    createTimelineSequence: async ({ userId, sequence }) => {
      // SAFETY: the context contract says nodes pass a TimelineSequence
      // document, and fromTimelineSequence reads its fields defensively.
      const seqDoc = sequence as SequenceDoc;
      if (seqDoc && isString(seqDoc.id) && seqDoc.id.length > 0) {
        const existing = await TimelineSequence.findById(seqDoc.id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Timeline sequence not found: ${seqDoc.id}`);
          }
          return existing.toTimelineSequence();
        }
      }
      const seq = TimelineSequence.fromTimelineSequence(userId, seqDoc);
      await seq.save();
      return seq.toTimelineSequence();
    },
    updateTimelineSequence: async ({ userId, id, sequence, baseUpdatedAt }) => {
      const existing = await TimelineSequence.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const next = TimelineSequence.fromTimelineSequence(
        userId,
        // SAFETY: the context contract says nodes pass a TimelineSequence
        // document, and fromTimelineSequence reads its fields defensively.
        sequence as SequenceDoc
      );
      const updated = await TimelineSequence.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt ?? next.updated_at,
        {
          name: next.name,
          fps: next.fps,
          width: next.width,
          height: next.height,
          duration_ms: next.duration_ms,
          document: next.document
        }
      );
      return updated ? updated.toTimelineSequence() : null;
    },
    deleteTimelineSequence: async ({ userId, id }) => {
      return TimelineSequence.deleteOwned(userId, id);
    },
    getScript: async ({ userId, id }) => {
      const script = await Script.findById(id);
      if (!script || script.user_id !== userId) return null;
      return script.toResponse();
    },
    listScripts: async ({ userId, projectId, timelineId, limit }) => {
      const items = projectId
        ? await Script.listByProject(projectId, userId, limit)
        : await Script.listByUser(userId, limit);
      return items
        .filter(
          (script) =>
            timelineId === undefined || script.timeline_id === timelineId
        )
        .map((script) => script.toResponse());
    },
    createScript: async ({ userId, id, name, projectId, document }) => {
      if (id) {
        const existing = await Script.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Script not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const script = new Script({
        id,
        user_id: userId,
        name: name ?? "Untitled script",
        project_id: projectId ?? "default",
        document: JSON.stringify(document)
      });
      await script.save();
      return script.toResponse();
    },
    updateScript: async ({
      userId,
      id,
      name,
      document,
      timelineId,
      storyboardId,
      baseUpdatedAt
    }) => {
      const existing = await Script.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof Script.updateFieldsIfUnchanged>[2] = {};
      if (name !== undefined) fields.name = name;
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (timelineId !== undefined) fields.timeline_id = timelineId;
      if (storyboardId !== undefined) fields.storyboard_id = storyboardId;
      const updated = await Script.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? updated.toResponse() : null;
    },
    deleteScript: async ({ userId, id }) => {
      return Script.deleteOwned(userId, id);
    }
  };
}

function toHostAssetRow(asset: Asset): HostAssetRow {
  const row: HostAssetRow = {
    id: asset.id,
    user_id: asset.user_id,
    workflow_id: asset.workflow_id ?? null,
    parent_id: asset.parent_id ?? null,
    name: asset.name,
    content_type: asset.content_type,
    size: asset.size ?? null,
    metadata: isRecord(asset.metadata) ? asset.metadata : null,
    sketch_document_id: asset.sketch_document_id ?? null,
    created_at: asset.created_at,
    duration: asset.duration ?? null,
    node_id: asset.node_id ?? null,
    job_id: asset.job_id ?? null,
    project_id: asset.project_id ?? "default"
  };
  if (asset.updated_at) row.updated_at = asset.updated_at;
  if (asset.timeline_id !== undefined) row.timeline_id = asset.timeline_id;
  if (asset.favorite !== undefined) row.favorite = Boolean(asset.favorite);
  if (asset.workspace_path) row.workspace_path = asset.workspace_path;
  return row;
}

export function hostDbModelInterfaces(): Pick<
  ProcessingContextModelInterfaces,
  "getAsset" | "listAssets" | "listSettings"
> {
  return {
    getAsset: async ({ userId, id }) => {
      const asset = await Asset.find(userId, id);
      return asset ? toHostAssetRow(asset) : null;
    },
    listAssets: async ({ userId, projectId, query, cursor }) => {
      const paginateOptions: Parameters<typeof Asset.paginate>[1] = {
        parentId: query?.parent_id,
        contentType: query?.content_type,
        workflowId: query?.workflow_id,
        jobId: query?.job_id,
        limit: query?.page_size ?? 10000,
        startKey: cursor ?? undefined
      };
      if (projectId && projectId !== "default") {
        paginateOptions.projectId = projectId;
      }
      const [items, nextCursor] = await Asset.paginate(userId, paginateOptions);
      return {
        rows: items.map(toHostAssetRow),
        next: nextCursor || null
      };
    },
    listSettings: async ({ userId, keys }) => {
      const rows = await Setting.listForUser(userId);
      const wanted = keys ? new Set(keys) : null;
      return rows
        .filter((setting) => !wanted || wanted.has(setting.key))
        .map(
          (setting): HostSettingRow => ({
            key: setting.key,
            value: setting.value,
            description: setting.description ?? "",
            updated_at: setting.updated_at ?? null
          })
        );
    }
  };
}

export function documentModelInterfaces(): ProcessingContextModelInterfaces {
  return {
    getImageDocument: async ({ userId, id }) => {
      const doc = await ImageDocument.findById(id);
      if (!doc || doc.user_id !== userId) return null;
      return doc.toResponse();
    },
    listImageDocuments: async ({ userId, projectId, limit }) => {
      const docs = projectId
        ? await ImageDocument.listByProject(projectId, userId, limit)
        : await ImageDocument.listByUser(userId, limit);
      return docs.map((doc) => doc.toResponse());
    },
    createImageDocument: async ({
      userId,
      id,
      name,
      projectId,
      width,
      height,
      backgroundColor,
      document
    }) => {
      if (id) {
        const existing = await ImageDocument.findById(id);
        if (existing) {
          if (existing.user_id !== userId) {
            throw new Error(`Image document not found: ${id}`);
          }
          return existing.toResponse();
        }
      }
      const doc = new ImageDocument({
        id,
        user_id: userId,
        project_id: projectId ?? "default",
        name,
        width,
        height,
        background_color: backgroundColor ?? "#ffffff",
        document: JSON.stringify(document)
      });
      await doc.save();
      return doc.toResponse();
    },
    updateImageDocument: async ({
      userId,
      id,
      name,
      width,
      height,
      backgroundColor,
      document,
      thumbnailAssetId,
      baseUpdatedAt
    }) => {
      const existing = await ImageDocument.findById(id);
      if (!existing || existing.user_id !== userId) return null;
      const fields: Parameters<typeof ImageDocument.updateFieldsIfUnchanged>[2] =
        {};
      if (name !== undefined) fields.name = name;
      if (width !== undefined) fields.width = width;
      if (height !== undefined) fields.height = height;
      if (backgroundColor !== undefined) {
        fields.background_color = backgroundColor;
      }
      if (document !== undefined) fields.document = JSON.stringify(document);
      if (thumbnailAssetId !== undefined) {
        fields.thumbnail_asset_id = thumbnailAssetId;
      }
      const updated = await ImageDocument.updateFieldsIfUnchanged(
        id,
        baseUpdatedAt ?? existing.updated_at,
        fields
      );
      return updated ? updated.toResponse() : null;
    },
    deleteImageDocument: async ({ userId, id }) => {
      return ImageDocument.deleteOwned(userId, id);
    },
    ...scriptModelInterfaces(),
    ...storyboardModelInterfaces(),
    ...entityModelInterfaces(),
    ...hostDbModelInterfaces()
  };
}
