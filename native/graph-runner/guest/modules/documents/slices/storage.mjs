// The key helpers of @nodetool-ai/storage that the asset file lookup imports.
export { assetKeyCandidates, assetKeyOwner, assetObjectKey, normalizeStorageKey } from "guest-real:@nodetool-ai/storage/storage-keys.js";
export const setAssetFolderPathLookup = () => {};
// The write instance stores no asset bytes.
export class FileStorageAdapter {
  constructor() {
    throw new Error("the documents write instance has no asset store");
  }
}
