/**
 * The provider sidecar of the native apps (docs/plans/native-apps/sidecar.md):
 * the tier 1 generation commands on the daemon store, served on loopback.
 * The program is `dist/sidecar.mjs`, built by `npm run bundle`.
 */
export {
  AssetFileRefused,
  DEFAULT_PROJECTS_DIR,
  PROJECT_MANIFEST,
  assetFileResolver,
  leavesFolder,
  projectParents,
  type AssetFileOptions
} from "./asset-files.js";
export { NEEDS_SERVER_MESSAGE, TIER1_COMMANDS, Tier1Commands, type Tier1CommandDeps } from "./commands.js";
export {
  COMMAND_DEFAULTS,
  SIDECAR_IDENTITY,
  SIDECAR_WANT,
  generationHost,
  providerResolver,
  startSidecar,
  type Sidecar,
  type SidecarOptions
} from "./composition.js";
export { CONFIG_EXIT_STATUS, MIN_TOKEN_LENGTH, readConfig, type ConfigResult, type SidecarConfig } from "./config.js";
export { DaemonLink, isLinkFailure, type DaemonLinkClient, type DaemonLinkOptions } from "./daemon-link.js";
export { HEALTH_BODY, hasToken, startHost, type HostOptions, type SidecarHost } from "./host.js";
export { STOP_DEADLINE_MS, connectDaemon, main, type MainOverrides, type ProcessLike } from "./main.js";
export { REDACTED, Redactor } from "./redact.js";
export { SidecarSession, jsonSafe } from "./session.js";
export { sidecarStoreOf, type SidecarStoreOptions } from "./store.js";
