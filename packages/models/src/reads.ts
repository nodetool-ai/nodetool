/**
 * Read-only models entry point (`@nodetool-ai/models/reads`).
 *
 * Exports the read-only SQLite opener and the read-side domain models used by
 * `@nodetool-ai/document-services/reads/*` and the native reads guest without
 * pulling in PostgreSQL, database migrations, `Secret`, or `@nodetool-ai/game-runtime`.
 */

export {
  closeDb,
  getDatabase,
  getDbType,
  getPortableDb,
  initReadOnlyDb
} from "./db-sqlite.js";
export type { DatabaseConnection, DbDialect } from "./db-sqlite.js";

export { AmbiguousResourceIdError } from "@nodetool-ai/models-core";

export { Asset } from "./asset.js";
export type { AssetInsert, AssetRow } from "./asset.js";

export { entityFromAsset } from "./entity.js";

export {
  answeredProjectId,
  isLooseProjectId,
  personalProjectId,
  projectScopeCondition
} from "./project-scope.js";

export {
  DocumentCollaborator,
  DocumentShare,
  SHARED_DOCUMENT_TYPES,
  isSharedDocumentType
} from "./document-sharing.js";
export type { SharedDocumentType } from "./document-sharing.js";

export { ImageDocument } from "./image-document.js";
export type { ImageDocumentData, ImageDocumentResponse } from "./image-document.js";

export { JsScript } from "./js-script.js";
export type { JsScriptResponse } from "./js-script.js";

export { Script, countScriptLines, emptyScriptDocument } from "./script.js";
export type {
  ScriptCaptionWord,
  ScriptDocument,
  ScriptLine,
  ScriptResponse,
  ScriptSection,
  ScriptSetup,
  ScriptSpeaker,
  ScriptTake,
  VoiceBinding as ScriptVoiceBinding
} from "./script.js";

export { Storyboard, emptyStoryboardDocument } from "./storyboard.js";
export type {
  StoryboardDocument,
  StoryboardResponse,
  StoryboardSummary
} from "./storyboard.js";

export { TimelineSequence, timelineDocumentDurationMs } from "./timeline-sequence.js";
export type { TimelineDocument } from "./timeline-sequence.js";

export { Workflow } from "./workflow.js";
export type { AccessLevel, WorkflowGraph, WorkflowSummary } from "./workflow.js";

export {
  WorkflowCollaborator,
  isCollaboratorRole
} from "./workflow-collaborator.js";
export type { CollaboratorRole } from "./workflow-collaborator.js";

export { WorkflowShare } from "./workflow-share.js";
export type { ShareOptions, ShareRole } from "./workflow-share.js";

export {
  Project,
  LOOSE_PROJECT_ID,
  PERSONAL_PROJECT_KIND,
  PERSONAL_PROJECT_NAME
} from "./project.js";
export type { ProjectResponse } from "./project.js";

export {
  Message,
  COMPACTION_EVENT_TYPE,
  compactionMessageContent,
  isCompactionMessage,
  turnContextText
} from "./message.js";
export type { MessageFork, TurnContextSection } from "./message.js";

export { Thread } from "./thread.js";
export type { ThreadKind } from "./thread.js";

export { Job } from "./job.js";
export type { JobStatus } from "./job.js";

export { Application } from "./application.js";
export type {
  ApplicationCapabilities,
  ApplicationReleaseResponse,
  ApplicationResponse,
  ApplicationVersionResponse,
  PinnedWorkflow
} from "./application.js";

export { DocumentRefs } from "./document-refs.js";
export type {
  DocumentRefScopeValue,
  DocumentRefSetFiles,
  DocumentRefSetRow
} from "./document-refs.js";

export { ImageDocumentVersion } from "./image-document-version.js";
export type { ImageDocumentSaveType } from "./image-document-version.js";

export { JsScriptVersion } from "./js-script-version.js";
export type { JsScriptSaveType } from "./js-script-version.js";

export { TimelineSequenceVersion } from "./timeline-sequence-version.js";
export type { TimelineSequenceSaveType } from "./timeline-sequence-version.js";

export { WorkflowVersion } from "./workflow-version.js";
