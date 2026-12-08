/**
 * Asset reads shared by the tRPC router and the read guest. They answer model
 * rows: the response adds storage URLs, file state and the proxy state, which
 * are the host's. A project that lists by directory reads its folder, not
 * rows, so that listing stays with the host.
 */

import { Asset, answeredProjectId } from "@nodetool-ai/models/reads";
import { isFullResourceId } from "@nodetool-ai/protocol";
import type { ListInput } from "@nodetool-ai/protocol/api-schemas/assets.js";
import { inIdOrder, underPersonal } from "./scope.js";
import { isAssetSharedWithUser } from "./shared-assets.js";

/**
 * Another user's asset that a document shared with the caller shows. Full
 * generated ids only: a short prefix would resolve across every user's
 * library, and the document match reads full ids out of the stored row.
 */
async function findSharedAsset(userId: string, id: string): Promise<Asset | null> {
  if (!isFullResourceId(id)) return null;
  const asset = await Asset.get<Asset>(id);
  if (!asset || asset.id !== id) return null;
  return (await isAssetSharedWithUser(userId, asset)) ? asset : null;
}

/** Whether `asset` is in `projectId`, by its stored or its answered project. */
function inProject(asset: Asset, projectId: string): boolean {
  return (
    asset.project_id === projectId ||
    answeredProjectId(asset.user_id, asset.project_id) === projectId
  );
}

/**
 * One asset the caller may read: their own, by full id or 12-character
 * prefix, or one a document shared with them shows. With `projectId`, an
 * asset of another project reads as missing.
 */
export async function getAsset(
  userId: string,
  id: string,
  options: { projectId?: string } = {}
): Promise<Asset | null> {
  const asset = (await Asset.find(userId, id)) ?? (await findSharedAsset(userId, id));
  if (!asset) return null;
  if (options.projectId !== undefined && !inProject(asset, options.projectId)) return null;
  return underPersonal(asset);
}

/** The assets with these full ids that the caller may read. */
export async function getAssets(
  userId: string,
  ids: readonly string[]
): Promise<Asset[]> {
  const own = await Asset.findMany(userId, [...ids]);
  const found = new Set(own.map((asset) => asset.id));
  const rest = [...new Set(ids)].filter((id) => !found.has(id) && isFullResourceId(id));
  const shared: Asset[] = [];
  for (const asset of await Asset.getMany<Asset>(rest)) {
    if (await isAssetSharedWithUser(userId, asset)) shared.push(asset);
  }
  return inIdOrder(ids, [...own, ...shared]).map(underPersonal);
}

/**
 * One page of the caller's asset rows. With no filter at all the page is the
 * home folder.
 */
export async function listAssets(
  userId: string,
  input: ListInput
): Promise<{ assets: Asset[]; next: string | null }> {
  const effectiveParentId =
    input.parent_id === undefined &&
    !input.content_type &&
    !input.workflow_id &&
    !input.node_id &&
    !input.job_id &&
    !input.timeline_id &&
    !input.favorite &&
    input.project_id === undefined
      ? userId
      : input.parent_id;
  const options: Parameters<typeof Asset.paginate>[1] = {
    parentId: effectiveParentId,
    contentType: input.content_type,
    workflowId: input.workflow_id,
    nodeId: input.node_id,
    jobId: input.job_id,
    timelineId: input.timeline_id,
    favorite: input.favorite,
    startKey: input.cursor,
    limit: input.page_size
  };
  if (input.project_id !== undefined) options.projectId = input.project_id;
  const [assets, cursor] = await Asset.paginate(userId, options);
  return { assets: assets.map(underPersonal), next: cursor || null };
}
