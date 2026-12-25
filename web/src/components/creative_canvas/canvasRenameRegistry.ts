/**
 * canvasRenameRegistry
 *
 * Connects workspace tab and document-list renames to a mounted
 * `CanvasDocumentHost`. Renaming an open canvas asset directly through
 * `AssetStore.update` advances the server `updated_at` behind the editor's
 * back, causing the next autosave to hit a false optimistic-concurrency
 * conflict. Each open host registers its serialized rename handler here on
 * mount and clears it on unmount.
 */

export type CanvasRenameHandler = (nextTitle: string) => Promise<void>;

const renamers = new Map<string, CanvasRenameHandler>();

/**
 * Register (or clear, with `null`) the rename handler for one canvas id.
 * Passing `owner` when clearing removes the entry only while it is still the
 * registered handler so an unmounting host never removes a newer one.
 */
export function registerCanvasRenamer(
  canvasId: string,
  handler: CanvasRenameHandler | null,
  owner?: CanvasRenameHandler
): void {
  if (handler) {
    renamers.set(canvasId, handler);
  } else if (!owner || renamers.get(canvasId) === owner) {
    renamers.delete(canvasId);
  }
}

/** Whether an open canvas host is registered for `canvasId`. */
export function hasCanvasRenamer(canvasId: string): boolean {
  return renamers.has(canvasId);
}

/**
 * Route a rename through the mounted canvas host if one is open. Returns
 * `true` when handled by an open host, or `false` when no host is mounted so
 * the caller can persist the rename directly.
 */
export async function renameOpenCanvas(
  canvasId: string,
  nextTitle: string
): Promise<boolean> {
  const handler = renamers.get(canvasId);
  if (!handler) {
    return false;
  }
  await handler(nextTitle);
  return true;
}
