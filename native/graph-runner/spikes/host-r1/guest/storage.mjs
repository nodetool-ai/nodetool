// Required change 8: the pure key helpers of @nodetool-ai/storage, which
// asset-services' file lookup imports. The folder lookup has no reader here.
export { assetKeyCandidates, assetKeyOwner, assetObjectKey, normalizeStorageKey } from "guest-real:@nodetool-ai/storage/storage-keys.js";
export const setAssetFolderPathLookup = () => {};
