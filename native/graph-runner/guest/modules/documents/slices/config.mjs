// The part of @nodetool-ai/config that the write instance uses. Project
// folders are local, and the instance makes no managed folder.
export { redactPrivateKeys } from "../../../../../../packages/config/dist/trace-redaction.js";
export { managedWorkspaceKey } from "../../../../../../packages/config/dist/paths.js";

const write = (level, name, message, fields) =>
  globalThis.__host?.log?.(level, `${name}: ${message}${fields ? ` ${JSON.stringify(fields)}` : ""}`);

export function createLogger(name) {
  return {
    debug: () => {},
    info: (message, fields) => write("info", name, message, fields),
    warn: (message, fields) => write("warn", name, message, fields),
    error: (message, fields) => write("error", name, message, fields),
    child: () => createLogger(name)
  };
}
export const workspaceStorageKind = () => "local";
export const getManagedWorkspaceDir = () => {
  throw new Error("the documents write instance makes no managed folder");
};
export const getDefaultAssetsPath = () => {
  throw new Error("the documents write instance has no asset store");
};
// The settings module (S7): the setting catalog and the host-setting rule.
export { settingCatalog, settingDefinition } from "../../../../../../packages/config/dist/setting-catalog.js";
export { isServerEnvOnlySetting } from "../../../../../../packages/config/dist/host-settings.js";
export { isCloudProfileEnv } from "../../../../../../packages/config/dist/server-credentials.js";
