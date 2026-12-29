/**
 * @nodetool-ai/nodes-utils — shared helpers for every `*-nodes` package.
 *
 * A few small concerns live here so each per-domain package can depend on
 * a single utility crate instead of duplicating these helpers or pulling
 * the entire base-nodes barrel just to access them:
 *
 *   - `platform-tags.ts` — `tagAsServer` / `tagAsHybrid` / `tagAsUniversal`
 *     helpers that stamp `static platforms` on `_NODES` arrays.
 *   - `node-only-modules.ts` — lazy loaders for `node:fs` / `node:path` /
 *     etc. so non-portable code paths don't block module init on
 *     non-Node runtimes.
 *   - `template.ts` — `{{ variable }}` / `{variable}` substitution shared by
 *     the Prompt, Format Text and Agent nodes.
 *   - `base64.ts` — Buffer-free base64 encode/decode usable in Node and the
 *     browser bundle alike.
 *   - `save-target.ts` — the `save_to_workspace` toggle and the numbered
 *     filenames every `Save*File` node shares.
 *   - `cron-schedule.ts` — cron expression validation and next-fire time in an
 *     IANA timezone, shared by the Schedule Trigger node and the scheduler.
 */

export {
  tagAsServer,
  tagAsNode,
  tagAsHybrid,
  tagAsBrowserGpu,
  tagAsUniversal,
  tagAsContentCard
} from "./platform-tags.js";

export {
  loadNodeFsPromises,
  loadNodeFsSync,
  loadNodePath,
  loadNodeOs,
  loadNodeUrl
} from "./node-only-modules.js";

export { renderTemplate, referencedVariables } from "./template.js";
export type { TemplateValue, TemplateVars } from "./template.js";

export { base64ToBytes, bytesToBase64 } from "./base64.js";

export { resolveModelBytes } from "./model-bytes.js";
export type { ModelBytesRefLike } from "./model-bytes.js";

export {
  SAVE_TO_WORKSPACE_TITLE,
  SAVE_TO_WORKSPACE_DESCRIPTION,
  VISIBLE_WHEN_NOT_SAVING_TO_WORKSPACE,
  folderPathOf,
  resolveSaveFolder,
  saveFilename,
  dateName,
  uniqueFilePath,
  resolveSaveTarget,
  assertSaveTargetIsOwn,
  writeSaveTargetFile,
  writeSavedFile,
  writeSavedFileAsset,
  savedMediaRef,
  workspaceFolderOf
} from "./save-target.js";
export type {
  FolderValue,
  SaveFilenameOptions,
  SaveFolderLookup,
  SaveFolderOptions,
  SaveTargetFileOptions,
  SaveTargetOptions,
  SaveWorkspace,
  WriteSavedFileOptions
} from "./save-target.js";

export * from "./file-watch-match.js";

export {
  isProjectRelativePath,
  projectDocumentRef
} from "./project-document.js";
export type { ProjectDocumentContext } from "./project-document.js";

export {
  DEFAULT_CRON_EXPR,
  DEFAULT_CRON_TZ,
  cronExprError,
  cronScheduleError,
  cronTimezoneError,
  nextCronFireMs
} from "./cron-schedule.js";
