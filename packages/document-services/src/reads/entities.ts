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

/** How many of the caller's image assets a list reads (ENTITY_ASSET_LIMIT of the server). */
const ENTITY_ASSET_LIMIT = 1000;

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

/** The caller's entities, newest first, of one project or all. */
export async function listEntities(userId: string, query: EntityListQuery): Promise<Entity[]> {
  const [assets] = await Asset.paginate(userId, {
    contentType: "image",
    projectId: query.projectId,
    limit: ENTITY_ASSET_LIMIT
  });
  const matched = assets
    .map((asset) => entityFromAsset(asset))
    .filter((entity): entity is Entity => entity !== null)
    .filter((entity) => {
      if (query.kind && entity.kind !== query.kind) return false;
      if (query.tags && query.tags.length > 0) {
        const own = entity.tags ?? [];
        if (!query.tags.every((tag) => own.includes(tag))) return false;
      }
      return true;
    });
  return query.limit !== undefined ? matched.slice(0, Math.max(query.limit, 0)) : matched;
}
