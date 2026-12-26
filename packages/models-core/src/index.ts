export { SQLITE_CORE_BASELINE_SQL, JOB_TRACE_MARKER_DDL, ASSET_FAVORITE_DDL, ASSET_WORKSPACE_PATH_DDL, ASSET_CONTENT_HASH_DDL, ASSET_REVISION_DDL, WORKFLOW_FILE_PATH_DDL, WORKFLOW_FILE_HASH_DDL, WORKFLOW_FILE_ERROR_DDL, WORKFLOW_LAST_WRITER_DDL, WORKFLOW_SCHEMA_VERSION_DDL, WORKFLOW_REVISION_DDL } from "./sqlite-baseline.js";
export { workflows } from "./schema/workflows.js";
export { assets } from "./schema/assets.js";
export { jobs } from "./schema/jobs.js";
export { secrets } from "./schema/secrets.js";

export {
  AmbiguousResourceIdError,
  resolveResourceId,
  type Repository,
  type ResourceDocument,
  type ResourceKind
} from "./repository.js";
export { workflows as postgresWorkflows } from "./schema-pg/workflows.js";
export { assets as postgresAssets } from "./schema-pg/assets.js";
export { jobs as postgresJobs } from "./schema-pg/jobs.js";
export { secrets as postgresSecrets } from "./schema-pg/secrets.js";
export {
  createDaemonRepository,
  RepositoryConflictError,
  RepositoryNotFoundError,
  RepositoryValidationError,
  type DaemonRepositoryClient,
  type DaemonRepositoryOptions
} from "./daemon-repository.js";
