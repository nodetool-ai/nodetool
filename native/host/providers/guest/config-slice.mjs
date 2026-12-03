// `@nodetool-ai/config` in the provider guest: the names bundled modules
// import, from their own source files, without the package index. The index
// loads the setting catalog and every runtime helper. A name missing here
// fails the bundle build.
export { IS_NODE, getNodeBuiltinSync, importHidden, importNodeBuiltin, safeProcessEnv } from "../../../../packages/config/src/node-import.ts";
export { createLogger, setLogHook } from "../../../../packages/config/src/logging.ts";
export { createTraceTextRedactor, redactTraceText } from "../../../../packages/config/src/trace-redaction.ts";
export { getByteLimitEnv } from "../../../../packages/config/src/byte-limits.ts";
export { getDefaultAssetsPath, getHfHubCacheDir, getLlamaCppCacheDir, getNodetoolDataDir } from "../../../../packages/config/src/paths.ts";
export { importOptionalModule } from "../../../../packages/config/src/optional-modules.ts";
export { isCreditModelAllowed } from "../../../../packages/config/src/credit-policy.ts";
export { mayUseServerCredential, registerUserCredentialKey } from "../../../../packages/config/src/server-credentials.ts";
export { loadPackageAssetJson } from "../../../../packages/config/src/package-assets.ts";
export { readPackageMedia } from "../../../../packages/config/src/package-media.ts";
export { SHIPPED_SANDBOX_PACKS_BUNDLE_DIR, SHIPPED_SANDBOX_PACKS_SOURCE_DIR } from "../../../../packages/config/src/package-asset-registry.ts";
export { SIGNED_URL_TTL } from "../../../../packages/config/src/storage-config.ts";
export { ACESTEP_MODELS_REPO, aceStepModelFile, aceStepModelStatus } from "../../../../packages/config/src/acestep-models.ts";

// Local runtimes the guest never starts.
const absent = (name) => () => {
  throw new Error(`${name} is not available in the provider guest`);
};
export const SD_CPP_RELEASE_TAG = "";
export const aceServerPath = absent("aceServerPath");
export const runtimeLocations = absent("runtimeLocations");
export const sdCppInstallStatus = absent("sdCppInstallStatus");
export const sdServerPath = absent("sdServerPath");
export const readWan2GPCatalog = absent("readWan2GPCatalog");
export const runWan2GPHelper = absent("runWan2GPHelper");
export const setWan2GPCatalogStatus = absent("setWan2GPCatalogStatus");
export const wan2gpCatalogKey = absent("wan2gpCatalogKey");
export const wan2gpInstallStatus = absent("wan2gpInstallStatus");
export const wan2gpSourceIdentity = absent("wan2gpSourceIdentity");
export const writeWan2GPCatalog = absent("writeWan2GPCatalog");
