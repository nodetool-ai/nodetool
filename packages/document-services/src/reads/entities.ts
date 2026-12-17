/**
 * Entity reads shared by the read guest and the native daemon's oracle. An
 * entity is an asset of the caller that carries the entity marker, read with
 * `entityFromAsset`, the reader of the server's `getEntity` and
 * `listEntities`. A get reads any asset kind, as `getEntity` does. A list
 * reads the image assets, as `listEntities` does.
 */

import { Asset, entityFromAsset } from "@nodetool-ai/models/reads";
import type { Entity } from "@nodetool-ai/protocol";
import { inIdOrder } from "./scope.js";

/** Image assets read per page while collecting matching entities. */
const ENTITY_ASSET_PAGE_SIZE = 1000;

/** The filters of an entity list. Every one is optional. */
export interface EntityListQuery {
  projectId?: string;
  kind?: string;
  /** The entity carries every one of these tags. */
  tags?: readonly string[];
  limit?: number;
}

/** The caller's entity with this full id or 12-character prefix. Null: no such asset, or no marker. */
export async function getEntity(userId: string, id: string): Promise<Entity | null> {
  const asset = await Asset.find(userId, id);
  return asset ? entityFromAsset(asset) : null;
}

/** The caller's entities with these full ids, in input order. */
export async function getEntities(userId: string, ids: readonly string[]): Promise<Entity[]> {
  const out: Entity[] = [];
  for (const asset of inIdOrder(ids, await Asset.findMany(userId, [...ids]))) {
    const entity = entityFromAsset(asset);
    if (entity) out.push(entity);
  }
  return out;
}

function normalizeEntityLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) {
    return undefined;
  }
  if (!Number.isFinite(limit)) {
    return limit > 0 ? undefined : 0;
  }
  return Math.max(Math.trunc(limit), 0);
}

/** The caller's entities, newest first, of one project or all. */
export async function listEntities(userId: string, query: EntityListQuery): Promise<Entity[]> {
  const maxResults = normalizeEntityLimit(query.limit);
  if (maxResults === 0) return [];
  const matched: Entity[] = [];
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  let startKey: string | undefined;

  for (;;) {
    const paginateOptions: Parameters<typeof Asset.paginate>[1] = {
      contentType: "image",
      projectId: query.projectId,
      limit: ENTITY_ASSET_PAGE_SIZE
    };
    if (startKey) {
      paginateOptions.startKey = startKey;
    }
    const [assets, nextKey] = await Asset.paginate(userId, paginateOptions);
    for (const asset of assets) {
      if (seenIds.has(asset.id)) continue;
      seenIds.add(asset.id);
      const entity = entityFromAsset(asset);
      if (!entity) continue;
      if (query.kind && entity.kind !== query.kind) continue;
      if (query.tags && query.tags.length > 0) {
        const own = entity.tags ?? [];
        if (!query.tags.every((tag) => own.includes(tag))) continue;
      }
      matched.push(entity);
      if (maxResults !== undefined && matched.length >= maxResults) {
        return matched;
      }
    }
    if (!nextKey || seenCursors.has(nextKey)) {
      break;
    }
    seenCursors.add(nextKey);
    startKey = nextKey;
  }
  return matched;
}
