// The media probes of asset-services, which a document save never runs.
export const probeAssetDurationSeconds = async () => null;
export const storeAssetThumbnail = async () => null;
export const storeAssetWithThumbnail = async () => {
  throw new Error("the documents write instance stores no asset");
};
export const getAssetAdapter = () => {
  throw new Error("the documents write instance has no asset store");
};
