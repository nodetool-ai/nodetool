// Required change 8: the pure key helpers of @nodetool-ai/storage, which
// asset-services' file lookup imports. The folder lookup has no reader here.
export { assetKeyCandidates, assetKeyOwner, assetObjectKey, normalizeStorageKey } from "guest-real:@nodetool-ai/storage/storage-keys.js";
export const setAssetFolderPathLookup = () => {};
// The guest's own in-memory adapter, which runtime-core's fake host imports.
export { InMemoryStorageAdapter } from "../../../guest/host/storage.mjs";
