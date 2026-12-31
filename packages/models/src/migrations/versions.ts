/**
 * All migration version definitions.
 *
 * Port of Python's `nodetool.migrations.versions/` directory.
 * Each migration is defined as an object with async up/down functions
 * instead of separate Python module files.
 */

import { randomUUID } from "node:crypto";
import {
  JOB_TRACE_MARKER_DDL,
  ASSET_FAVORITE_DDL,
  ASSET_WORKSPACE_PATH_DDL,
  ASSET_CONTENT_HASH_DDL,
  ASSET_REVISION_DDL,
  WORKFLOW_FILE_PATH_DDL,
  WORKFLOW_FILE_HASH_DDL,
  WORKFLOW_FILE_ERROR_DDL,
  WORKFLOW_LAST_WRITER_DDL,
  WORKFLOW_SCHEMA_VERSION_DDL,
  WORKFLOW_REVISION_DDL
} from "@nodetool-ai/models-core";
import { RUN_TRACES_DDL, applyRunTraceRls } from "./run-traces.js";

import {
  liftLegacyAppDoc,
  type ApplicationDocument
} from "@nodetool-ai/app-runtime";

import { SQLiteMigrationAdapter, type MigrationDBAdapter } from "./db-adapter.js";
import { applySqliteBaseline, SQLITE_BASELINE_VERSION } from "./sqlite-baseline.js";

export interface MigrationDef {
  version: string;
  name: string;
  createsTables: string[];
  modifiesTables: string[];
  up: (db: MigrationDBAdapter) => Promise<void>;
  down: (db: MigrationDBAdapter) => Promise<void>;
}

const newRowId = (): string => randomUUID().replace(/-/g, "");

/**
 * The capability summary an `application_versions` row carries, derived from
 * the document's bindings. Duplicated from `deriveCapabilities` in
 * `application.ts` on purpose: a migration must keep writing the shape it was
 * written against even after the model layer moves on.
 */
const capabilitiesOf = (document: ApplicationDocument): string => {
  const workflows = new Map<string, { workflowId: string; version?: number }>();
  for (const operation of document.operations) {
    workflows.set(
      `${operation.workflowId}@${operation.workflowVersion ?? ""}`,
      {
        workflowId: operation.workflowId,
        version: operation.workflowVersion
      }
    );
  }
  const resources = new Map<string, Set<string>>();
  for (const binding of document.resources) {
    const seen = resources.get(binding.kind) ?? new Set<string>();
    for (const op of binding.operations) seen.add(op);
    resources.set(binding.kind, seen);
  }
  return JSON.stringify({
    workflows: [...workflows.values()],
    resources: [...resources.entries()].map(([kind, ops]) => ({
      kind,
      operations: [...ops]
    }))
  });
};

/** The workflows an application's stored document binds. */
const boundWorkflowIds = (rawDocument: unknown): string[] => {
  let value: unknown = rawDocument;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (typeof value !== "object" || value === null) return [];
  // SAFETY: `value` is a non-null object (guarded on the line above). The
  // assertion only declares `operations` optional and `unknown`, which holds of
  // any object, and the value read is re-checked with `Array.isArray` below.
  const operations = (value as { operations?: unknown }).operations;
  if (!Array.isArray(operations)) return [];
  return operations
    .map((op) =>
      typeof op === "object" && op !== null
        ? (op as { workflowId?: unknown }).workflowId
        : undefined
    )
    .filter((id): id is string => typeof id === "string" && id.length > 0);
};

/** Tables whose `document` column models keep as serialized JSON text. */
const DOUBLE_ENCODED_DOCUMENT_TABLES = [
  "storyboards",
  "scripts",
  "timeline_sequences",
  "timeline_sequence_versions",
  "image_documents",
  "image_document_versions",
  "js_scripts",
  "js_script_versions",
  "applications",
  "application_versions"
];

/**
 * DDL for `nodetool_error_traces`, valid on both dialects. The migration below
 * runs it; `initTestDb` applies it synchronously through
 * {@link POST_BASELINE_TABLE_DDL}, because the frozen SQLite baseline predates
 * the table.
 */
const ERROR_TRACES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_error_traces (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT,
    fingerprint TEXT NOT NULL,
    source TEXT NOT NULL,
    severity TEXT NOT NULL,
    error_type TEXT,
    message TEXT NOT NULL,
    stack TEXT,
    context TEXT,
    app_version TEXT,
    platform TEXT,
    origin TEXT NOT NULL,
    synced_at TEXT,
    created_at TEXT NOT NULL
  )`,
  // Serves the per-user listing, export and erasure.
  `CREATE INDEX IF NOT EXISTS idx_error_trace_user_created
    ON nodetool_error_traces (user_id, created_at)`,
  // Serves "every occurrence of this error".
  `CREATE INDEX IF NOT EXISTS idx_error_trace_fingerprint
    ON nodetool_error_traces (fingerprint, created_at)`,
  // Serves the retention sweep and the oldest-first sync scan.
  `CREATE INDEX IF NOT EXISTS idx_error_trace_created
    ON nodetool_error_traces (created_at)`
];

/**
 * DDL for `nodetool_bug_reports`, valid on both dialects. Applied by its
 * migration, and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}.
 */
const BUG_REPORTS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_bug_reports (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    steps TEXT,
    expected TEXT,
    body TEXT NOT NULL,
    bundle_key TEXT,
    bundle_size INTEGER,
    created_at TEXT NOT NULL
  )`,
  // Serves the per-user listing, export and erasure.
  `CREATE INDEX IF NOT EXISTS idx_bug_report_user_created
    ON nodetool_bug_reports (user_id, created_at)`,
  // Serves triage, newest first across all reporters.
  `CREATE INDEX IF NOT EXISTS idx_bug_report_created
    ON nodetool_bug_reports (created_at)`
];

/**
 * DDL for the anonymous product-analytics tables, valid on both dialects.
 * Applied by their migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}. See schema/analytics.ts.
 */
const ANALYTICS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_analytics_events (
    id TEXT PRIMARY KEY NOT NULL,
    schema_version INTEGER NOT NULL,
    event TEXT NOT NULL,
    client_type TEXT NOT NULL,
    anonymous_id TEXT,
    session_id TEXT,
    event_hour TEXT NOT NULL,
    app_version TEXT NOT NULL,
    platform TEXT NOT NULL,
    properties TEXT NOT NULL,
    received_day TEXT NOT NULL
  )`,
  // Serves the 30-day retention sweep.
  `CREATE INDEX IF NOT EXISTS idx_analytics_event_received_day
    ON nodetool_analytics_events (received_day)`,
  `CREATE INDEX IF NOT EXISTS idx_analytics_event_name_hour
    ON nodetool_analytics_events (event, event_hour)`,
  `CREATE TABLE IF NOT EXISTS nodetool_analytics_daily (
    id TEXT PRIMARY KEY NOT NULL,
    day TEXT NOT NULL,
    event TEXT NOT NULL,
    client_type TEXT NOT NULL,
    platform TEXT NOT NULL,
    app_version TEXT NOT NULL,
    properties TEXT NOT NULL,
    count INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_analytics_daily_day_event
    ON nodetool_analytics_daily (day, event)`
];

/**
 * DDL for the document sharing tables, valid on both dialects. Applied by
 * their migration, and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}.
 * See schema/document-sharing.ts.
 */
const DOCUMENT_SHARING_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_document_collaborators (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer',
    invited_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dcol_document_user
    ON nodetool_document_collaborators (document_type, document_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_dcol_user_id
    ON nodetool_document_collaborators (user_id)`,
  `CREATE TABLE IF NOT EXISTS nodetool_document_shares (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    token TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dshare_token
    ON nodetool_document_shares (token)`,
  `CREATE INDEX IF NOT EXISTS idx_dshare_document
    ON nodetool_document_shares (document_type, document_id)`
];

/** Option columns of grants and links. See schema/document-sharing.ts. */
const SHARING_OPTION_COLUMNS: ReadonlyArray<{
  table: string;
  column: string;
  ddl: string;
}> = [
  ...[
    "nodetool_document_collaborators",
    "nodetool_workflow_collaborators",
    "nodetool_document_shares",
    "nodetool_workflow_shares"
  ].flatMap((table) =>
    ["allow_history", "allow_download", "allow_duplicate"].map((column) => ({
      table,
      column,
      ddl: `ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`
    }))
  ),
  ...["nodetool_document_collaborators", "nodetool_workflow_collaborators"].map(
    (table) => ({
      table,
      column: "share_id",
      ddl: `ALTER TABLE ${table} ADD COLUMN share_id TEXT`
    })
  ),
  ...["nodetool_document_shares", "nodetool_workflow_shares"].flatMap(
    (table) =>
      ["disabled_at", "owner_notice"].map((column) => ({
        table,
        column,
        ddl: `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`
      }))
  )
];

/**
 * Grant indexes once a person can hold an invitation and a grant per link,
 * and the one-active-link-per-role index (P4). The link index needs the
 * duplicate active links disabled first; see the migration.
 */
const SHARING_GRANT_INDEX_DDL: readonly string[] = [
  "DROP INDEX IF EXISTS idx_dcol_document_user",
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dcol_document_user_invitation
    ON nodetool_document_collaborators (document_type, document_id, user_id)
    WHERE share_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dcol_document_user_share
    ON nodetool_document_collaborators (document_type, document_id, user_id, share_id)
    WHERE share_id IS NOT NULL`,
  "DROP INDEX IF EXISTS idx_wcol_workflow_user",
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wcol_workflow_user_invitation
    ON nodetool_workflow_collaborators (workflow_id, user_id)
    WHERE share_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wcol_workflow_user_share
    ON nodetool_workflow_collaborators (workflow_id, user_id, share_id)
    WHERE share_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dshare_active_role
    ON nodetool_document_shares (document_type, document_id, role)
    WHERE disabled_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wshare_active_role
    ON nodetool_workflow_shares (workflow_id, role)
    WHERE disabled_at IS NULL`
];

/**
 * The results of saves that named a mutation id. Applied by its migration,
 * and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}. See
 * schema/document-mutations.ts.
 */
const DOCUMENT_MUTATIONS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS document_mutations (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    mutation_id TEXT NOT NULL,
    result_updated_at TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    stripped_json TEXT NOT NULL,
    left_file_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_document_mutations_entry
    ON document_mutations (kind, document_id, mutation_id)`,
  `CREATE INDEX IF NOT EXISTS idx_document_mutations_created
    ON document_mutations (created_at)`
];

/**
 * The role limits an owner's demotion or removal leaves on a person. Applied
 * by its migration, and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}.
 * See schema/document-sharing.ts.
 */
const SHARE_ROLE_LIMITS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_share_role_limits (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT,
    set_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_srlimit_document_user
    ON nodetool_share_role_limits (document_type, document_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_srlimit_user_id
    ON nodetool_share_role_limits (user_id)`
];

/** DDL for the reference set tables. See schema/document-refs.ts. */
const DOCUMENT_REFS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_document_refs (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    version_id TEXT NOT NULL DEFAULT '',
    file TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_drefs_entry
    ON nodetool_document_refs (document_type, document_id, version_id, scope, file)`,
  `CREATE INDEX IF NOT EXISTS idx_drefs_file
    ON nodetool_document_refs (file)`,
  `CREATE TABLE IF NOT EXISTS nodetool_document_ref_sets (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    version_id TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL,
    written_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dref_sets_entry
    ON nodetool_document_ref_sets (document_type, document_id, version_id)`,
  `CREATE TABLE IF NOT EXISTS nodetool_document_admitted_files (
    id TEXT PRIMARY KEY NOT NULL,
    document_type TEXT NOT NULL,
    document_id TEXT NOT NULL,
    file TEXT NOT NULL,
    admitted_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_dadmitted_entry
    ON nodetool_document_admitted_files (document_type, document_id, file)`
];

/**
 * Idempotent DDL for tables created by migrations newer than the frozen
 * SQLite baseline, in migration order. Only `initTestDb` reads it: the
 * in-memory test database is built synchronously from the baseline and would
 * otherwise lack these tables. Real databases get them from the migrations.
 */
const APP_INSTANCES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_instances (
    id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL,
    application_id TEXT REFERENCES applications(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, name TEXT NOT NULL, version INTEGER,
    snapshot TEXT NOT NULL, variables TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_app_instance_owner_source ON app_instances(user_id,source_id)",
  "CREATE INDEX IF NOT EXISTS idx_app_instance_application ON app_instances(application_id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_app_instance_default ON app_instances(user_id,source_id) WHERE is_default = 1"
];
const APP_RUN_INDEX_DDL: readonly string[] = [
  "CREATE INDEX IF NOT EXISTS idx_application_invocation_app ON application_invocations(application_id)",
  "CREATE INDEX IF NOT EXISTS idx_application_invocation_created ON application_invocations(created_at)",
  "CREATE INDEX IF NOT EXISTS idx_application_invocation_invocation ON application_invocations(invocation_id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_application_invocation_app_invocation ON application_invocations(application_id,invocation_id)",
  "CREATE INDEX IF NOT EXISTS idx_app_run_instance_created ON application_invocations(instance_id,created_at)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_app_run_idempotency ON application_invocations(user_id,instance_id,operation_id,invocation_id)"
];
const APP_RUN_TRIGGER_SQLITE_DDL = `CREATE TRIGGER IF NOT EXISTS app_run_delete_attachments AFTER DELETE ON application_invocations
    BEGIN DELETE FROM nodetool_generation_attachments WHERE target_type = 'app_run' AND target_id = OLD.id; END`;
const APP_RUN_SQLITE_DDL: readonly string[] = [
  "DROP TABLE IF EXISTS application_invocations__runs",
  `CREATE TABLE application_invocations__runs (id TEXT PRIMARY KEY NOT NULL, application_id TEXT REFERENCES applications(id) ON DELETE CASCADE,
user_id TEXT, version INTEGER, invocation_id TEXT NOT NULL, operation_id TEXT NOT NULL DEFAULT '',
estimated_usd REAL NOT NULL DEFAULT 0, actual_usd REAL, status TEXT NOT NULL DEFAULT 'running',
created_at TEXT NOT NULL, settled_at TEXT,instance_id TEXT REFERENCES app_instances(id) ON DELETE CASCADE, origin TEXT, execution_started_at TEXT, known_llm_usd REAL, runner_instance TEXT,
snapshot TEXT, inputs TEXT, outputs TEXT, documents TEXT, instance_revision INTEGER,
trace_id TEXT, root_span_id TEXT, error TEXT, state_conflict INTEGER NOT NULL DEFAULT 0,
content_expired INTEGER NOT NULL DEFAULT 0)`,
  `INSERT INTO application_invocations__runs
    (id,application_id,user_id,version,invocation_id,operation_id,estimated_usd,actual_usd,status,created_at,settled_at)
    SELECT id,application_id,user_id,version,invocation_id,operation_id,estimated_usd,actual_usd,status,created_at,settled_at FROM application_invocations`,
  "DROP TABLE application_invocations",
  "ALTER TABLE application_invocations__runs RENAME TO application_invocations",
  ...APP_RUN_INDEX_DDL,
  APP_RUN_TRIGGER_SQLITE_DDL
];

export const RESOURCE_CHANGE_OUTBOX_DDL: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS "resource_change_outbox" ("id" text PRIMARY KEY NOT NULL, "payload" text NOT NULL, "created_at" text NOT NULL)',
  'CREATE INDEX IF NOT EXISTS "idx_resource_change_outbox_created_at" ON "resource_change_outbox" ("created_at")'
];

/**
 * DDL for `nodetool_user_accounts`, valid on both dialects. Applied by its
 * migration, and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}.
 */
const USER_ACCOUNTS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_user_accounts (
    user_id TEXT PRIMARY KEY NOT NULL,
    email TEXT,
    display_name TEXT,
    auth_source TEXT NOT NULL,
    idp_groups TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_sign_in_at TEXT,
    last_seen_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_accounts_email
    ON nodetool_user_accounts (email)`
];

const USER_QUOTAS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_user_quotas (
    user_id TEXT PRIMARY KEY NOT NULL,
    period TEXT NOT NULL DEFAULT 'month',
    token_limit INTEGER,
    media_usd_limit REAL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`
];

const THREAD_KIND_DDL =
  "ALTER TABLE nodetool_threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'";

const MESSAGE_BRANCH_DDL: readonly string[] = [
  "ALTER TABLE nodetool_messages ADD COLUMN branch_id TEXT",
  "ALTER TABLE nodetool_messages ADD COLUMN branch_after TEXT"
];

/**
 * A project's folder is one workspace row, and the row records whether
 * NodeTool made the folder or the user brought it.
 */
const PROJECT_FOLDER_DDL: readonly string[] = [
  "ALTER TABLE projects ADD COLUMN workspace_id TEXT",
  "ALTER TABLE nodetool_workspaces ADD COLUMN origin TEXT NOT NULL DEFAULT 'created'"
];

/**
 * A project timeline is a JSON file in its project's folder. The row records
 * the file's path relative to that folder, the SHA-256 of the file content
 * last synced with the row, and what the last reconcile found wrong with the
 * file. The same three columns `nodetool_workflows` has.
 */
const TIMELINE_FILE_PATH_DDL =
  "ALTER TABLE timeline_sequences ADD COLUMN file_path TEXT";
const TIMELINE_FILE_HASH_DDL =
  "ALTER TABLE timeline_sequences ADD COLUMN file_hash TEXT";
const TIMELINE_FILE_ERROR_DDL =
  "ALTER TABLE timeline_sequences ADD COLUMN file_error TEXT";
const TIMELINE_LAST_WRITER_DDL =
  "ALTER TABLE timeline_sequences ADD COLUMN last_writer_instance TEXT";
const TIMELINE_SCHEMA_VERSION_DDL =
  "ALTER TABLE timeline_sequences ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1";

/**
 * The same three file columns for the other document kinds that are JSON
 * files in their project's folder: storyboards, scripts, mini apps and JS
 * scripts.
 */
function documentFileDdl(table: string): readonly string[] {
  return ["file_path", "file_hash", "file_error"].map(
    (column) => `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`
  );
}

/**
 * A migration that adds the file columns to `table`. Rows from before keep a
 * null path until their project is next reconciled, which writes their files.
 */
function documentFileMigration(version: string, table: string): MigrationDef {
  return {
    version,
    name: `add_${table}_file_columns`,
    createsTables: [],
    modifiesTables: [table],
    async up(db) {
      if (!(await db.tableExists(table))) return;
      for (const [index, column] of ["file_path", "file_hash", "file_error"].entries()) {
        if (!(await db.columnExists(table, column))) {
          await db.execute(documentFileDdl(table)[index]!);
        }
      }
    },
    async down() {
      // The columns stay: dropping them would lose where each file is.
    }
  };
}

const MESSAGE_TURN_CONTEXT_DDL =
  "ALTER TABLE nodetool_messages ADD COLUMN turn_context TEXT";

const USER_PERMISSIONS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_user_permissions (
    user_id TEXT PRIMARY KEY NOT NULL,
    flags TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  )`
];

/**
 * Native device sessions on the OAuth grant table, and the authorize-flow
 * state that moved from process memory into the database so a consent and its
 * token exchange may reach different server processes. Applied by the
 * `add_native_oauth_sessions` migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}.
 */
const NATIVE_OAUTH_SESSION_DDL: readonly string[] = [
  "ALTER TABLE mcp_oauth_grants ADD COLUMN kind TEXT NOT NULL DEFAULT 'mcp'",
  "ALTER TABLE mcp_oauth_grants ADD COLUMN app_name TEXT",
  "ALTER TABLE mcp_oauth_grants ADD COLUMN device_name TEXT",
  "ALTER TABLE mcp_oauth_grants ADD COLUMN last_used_at TEXT",
  "ALTER TABLE mcp_oauth_grants ADD COLUMN revocation_handle_hash TEXT",
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_oauth_grant_revocation_handle
    ON mcp_oauth_grants (revocation_handle_hash)`,
  `CREATE TABLE IF NOT EXISTS oauth_pending_entries (
    id TEXT PRIMARY KEY NOT NULL,
    entry_type TEXT NOT NULL,
    user_id TEXT,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    consumed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_pending_created
    ON oauth_pending_entries (created_at)`
];

/**
 * Deleted documents kept for their restore period (WP2.2). Applied by the
 * `add_deleted_documents` migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}.
 */
const DELETED_DOCUMENTS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_deleted_documents (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT,
    name TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    purge_at TEXT NOT NULL,
    purging_since TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_deleted_documents_document
    ON nodetool_deleted_documents (kind, document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_deleted_documents_user
    ON nodetool_deleted_documents (user_id, deleted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_deleted_documents_purge
    ON nodetool_deleted_documents (purge_at)`
];

/**
 * Content-addressed files of cloud projects
 * (docs/plans/native-cloud-sync/technical-design.md, "Blob store"). Applied by
 * the `add_project_blobs` migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}. `size` is a SQLite INTEGER, which holds 64
 * bits; the migration writes BIGINT on PostgreSQL.
 */
const PROJECT_BLOBS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_blobs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    transfer_id TEXT NOT NULL,
    committed_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_blobs_row
    ON project_blobs (project_id, hash, transfer_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_blobs_owner_hash
    ON project_blobs (user_id, hash)`,
  `CREATE INDEX IF NOT EXISTS idx_project_blobs_hash
    ON project_blobs (hash)`,
  `CREATE INDEX IF NOT EXISTS idx_project_blobs_staged
    ON project_blobs (committed_at, created_at)`
];

/**
 * Counters that order access changes against the writes they authorize
 * (docs/plans/native-cloud-sync/technical-design.md, "Order of access
 * changes against writes"). Applied by the `add_access_epochs` migration.
 */
const ACCESS_EPOCHS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS access_epochs (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    epoch INTEGER NOT NULL DEFAULT 0
  )`
];

/**
 * Transfers into cloud projects and their commit attempts
 * (docs/plans/native-cloud-sync/technical-design.md, "Sending: capture,
 * stage, commit attempt"). Applied by the `add_cloud_transfers` migration.
 */
const CLOUD_TRANSFERS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cloud_transfers (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    first_publication INTEGER NOT NULL,
    state TEXT NOT NULL,
    committed_attempt_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_transfers_user
    ON cloud_transfers (user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS cloud_transfer_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    transfer_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    outcome TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_transfer_attempts_attempt
    ON cloud_transfer_attempts (transfer_id, attempt_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_transfer_attempts_user
    ON cloud_transfer_attempts (user_id)`
];

/**
 * The files a transfer's manifests declare, which a stage checks against.
 * Applied by the `add_cloud_transfer_manifest_files` migration, and by
 * `initTestDb` through {@link POST_BASELINE_TABLE_DDL}.
 */
const DOCUMENT_MUTATION_LEFT_FILE_DDL =
  "ALTER TABLE document_mutations ADD COLUMN left_file_json TEXT";

const CLOUD_TRANSFER_MANIFEST_FILES_DDL =
  "ALTER TABLE cloud_transfers ADD COLUMN manifest_files TEXT";

/**
 * Files a committed transfer still has to place, and the content it replaced
 * (docs/plans/native-cloud-sync/technical-design.md, "Blob store" and
 * "Operations of a transfer"). Applied by the `add_transfer_files` migration,
 * and by `initTestDb` through {@link POST_BASELINE_TABLE_DDL}. `size` is a
 * SQLite INTEGER, which holds 64 bits; the migration writes BIGINT on
 * PostgreSQL.
 */
const TRANSFER_FILES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS transfer_placements (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    transfer_id TEXT NOT NULL,
    path TEXT NOT NULL,
    hash TEXT,
    asset_id TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_transfer_placements_project
    ON transfer_placements (project_id, path)`,
  `CREATE INDEX IF NOT EXISTS idx_transfer_placements_created
    ON transfer_placements (created_at)`,
  `CREATE TABLE IF NOT EXISTS recovery_copies (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    document_kind TEXT,
    document_id TEXT,
    workspace_path TEXT,
    asset_id TEXT,
    blob_hash TEXT,
    size INTEGER,
    operation TEXT NOT NULL,
    transfer_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    purge_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_recovery_copies_project
    ON recovery_copies (project_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_recovery_copies_purge
    ON recovery_copies (purge_at)`
];

/**
 * The activity record of documents (rename and move rows from phase 2) and
 * the conversations transfers added to cloud projects.
 */
const TRANSFER_ACTIVITY_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS document_activity (
    id TEXT PRIMARY KEY NOT NULL,
    document_kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    user_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_document_activity_document
    ON document_activity (document_kind, document_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_document_activity_user
    ON document_activity (user_id)`,
  `CREATE TABLE IF NOT EXISTS transferred_conversations (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    source_thread_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    transfer_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_transferred_conversations_source
    ON transferred_conversations (project_id, user_id, source_thread_id)`
];

/**
 * Revision sets of a receive (technical design, "Receiving: revision set,
 * stage, check, apply", WP2.5). `size` is BIGINT on PostgreSQL. Applied by
 * the `add_revision_sets` migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}.
 */
const CLOUD_LINKS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cloud_links (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    cloud_project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_links_project
    ON cloud_links (user_id, project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_links_account
    ON cloud_links (user_id, server_key, account_id)`,
  `CREATE TABLE IF NOT EXISTS cloud_link_documents (
    id TEXT PRIMARY KEY NOT NULL,
    link_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    local_id TEXT NOT NULL,
    cloud_id TEXT NOT NULL,
    base_content_hash TEXT NOT NULL,
    base_cloud_revision TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_link_documents_local
    ON cloud_link_documents (link_id, kind, local_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_link_documents_cloud
    ON cloud_link_documents (link_id, kind, cloud_id)`,
  `CREATE TABLE IF NOT EXISTS cloud_link_files (
    id TEXT PRIMARY KEY NOT NULL,
    link_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    cloud_asset_id TEXT NOT NULL,
    base_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_link_files_asset
    ON cloud_link_files (link_id, asset_id)`,
  `CREATE TABLE IF NOT EXISTS cloud_receives (
    id TEXT PRIMARY KEY NOT NULL,
    link_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    plan TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_receives_user
    ON cloud_receives (user_id, project_id)`
];

const CLOUD_SENDS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cloud_sends (
    id TEXT PRIMARY KEY NOT NULL,
    link_id TEXT,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    cloud_project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    attempt_id TEXT,
    plan TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_sends_user
    ON cloud_sends (user_id, project_id)`
];

/**
 * The erased list and the Incomplete list of cloud projects
 * (docs/plans/native-cloud-sync/technical-design.md, "Deletion, restore and
 * storage", WP2.9). Applied by the `add_project_file_lists` migration. Sizes
 * are SQLite INTEGERs; the migration writes BIGINT on PostgreSQL.
 */
/**
 * The bases of a linked project's workspace files
 * (docs/plans/native-cloud-sync/technical-design.md, "Capture from the
 * project folder", WP2.11). Applied by the `add_cloud_link_workspace_files`
 * migration, which writes BIGINT on PostgreSQL.
 */
const CLOUD_LINK_WORKSPACE_FILES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cloud_link_workspace_files (
    id TEXT PRIMARY KEY NOT NULL,
    link_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    base_hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_link_workspace_files_path
    ON cloud_link_workspace_files (link_id, path)`
];

/**
 * The server's hashes of a cloud folder's workspace files and the workspace
 * files of a revision set (docs/plans/native-cloud-sync/technical-design.md,
 * "Receiving workspace files", RW3 and RW4). Applied by the
 * `add_receive_workspace_files` migration, which writes BIGINT on PostgreSQL.
 */
const RECEIVE_WORKSPACE_FILES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_workspace_hashes (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    path TEXT NOT NULL,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_workspace_hashes_path
    ON project_workspace_hashes (project_id, path)`,
  `CREATE INDEX IF NOT EXISTS idx_project_workspace_hashes_user
    ON project_workspace_hashes (user_id)`,
  `CREATE TABLE IF NOT EXISTS revision_set_workspace_files (
    id TEXT PRIMARY KEY NOT NULL,
    set_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_revision_set_workspace_files_set
    ON revision_set_workspace_files (set_id, hash)`,
  `CREATE INDEX IF NOT EXISTS idx_revision_set_workspace_files_hash
    ON revision_set_workspace_files (hash)`
];

const PROJECT_FILE_LISTS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_erased_files (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    asset_ids TEXT NOT NULL,
    erased_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_erased_files_entry
    ON project_erased_files (project_id, hash)`,
  `CREATE INDEX IF NOT EXISTS idx_project_erased_files_user
    ON project_erased_files (user_id)`,
  `CREATE TABLE IF NOT EXISTS project_missing_files (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    hash TEXT,
    size INTEGER,
    reason TEXT NOT NULL,
    transfer_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_missing_files_entry
    ON project_missing_files (project_id, asset_id)`,
  `CREATE INDEX IF NOT EXISTS idx_project_missing_files_user
    ON project_missing_files (user_id)`
];

const REVISION_SETS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS revision_sets (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_revision_sets_user
    ON revision_sets (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_revision_sets_expires
    ON revision_sets (expires_at)`,
  `CREATE TABLE IF NOT EXISTS revision_set_entries (
    id TEXT PRIMARY KEY NOT NULL,
    set_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    document_kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    revision_id TEXT NOT NULL,
    fields TEXT NOT NULL,
    content_hash TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_revision_set_entries_set
    ON revision_set_entries (set_id, document_kind, document_id)`,
  `CREATE TABLE IF NOT EXISTS revision_set_files (
    id TEXT PRIMARY KEY NOT NULL,
    set_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    document_kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    size INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_revision_set_files_set
    ON revision_set_files (set_id, hash)`,
  `CREATE INDEX IF NOT EXISTS idx_revision_set_files_hash
    ON revision_set_files (hash)`
];

/**
 * The local store of the native apps for cloud documents: unsent drafts and
 * the last known open state (docs/plans/native-cloud-sync/technical-design.md,
 * "Local data scoping and durable drafts"). Applied by the
 * `add_cloud_local_store` migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}.
 */
const CLOUD_LOCAL_STORE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cloud_drafts (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    base_updated_at TEXT NOT NULL,
    base_content_hash TEXT NOT NULL,
    draft TEXT NOT NULL,
    state TEXT NOT NULL,
    refusal_reason TEXT,
    draft_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_drafts_document
    ON cloud_drafts (user_id, server_key, account_id, kind, document_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cloud_drafts_account
    ON cloud_drafts (user_id, server_key, account_id)`,
  `CREATE TABLE IF NOT EXISTS cloud_open_state (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    server_key TEXT NOT NULL,
    account_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    role TEXT NOT NULL,
    options TEXT NOT NULL,
    base_updated_at TEXT,
    base_content_hash TEXT,
    last_contact_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_open_state_document
    ON cloud_open_state (user_id, server_key, account_id, kind, document_id)`
];

/**
 * DDL for `text_document_versions` (document editor PRD R11), valid on both
 * dialects. Applied by its migration, and by `initTestDb` through
 * {@link POST_BASELINE_TABLE_DDL}.
 */
const TEXT_DOCUMENT_VERSIONS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS text_document_versions (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES nodetool_assets (id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    name TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    save_type TEXT NOT NULL DEFAULT 'manual',
    cause_id TEXT,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_tdv_asset ON text_document_versions (asset_id)",
  "CREATE INDEX IF NOT EXISTS idx_tdv_user ON text_document_versions (user_id)",
  "CREATE INDEX IF NOT EXISTS idx_tdv_asset_cause ON text_document_versions (asset_id, cause_id)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_tdv_asset_version ON text_document_versions (asset_id, version)"
];

/** The cross-process leases of the library indexers (docs/plans/library-search.md, D27). */
const SEARCH_LEASES_DDL = `CREATE TABLE IF NOT EXISTS nodetool_search_leases (
  name TEXT NOT NULL PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at TEXT NOT NULL
)`;

/**
 * DDL for the library index tables (docs/plans/library-search.md, D2), valid
 * on both dialects. The lexical index differs per dialect and follows in
 * {@link SEARCH_INDEX_SQLITE_FTS_DDL} and {@link SEARCH_INDEX_PG_FTS_DDL}.
 */
const SEARCH_INDEX_TABLES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS nodetool_search_items (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT 'default',
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    content_type TEXT,
    provider TEXT,
    model TEXT,
    workflow_id TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    folder_path TEXT,
    tags TEXT,
    metadata TEXT,
    source_version TEXT NOT NULL DEFAULT '',
    extractor_version INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_expires_at TEXT,
    lease_version INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    indexed_at TEXT
  )`,
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_search_items_resource ON nodetool_search_items (user_id, resource_type, resource_id)",
  "CREATE INDEX IF NOT EXISTS idx_search_items_user_project ON nodetool_search_items (user_id, project_id)",
  "CREATE INDEX IF NOT EXISTS idx_search_items_queue ON nodetool_search_items (state, next_attempt_at)",
  `CREATE TABLE IF NOT EXISTS nodetool_search_chunks (
    id TEXT PRIMARY KEY NOT NULL,
    item_id TEXT NOT NULL REFERENCES nodetool_search_items (id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL DEFAULT 0,
    field TEXT NOT NULL,
    text TEXT NOT NULL,
    locator TEXT,
    embedding_space TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS idx_search_chunks_item ON nodetool_search_chunks (item_id, ordinal)"
];

/**
 * SQLite's lexical index: an external-content FTS5 table over the chunk text,
 * kept in step by triggers. The prefix indexes serve type-ahead.
 */
const SEARCH_INDEX_SQLITE_FTS_DDL: readonly string[] = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS nodetool_search_chunks_fts USING fts5(
    text,
    content='nodetool_search_chunks',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 2',
    prefix='2 3'
  )`,
  `CREATE TRIGGER IF NOT EXISTS nodetool_search_chunks_ai AFTER INSERT ON nodetool_search_chunks BEGIN
    INSERT INTO nodetool_search_chunks_fts (rowid, text) VALUES (new.rowid, new.text);
  END`,
  `CREATE TRIGGER IF NOT EXISTS nodetool_search_chunks_ad AFTER DELETE ON nodetool_search_chunks BEGIN
    INSERT INTO nodetool_search_chunks_fts (nodetool_search_chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  END`,
  `CREATE TRIGGER IF NOT EXISTS nodetool_search_chunks_au AFTER UPDATE ON nodetool_search_chunks BEGIN
    INSERT INTO nodetool_search_chunks_fts (nodetool_search_chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
    INSERT INTO nodetool_search_chunks_fts (rowid, text) VALUES (new.rowid, new.text);
  END`
];

/**
 * The precomposed Latin letters with an accent (U+00C0 to U+024F) and the
 * letter each one folds to, character for character. The PostgreSQL index
 * folds text with `translate()` because `unaccent()` is neither always
 * installed nor immutable, and a generated column needs an immutable
 * expression. `foldText` in search-services folds queries the same way, and
 * SQLite's FTS5 `remove_diacritics 2` matches it.
 */
const SEARCH_ACCENTED_LETTERS = "ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǢǣǦǧǨǩǪǫǬǭǮǯǰǴǵǸǹǺǻǼǽǾǿȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳ";
const SEARCH_FOLDED_LETTERS = "AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyAaAaAaCcCcCcCcDdEeEeEeEeEeGgGgGgGgHhIiIiIiIiIJjKkLlLlLlNnNnNnOoOoOoRrRrRrSsSsSsSsTtTtUuUuUuUuUuUuWwYyYZzZzZzOoUuAaIiOoUuUuUuUuUuAaAaÆæGgKkOoOoƷʒjGgNnAaÆæØøAaAaEeEeIiIiOoOoRrRrUuUuSsTtHhAaEeOoOoOoOoYy";

/**
 * PostgreSQL's lexical index: a generated `tsvector` column with a GIN index.
 * The `simple` configuration lower-cases without stemming. Punctuation is
 * replaced with spaces first, because the default parser reads a name such
 * as `sunset-beach.png` as one host token. Accents are folded before that, so
 * an accented letter is not read as punctuation. These steps match the SQLite
 * tokenizer, which splits on everything but letters and digits.
 */
const SEARCH_INDEX_PG_FTS_DDL: readonly string[] = [
  `ALTER TABLE nodetool_search_chunks ADD COLUMN IF NOT EXISTS text_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', regexp_replace(translate(text, '${SEARCH_ACCENTED_LETTERS}', '${SEARCH_FOLDED_LETTERS}'), '[^[:alnum:]]+', ' ', 'g'))) STORED`,
  "CREATE INDEX IF NOT EXISTS idx_search_chunks_tsv ON nodetool_search_chunks USING GIN (text_tsv)",
  // The index holds the text of every user's files. Only the server reads it,
  // so row-level security with no policy denies every client role
  // (PostgREST's anon and authenticated) while the table owner keeps access.
  "ALTER TABLE nodetool_search_items ENABLE ROW LEVEL SECURITY",
  "ALTER TABLE nodetool_search_chunks ENABLE ROW LEVEL SECURITY"
];

/** Enrichment state on library items (D15): what the caption or transcript was made from. */
const SEARCH_ENRICHMENT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["enriched_version", "TEXT"],
  ["enrich_attempts", "INTEGER NOT NULL DEFAULT 0"],
  ["enrich_error", "TEXT"]
];

/** Image vector state on library items: what each image's vector was made from. */
const SEARCH_IMAGE_EMBEDDING_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["image_embedded_version", "TEXT"],
  ["image_embed_attempts", "INTEGER NOT NULL DEFAULT 0"],
  ["image_embed_error", "TEXT"]
];

const creditReservationsDdl = (dialect: string): string[] => [
  `CREATE TABLE IF NOT EXISTS nodetool_credit_reservations (
    user_id TEXT NOT NULL,
    id TEXT PRIMARY KEY NOT NULL,
    reservation_key TEXT NOT NULL,
    estimated_microusd ${dialect === "postgres" ? "BIGINT" : "INTEGER"} NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_reservations_user_key ON nodetool_credit_reservations (user_id, reservation_key)",
  "CREATE INDEX IF NOT EXISTS idx_credit_reservations_expiry ON nodetool_credit_reservations (expires_at)"
];

const GENERATION_OUTPUT_PENDING_IMPORT_DDL =
  "ALTER TABLE nodetool_generation_outputs ADD COLUMN pending_import TEXT";

/**
 * Monotonic integer `revision` column for the six document tables that did not
 * previously declare it (D1 §1). `timeline_sequences`, `image_documents`, and
 * `storyboards` already carry `revision INTEGER NOT NULL DEFAULT 0`.
 */
const DOCUMENT_REVISION_COLUMNS: ReadonlyArray<{
  table: string;
  ddl: string;
}> = [
  { table: "nodetool_workflows", ddl: WORKFLOW_REVISION_DDL },
  {
    table: "scripts",
    ddl: "ALTER TABLE scripts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0"
  },
  {
    table: "applications",
    ddl: "ALTER TABLE applications ADD COLUMN revision INTEGER NOT NULL DEFAULT 0"
  },
  {
    table: "js_scripts",
    ddl: "ALTER TABLE js_scripts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0"
  },
  {
    table: "games",
    ddl: "ALTER TABLE games ADD COLUMN revision INTEGER NOT NULL DEFAULT 0"
  },
  { table: "nodetool_assets", ddl: ASSET_REVISION_DDL }
];

/**
 * Live mutation replay metadata on `document_mutations` (D1 §3).
 */
const DOCUMENT_MUTATION_LIVE_COLUMNS: ReadonlyArray<{
  column: string;
  ddl: string;
}> = [
  {
    column: "result_revision",
    ddl: "ALTER TABLE document_mutations ADD COLUMN result_revision INTEGER NOT NULL DEFAULT 0"
  },
  {
    column: "request_hash",
    ddl: "ALTER TABLE document_mutations ADD COLUMN request_hash TEXT"
  },
  {
    column: "outcome_json",
    ddl: "ALTER TABLE document_mutations ADD COLUMN outcome_json TEXT"
  }
];

/**
 * Shared live undo/redo stack for all ten document kinds (D1 §2), valid on both
 * dialects. Applied by `add_live_document_state` and `POST_BASELINE_TABLE_DDL`.
 */
const DOCUMENT_UNDO_ENTRIES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS document_undo_entries (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    actor_user_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('applied', 'undone')),
    group_id TEXT,
    mutation_id TEXT,
    base_revision INTEGER NOT NULL,
    result_revision INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    actor_instance TEXT NOT NULL DEFAULT '',
    payload_format TEXT NOT NULL,
    forward_payload TEXT NOT NULL,
    inverse_payload TEXT NOT NULL,
    payload_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_due_doc_seq
    ON document_undo_entries (kind, document_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_due_doc_state_seq
    ON document_undo_entries (kind, document_id, state, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_due_owner
    ON document_undo_entries (user_id, kind, document_id)`
];

/**
 * Strictly monotonic append-only catch-up delta log per document (D1 §2),
 * valid on both dialects. Applied by `add_live_document_state` and
 * `POST_BASELINE_TABLE_DDL`.
 */
const DOCUMENT_REVISION_DELTAS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS document_revision_deltas (
    kind TEXT NOT NULL,
    document_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    base_revision INTEGER NOT NULL,
    transition_type TEXT NOT NULL,
    mutation_id TEXT,
    actor_instance TEXT NOT NULL DEFAULT '',
    delta_json TEXT,
    delta_omitted INTEGER NOT NULL DEFAULT 0,
    delta_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, document_id, revision)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_drd_owner
    ON document_revision_deltas (user_id, kind, document_id)`
];

/**
 * The daemon's write count of the four generic row kinds (sidecar-contracts.md,
 * contract B). Generated by `drizzle-kit generate` from the schema change, one
 * statement for each table and dialect, in the order drizzle-kit wrote them.
 */
const GENERIC_ROW_VERSION_DDL: ReadonlyArray<{ table: string; sqlite: string; postgres: string }> = [
  {
    table: "nodetool_generation_attachments",
    sqlite: "ALTER TABLE `nodetool_generation_attachments` ADD `row_version` integer DEFAULT 0 NOT NULL;",
    postgres: 'ALTER TABLE "nodetool_generation_attachments" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;'
  },
  {
    table: "nodetool_generation_attempts",
    sqlite: "ALTER TABLE `nodetool_generation_attempts` ADD `row_version` integer DEFAULT 0 NOT NULL;",
    postgres: 'ALTER TABLE "nodetool_generation_attempts" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;'
  },
  {
    table: "nodetool_generation_outputs",
    sqlite: "ALTER TABLE `nodetool_generation_outputs` ADD `row_version` integer DEFAULT 0 NOT NULL;",
    postgres: 'ALTER TABLE "nodetool_generation_outputs" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;'
  },
  {
    table: "nodetool_predictions",
    sqlite: "ALTER TABLE `nodetool_predictions` ADD `row_version` integer DEFAULT 0 NOT NULL;",
    postgres: 'ALTER TABLE "nodetool_predictions" ADD COLUMN "row_version" integer DEFAULT 0 NOT NULL;'
  }
];

function mcpConnectionsDdl(dbType: "sqlite" | "postgres"): readonly string[] {
  const boolCol =
    dbType === "postgres"
      ? "BOOLEAN NOT NULL DEFAULT FALSE"
      : "INTEGER NOT NULL DEFAULT 0";
  return [
    `CREATE TABLE IF NOT EXISTS nodetool_mcp_connections (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      server_id TEXT NOT NULL,
      resource TEXT NOT NULL,
      issuer TEXT NOT NULL,
      client_id TEXT NOT NULL,
      encrypted_client_registration TEXT,
      granted_scopes TEXT NOT NULL DEFAULT '[]',
      encrypted_access_token TEXT,
      encrypted_refresh_token TEXT,
      token_type TEXT NOT NULL DEFAULT 'Bearer',
      expires_at TEXT,
      account_ref TEXT,
      account_label TEXT,
      state TEXT NOT NULL DEFAULT 'connected',
      generation_enabled ${boolCol},
      background_enabled ${boolCol},
      row_version INTEGER NOT NULL DEFAULT 1,
      refresh_lease_owner TEXT,
      refresh_lease_expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_mcp_conn_user
      ON nodetool_mcp_connections (user_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_conn_user_server
      ON nodetool_mcp_connections (user_id, server_id)`
  ];
}

export const POST_BASELINE_TABLE_DDL: readonly string[] = [...RESOURCE_CHANGE_OUTBOX_DDL,...ERROR_TRACES_DDL,...BUG_REPORTS_DDL,...APP_INSTANCES_DDL,...APP_RUN_SQLITE_DDL,...RUN_TRACES_DDL, JOB_TRACE_MARKER_DDL, ASSET_FAVORITE_DDL, ...ANALYTICS_DDL, ...DOCUMENT_SHARING_DDL,
  "ALTER TABLE nodetool_predictions ADD COLUMN preset_ids TEXT",
  "ALTER TABLE nodetool_predictions ADD COLUMN preset_warnings TEXT",
  ...USER_ACCOUNTS_DDL,
  ...USER_QUOTAS_DDL,
  "ALTER TABLE nodetool_predictions ADD COLUMN key_source TEXT",
  ...USER_PERMISSIONS_DDL,
  THREAD_KIND_DDL,
  ...MESSAGE_BRANCH_DDL,
  ...PROJECT_FOLDER_DDL,
  ASSET_WORKSPACE_PATH_DDL,
  ASSET_CONTENT_HASH_DDL,
  WORKFLOW_FILE_PATH_DDL,
  WORKFLOW_FILE_HASH_DDL,
  WORKFLOW_FILE_ERROR_DDL,
  TIMELINE_FILE_PATH_DDL,
  TIMELINE_FILE_HASH_DDL,
  TIMELINE_FILE_ERROR_DDL,
  ...NATIVE_OAUTH_SESSION_DDL,
  ...CLOUD_LOCAL_STORE_DDL,
  ...SHARING_OPTION_COLUMNS.map((entry) => entry.ddl),
  ...SHARING_GRANT_INDEX_DDL,
  ...DOCUMENT_REFS_DDL,
  WORKFLOW_LAST_WRITER_DDL,
  WORKFLOW_SCHEMA_VERSION_DDL,
  TIMELINE_LAST_WRITER_DDL,
  TIMELINE_SCHEMA_VERSION_DDL,
  ...documentFileDdl("storyboards"),
  ...documentFileDdl("scripts"),
  ...documentFileDdl("applications"),
  ...documentFileDdl("js_scripts"),
  ...documentFileDdl("image_documents"),
  ...DELETED_DOCUMENTS_DDL,
  ...PROJECT_BLOBS_DDL,
  ...ACCESS_EPOCHS_DDL,
  ...CLOUD_TRANSFERS_DDL,
  CLOUD_TRANSFER_MANIFEST_FILES_DDL,
  ...TRANSFER_FILES_DDL,
  ...TRANSFER_ACTIVITY_DDL,
  ...REVISION_SETS_DDL,
  ...CLOUD_LINKS_DDL,
  ...CLOUD_SENDS_DDL,
  MESSAGE_TURN_CONTEXT_DDL,
  ...PROJECT_FILE_LISTS_DDL,
  ...CLOUD_LINK_WORKSPACE_FILES_DDL,
  ...RECEIVE_WORKSPACE_FILES_DDL,
  ...TEXT_DOCUMENT_VERSIONS_DDL,
  ...SEARCH_INDEX_TABLES_DDL,
  ...SEARCH_INDEX_SQLITE_FTS_DDL,
  SEARCH_LEASES_DDL,
  ...SEARCH_ENRICHMENT_COLUMNS.map(
    ([name, type]) => `ALTER TABLE nodetool_search_items ADD COLUMN ${name} ${type}`
  ),
  ...SEARCH_IMAGE_EMBEDDING_COLUMNS.map(
    ([name, type]) => `ALTER TABLE nodetool_search_items ADD COLUMN ${name} ${type}`
  ),
  ...SHARE_ROLE_LIMITS_DDL,
  ...DOCUMENT_MUTATIONS_DDL,
  GENERATION_OUTPUT_PENDING_IMPORT_DDL,
  ...creditReservationsDdl("sqlite"),
  ...GENERIC_ROW_VERSION_DDL.map((change) => change.sqlite),
  ...DOCUMENT_REVISION_COLUMNS.map((entry) => entry.ddl),
  ...DOCUMENT_MUTATION_LIVE_COLUMNS.map((entry) => entry.ddl),
  ...DOCUMENT_UNDO_ENTRIES_DDL,
  ...DOCUMENT_REVISION_DELTAS_DDL,
  ...mcpConnectionsDdl("sqlite")
];

export const migrations: MigrationDef[] = [
  // ── 001: Create workflows ──────────────────────────────────────────
  {
    version: "20250428_212009_001",
    name: "create_workflows",
    createsTables: ["nodetool_workflows"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_workflows (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          access TEXT,
          created_at TEXT,
          updated_at TEXT,
          name TEXT,
          tags TEXT,
          description TEXT,
          thumbnail TEXT,
          graph TEXT,
          settings TEXT,
          receive_clipboard INTEGER
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_nodetool_workflows_user_id
        ON nodetool_workflows (user_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_nodetool_workflows_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_workflows");
    }
  },

  // ── 002: Create assets ─────────────────────────────────────────────
  {
    version: "20250428_212009_002",
    name: "create_assets",
    createsTables: ["nodetool_assets"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_assets (
          id TEXT PRIMARY KEY,
          type TEXT,
          user_id TEXT,
          workflow_id TEXT,
          parent_id TEXT,
          file_id TEXT,
          name TEXT,
          content_type TEXT,
          metadata TEXT,
          created_at TEXT,
          duration REAL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_nodetool_assets_user_id_parent_id
        ON nodetool_assets (user_id, parent_id)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_nodetool_assets_user_id_parent_id"
      );
      await db.execute("DROP TABLE IF EXISTS nodetool_assets");
    }
  },

  // ── 003: Create threads ────────────────────────────────────────────
  {
    version: "20250428_212009_003",
    name: "create_threads",
    createsTables: ["nodetool_threads"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_threads (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          title TEXT,
          created_at TEXT,
          updated_at TEXT
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_threads");
    }
  },

  // ── 004: Create messages ───────────────────────────────────────────
  {
    version: "20250428_212009_004",
    name: "create_messages",
    createsTables: ["nodetool_messages"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_messages (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT '',
          workflow_id TEXT,
          graph TEXT,
          thread_id TEXT,
          tools TEXT,
          tool_call_id TEXT,
          role TEXT,
          name TEXT,
          content TEXT,
          tool_calls TEXT,
          collections TEXT,
          input_files TEXT,
          output_files TEXT,
          created_at TEXT,
          provider TEXT,
          model TEXT,
          cost REAL,
          agent_mode INTEGER,
          help_mode INTEGER,
          agent_execution_id TEXT,
          execution_event_type TEXT,
          workflow_target TEXT
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_messages");
    }
  },

  // ── 005: Create jobs ───────────────────────────────────────────────
  {
    version: "20250428_212009_005",
    name: "create_jobs",
    createsTables: ["nodetool_jobs"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_jobs (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          job_type TEXT,
          status TEXT,
          workflow_id TEXT,
          started_at TEXT,
          finished_at TEXT,
          graph TEXT,
          error TEXT,
          cost REAL
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_jobs");
    }
  },

  // ── 006: Create predictions ────────────────────────────────────────
  {
    version: "20250428_212009_006",
    name: "create_predictions",
    createsTables: ["nodetool_predictions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_predictions (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          node_id TEXT,
          provider TEXT,
          model TEXT,
          workflow_id TEXT,
          error TEXT,
          logs TEXT,
          status TEXT,
          created_at TEXT,
          started_at TEXT,
          completed_at TEXT,
          cost REAL,
          duration REAL,
          hardware TEXT,
          input_tokens INTEGER,
          output_tokens INTEGER
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_predictions");
    }
  },

  // ── Add run_mode to workflows ──────────────────────────────────────
  {
    version: "20250501_000000",
    name: "add_run_mode_to_workflows",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      const columns = await db.getColumns("nodetool_workflows");
      if (!columns.includes("run_mode")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN run_mode TEXT"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add package_name and thumbnail_url to workflows ────────────────
  {
    version: "20250501_000001",
    name: "add_package_name_and_thumbnail_url_to_workflows",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      const columns = await db.getColumns("nodetool_workflows");
      if (!columns.includes("package_name")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN package_name TEXT"
        );
      }
      if (!columns.includes("thumbnail_url")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN thumbnail_url TEXT"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add size to assets ─────────────────────────────────────────────
  {
    version: "20250501_000002",
    name: "add_size_to_assets",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      const columns = await db.getColumns("nodetool_assets");
      if (!columns.includes("size")) {
        await db.execute("ALTER TABLE nodetool_assets ADD COLUMN size INTEGER");
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add tool_name to workflows ─────────────────────────────────────
  {
    version: "20250928_000000",
    name: "add_tool_name_to_workflows",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      const columns = await db.getColumns("nodetool_workflows");
      if (!columns.includes("tool_name")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN tool_name TEXT"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add params to jobs ─────────────────────────────────────────────
  {
    version: "20251006_000000",
    name: "add_params_to_jobs",
    createsTables: [],
    modifiesTables: ["nodetool_jobs"],
    async up(db) {
      const columns = await db.getColumns("nodetool_jobs");
      if (!columns.includes("params")) {
        await db.execute("ALTER TABLE nodetool_jobs ADD COLUMN params TEXT");
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add logs to jobs ───────────────────────────────────────────────
  {
    version: "20251010_000000",
    name: "add_logs_to_jobs",
    createsTables: [],
    modifiesTables: ["nodetool_jobs"],
    async up(db) {
      const columns = await db.getColumns("nodetool_jobs");
      if (!columns.includes("logs")) {
        await db.execute("ALTER TABLE nodetool_jobs ADD COLUMN logs TEXT");
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add agent execution fields to messages ─────────────────────────
  {
    version: "20251011_000000",
    name: "add_agent_execution_fields_to_messages",
    createsTables: [],
    modifiesTables: ["nodetool_messages"],
    async up(db) {
      const columns = await db.getColumns("nodetool_messages");
      if (!columns.includes("agent_execution_id")) {
        await db.execute(
          "ALTER TABLE nodetool_messages ADD COLUMN agent_execution_id TEXT"
        );
      }
      if (!columns.includes("execution_event_type")) {
        await db.execute(
          "ALTER TABLE nodetool_messages ADD COLUMN execution_event_type TEXT"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Create secrets ─────────────────────────────────────────────────
  {
    version: "20251019_000000",
    name: "create_secrets",
    createsTables: ["nodetool_secrets"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_secrets (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          encrypted_value TEXT NOT NULL,
          description TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_nodetool_secrets_user_id_key
        ON nodetool_secrets (user_id, key)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_nodetool_secrets_user_id
        ON nodetool_secrets (user_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_nodetool_secrets_user_id_key");
      await db.execute("DROP INDEX IF EXISTS idx_nodetool_secrets_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_secrets");
    }
  },

  // ── Add cost tracking to predictions ───────────────────────────────
  {
    version: "20251223_000000",
    name: "add_cost_tracking_to_predictions",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      const columns = await db.getColumns("nodetool_predictions");
      const newColumns: [string, string][] = [
        ["total_tokens", "INTEGER"],
        ["cached_tokens", "INTEGER"],
        ["reasoning_tokens", "INTEGER"],
        ["input_size", "INTEGER"],
        ["output_size", "INTEGER"],
        ["parameters", "TEXT"],
        ["metadata", "TEXT"]
      ];
      for (const [colName, colType] of newColumns) {
        if (!columns.includes(colName)) {
          await db.execute(
            `ALTER TABLE nodetool_predictions ADD COLUMN ${colName} ${colType}`
          );
        }
      }
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_provider
        ON nodetool_predictions(user_id, provider)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_model
        ON nodetool_predictions(user_id, model)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_created_at
        ON nodetool_predictions(created_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_provider");
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_model");
      await db.execute("DROP INDEX IF EXISTS idx_prediction_created_at");
    }
  },

  // ── Create oauth_credentials ───────────────────────────────────────
  {
    version: "20251225_000000",
    name: "create_oauth_credentials",
    createsTables: ["nodetool_oauth_credentials"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_oauth_credentials (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          account_id TEXT NOT NULL,
          username TEXT,
          encrypted_access_token TEXT NOT NULL,
          encrypted_refresh_token TEXT,
          token_type TEXT DEFAULT 'Bearer',
          scope TEXT,
          received_at TEXT NOT NULL,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_oauth_credentials_user_provider
        ON nodetool_oauth_credentials (user_id, provider)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_credentials_user_provider_account
        ON nodetool_oauth_credentials (user_id, provider, account_id)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_oauth_credentials_user_provider"
      );
      await db.execute(
        "DROP INDEX IF EXISTS idx_oauth_credentials_user_provider_account"
      );
      await db.execute("DROP TABLE IF EXISTS nodetool_oauth_credentials");
    }
  },

  // ── Create run_state ───────────────────────────────────────────────
  {
    version: "20251228_000000",
    name: "create_run_state",
    createsTables: ["run_state"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS run_state (
          run_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          suspended_node_id TEXT,
          suspension_reason TEXT,
          suspension_state_json TEXT,
          suspension_metadata_json TEXT,
          completed_at TEXT,
          failed_at TEXT,
          error_message TEXT,
          version INTEGER NOT NULL DEFAULT 0
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_state_status
        ON run_state(status)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_state_updated
        ON run_state(updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_state_status");
      await db.execute("DROP INDEX IF EXISTS idx_run_state_updated");
      await db.execute("DROP TABLE IF EXISTS run_state");
    }
  },

  // ── Create run_node_state ──────────────────────────────────────────
  {
    version: "20251228_000001",
    name: "create_run_node_state",
    createsTables: ["run_node_state"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS run_node_state (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          status TEXT NOT NULL,
          attempt INTEGER NOT NULL DEFAULT 1,
          scheduled_at TEXT,
          started_at TEXT,
          completed_at TEXT,
          failed_at TEXT,
          suspended_at TEXT,
          updated_at TEXT NOT NULL,
          last_error TEXT,
          retryable INTEGER NOT NULL DEFAULT 0,
          suspension_reason TEXT,
          resume_state_json TEXT,
          outputs_json TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_node_state_run_status
        ON run_node_state(run_id, status)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_node_state_run_node
        ON run_node_state(run_id, node_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_node_state_run_status");
      await db.execute("DROP INDEX IF EXISTS idx_run_node_state_run_node");
      await db.execute("DROP TABLE IF EXISTS run_node_state");
    }
  },

  // ── Create run_inbox_messages ──────────────────────────────────────
  {
    version: "20251228_000002",
    name: "create_run_inbox_messages",
    createsTables: ["run_inbox_messages"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS run_inbox_messages (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL UNIQUE,
          run_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          handle TEXT NOT NULL,
          msg_seq INTEGER NOT NULL,
          payload_json TEXT,
          payload_ref TEXT,
          status TEXT NOT NULL,
          claim_worker_id TEXT,
          claim_expires_at TEXT,
          consumed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_inbox_run_node_handle_seq
        ON run_inbox_messages(run_id, node_id, handle, msg_seq)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_inbox_run_node_handle_status
        ON run_inbox_messages(run_id, node_id, handle, status)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_message_id
        ON run_inbox_messages(message_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_inbox_run_node_handle_seq");
      await db.execute("DROP INDEX IF EXISTS idx_inbox_run_node_handle_status");
      await db.execute("DROP INDEX IF EXISTS idx_inbox_message_id");
      await db.execute("DROP TABLE IF EXISTS run_inbox_messages");
    }
  },

  // ── Create trigger_inputs ──────────────────────────────────────────
  {
    version: "20251228_000003",
    name: "create_trigger_inputs",
    createsTables: ["trigger_inputs"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS trigger_inputs (
          id TEXT PRIMARY KEY,
          input_id TEXT NOT NULL UNIQUE,
          run_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          payload_json TEXT,
          processed INTEGER NOT NULL DEFAULT 0,
          processed_at TEXT,
          cursor TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_trigger_input_run_node_processed
        ON trigger_inputs(run_id, node_id, processed)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_trigger_input_id
        ON trigger_inputs(input_id)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_trigger_input_run_node_processed"
      );
      await db.execute("DROP INDEX IF EXISTS idx_trigger_input_id");
      await db.execute("DROP TABLE IF EXISTS trigger_inputs");
    }
  },

  // ── Add job execution fields to run_state ──────────────────────────
  {
    version: "20260101_000000",
    name: "add_job_execution_fields",
    createsTables: [],
    modifiesTables: ["run_state"],
    async up(db) {
      const newColumns: [string, string][] = [
        ["execution_strategy", "TEXT"],
        ["execution_id", "TEXT"],
        ["worker_id", "TEXT"],
        ["heartbeat_at", "TEXT"],
        ["retry_count", "INTEGER DEFAULT 0"],
        ["max_retries", "INTEGER DEFAULT 3"],
        ["metadata_json", "TEXT"]
      ];
      for (const [colName, colType] of newColumns) {
        if (!(await db.columnExists("run_state", colName))) {
          await db.execute(
            `ALTER TABLE run_state ADD COLUMN ${colName} ${colType}`
          );
        }
      }
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_run_state_worker ON run_state(worker_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_run_state_heartbeat ON run_state(heartbeat_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_run_state_recovery ON run_state(status, heartbeat_at)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_state_recovery");
      await db.execute("DROP INDEX IF EXISTS idx_run_state_heartbeat");
      await db.execute("DROP INDEX IF EXISTS idx_run_state_worker");
      const columns = [
        "metadata_json",
        "max_retries",
        "retry_count",
        "heartbeat_at",
        "worker_id",
        "execution_id",
        "execution_strategy"
      ];
      for (const col of columns) {
        try {
          if (await db.columnExists("run_state", col)) {
            await db.execute(`ALTER TABLE run_state DROP COLUMN ${col}`);
          }
        } catch {
          // SQLite < 3.35 doesn't support DROP COLUMN
        }
      }
    }
  },

  // ── Create workflow_versions ────────────────────────────────────────
  {
    version: "20260102_000000",
    name: "create_workflow_versions",
    createsTables: ["nodetool_workflow_versions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_workflow_versions (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}'
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_nodetool_workflow_versions_workflow_id
        ON nodetool_workflow_versions (workflow_id)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_nodetool_workflow_versions_workflow_version
        ON nodetool_workflow_versions (workflow_id, version)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_nodetool_workflow_versions_workflow_id"
      );
      await db.execute(
        "DROP INDEX IF EXISTS idx_nodetool_workflow_versions_workflow_version"
      );
      await db.execute("DROP TABLE IF EXISTS nodetool_workflow_versions");
    }
  },

  // ── Create run_events ──────────────────────────────────────────────
  {
    version: "20260103_000000",
    name: "create_run_events",
    createsTables: ["run_events"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS run_events (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          event_time TEXT NOT NULL,
          node_id TEXT,
          payload TEXT
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_events_run_seq
        ON run_events(run_id, seq)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_events_run_node
        ON run_events(run_id, node_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_events_run_type
        ON run_events(run_id, event_type)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_events_run_seq");
      await db.execute("DROP INDEX IF EXISTS idx_run_events_run_node");
      await db.execute("DROP INDEX IF EXISTS idx_run_events_run_type");
      await db.execute("DROP TABLE IF EXISTS run_events");
    }
  },

  // ── Create run_leases ──────────────────────────────────────────────
  {
    version: "20260103_000001",
    name: "create_run_leases",
    createsTables: ["run_leases"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS run_leases (
          run_id TEXT PRIMARY KEY,
          worker_id TEXT NOT NULL,
          acquired_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_run_leases_expires
        ON run_leases(expires_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_leases_expires");
      await db.execute("DROP TABLE IF EXISTS run_leases");
    }
  },

  // ── Add autosave fields to workflow_versions ───────────────────────
  {
    version: "20260104_000001",
    name: "add_autosave_fields_to_workflow_versions_v2",
    createsTables: [],
    modifiesTables: ["nodetool_workflow_versions"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflow_versions"))) {
        throw new Error(
          "Cannot apply 20260104_000001: table nodetool_workflow_versions does not exist."
        );
      }
      if (!(await db.columnExists("nodetool_workflow_versions", "save_type"))) {
        await db.execute(`
          ALTER TABLE nodetool_workflow_versions
          ADD COLUMN save_type TEXT DEFAULT 'manual' CHECK(save_type IN ('autosave', 'manual', 'checkpoint', 'restore'))
        `);
      }
      if (
        !(await db.columnExists(
          "nodetool_workflow_versions",
          "autosave_metadata"
        ))
      ) {
        await db.execute(`
          ALTER TABLE nodetool_workflow_versions
          ADD COLUMN autosave_metadata TEXT DEFAULT '{}'
        `);
      }
      if (!(await db.indexExists("idx_nodetool_workflow_versions_save_type"))) {
        await db.execute(`
          CREATE INDEX IF NOT EXISTS idx_nodetool_workflow_versions_save_type
          ON nodetool_workflow_versions (workflow_id, save_type, created_at)
        `);
      }
      if (
        !(await db.columnExists("nodetool_workflow_versions", "save_type")) ||
        !(await db.columnExists(
          "nodetool_workflow_versions",
          "autosave_metadata"
        )) ||
        !(await db.indexExists("idx_nodetool_workflow_versions_save_type"))
      ) {
        throw new Error(
          "Migration 20260104_000001 did not establish required autosave columns and index on nodetool_workflow_versions."
        );
      }
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_nodetool_workflow_versions_save_type"
      );
      try {
        await db.execute(
          "ALTER TABLE nodetool_workflow_versions DROP COLUMN autosave_metadata"
        );
      } catch {
        // ignore
      }
      try {
        await db.execute(
          "ALTER TABLE nodetool_workflow_versions DROP COLUMN save_type"
        );
      } catch {
        // ignore
      }
    }
  },

  // ── Create workspaces ──────────────────────────────────────────────
  {
    version: "20260113_000000",
    name: "create_workspaces",
    createsTables: ["nodetool_workspaces"],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_workspaces (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          is_default INTEGER DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_nodetool_workspaces_user_id
        ON nodetool_workspaces (user_id)
      `);
      const columns = await db.getColumns("nodetool_workflows");
      if (!columns.includes("workspace_id")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN workspace_id TEXT"
        );
      }
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_nodetool_workspaces_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_workspaces");
    }
  },

  // ── Add node_id and job_id to assets ───────────────────────────────
  {
    version: "20260124_000000",
    name: "add_node_job_fields_to_assets",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) {
        throw new Error(
          "Cannot apply 20260124_000000: table nodetool_assets does not exist."
        );
      }
      if (!(await db.columnExists("nodetool_assets", "node_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN node_id TEXT DEFAULT NULL"
        );
      }
      if (!(await db.columnExists("nodetool_assets", "job_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN job_id TEXT DEFAULT NULL"
        );
      }
      if (
        !(await db.columnExists("nodetool_assets", "node_id")) ||
        !(await db.columnExists("nodetool_assets", "job_id"))
      ) {
        throw new Error(
          "Migration 20260124_000000 did not establish node_id and job_id on nodetool_assets."
        );
      }
    },
    async down(db) {
      try {
        await db.execute("ALTER TABLE nodetool_assets DROP COLUMN job_id");
      } catch {
        // ignore
      }
      try {
        await db.execute("ALTER TABLE nodetool_assets DROP COLUMN node_id");
      } catch {
        // ignore
      }
    }
  },

  // ── Add execution state to jobs ────────────────────────────────────
  {
    version: "20260125_000000",
    name: "add_execution_state_to_jobs",
    createsTables: [],
    modifiesTables: ["nodetool_jobs"],
    async up(db) {
      const newColumns: [string, string][] = [
        ["status", "TEXT"],
        ["updated_at", "TEXT"],
        ["suspended_node_id", "TEXT"],
        ["suspension_reason", "TEXT"],
        ["suspension_state_json", "TEXT"],
        ["suspension_metadata_json", "TEXT"],
        ["completed_at", "TEXT"],
        ["failed_at", "TEXT"],
        ["error_message", "TEXT"],
        ["execution_strategy", "TEXT"],
        ["execution_id", "TEXT"],
        ["worker_id", "TEXT"],
        ["heartbeat_at", "TEXT"],
        ["retry_count", "INTEGER DEFAULT 0"],
        ["max_retries", "INTEGER DEFAULT 3"],
        ["metadata_json", "TEXT"],
        ["version", "INTEGER DEFAULT 0"]
      ];
      for (const [colName, colType] of newColumns) {
        if (!(await db.columnExists("nodetool_jobs", colName))) {
          await db.execute(
            `ALTER TABLE nodetool_jobs ADD COLUMN ${colName} ${colType}`
          );
        }
      }
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_status ON nodetool_jobs(status)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_updated ON nodetool_jobs(updated_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_worker ON nodetool_jobs(worker_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_heartbeat ON nodetool_jobs(heartbeat_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_recovery ON nodetool_jobs(status, heartbeat_at)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_job_recovery");
      await db.execute("DROP INDEX IF EXISTS idx_job_heartbeat");
      await db.execute("DROP INDEX IF EXISTS idx_job_worker");
      await db.execute("DROP INDEX IF EXISTS idx_job_updated");
      await db.execute("DROP INDEX IF EXISTS idx_job_status");
      const columns = [
        "status",
        "version",
        "metadata_json",
        "max_retries",
        "retry_count",
        "heartbeat_at",
        "worker_id",
        "execution_id",
        "execution_strategy",
        "error_message",
        "failed_at",
        "completed_at",
        "suspension_metadata_json",
        "suspension_state_json",
        "suspension_reason",
        "suspended_node_id",
        "updated_at"
      ];
      for (const col of columns) {
        try {
          if (await db.columnExists("nodetool_jobs", col)) {
            await db.execute(`ALTER TABLE nodetool_jobs DROP COLUMN ${col}`);
          }
        } catch {
          // SQLite < 3.35 doesn't support DROP COLUMN
        }
      }
    }
  },

  // ── Add html_app to workflows ──────────────────────────────────────
  {
    version: "20260127_000000",
    name: "add_html_app_to_workflows",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      const columns = await db.getColumns("nodetool_workflows");
      if (!columns.includes("html_app")) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN html_app TEXT"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Add updated_at to assets ───────────────────────────────────────
  {
    version: "20260201_000000",
    name: "add_updated_at_to_assets",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      const columns = await db.getColumns("nodetool_assets");
      if (!columns.includes("updated_at")) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN updated_at TEXT"
        );
        await db.execute(
          "UPDATE nodetool_assets SET updated_at = created_at WHERE updated_at IS NULL"
        );
      }
    },
    async down() {
      // no-op
    }
  },

  // ── Create settings ─────────────────────────────────────────────────
  {
    version: "20260401_000000",
    name: "create_settings",
    createsTables: ["nodetool_settings"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_settings (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          description TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_user_key
        ON nodetool_settings (user_id, key)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_settings_user_id
        ON nodetool_settings (user_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_settings_user_key");
      await db.execute("DROP INDEX IF EXISTS idx_settings_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_settings");
    }
  },

  // ── Ensure schema columns match current Drizzle models ─────────────
  {
    version: "20260430_000000",
    name: "add_current_schema_missing_columns",
    createsTables: [],
    modifiesTables: [
      "nodetool_workflows",
      "nodetool_jobs",
      "nodetool_messages",
      "nodetool_threads",
      "nodetool_assets",
      "nodetool_secrets",
      "nodetool_workspaces",
      "nodetool_workflow_versions",
      "nodetool_oauth_credentials",
      "run_node_state",
      "nodetool_predictions",
      "run_events",
      "run_leases",
      "nodetool_team_tasks",
      "nodetool_settings"
    ],
    async up(db) {
      const tableColumns = {
        nodetool_workflows: {
          id: "TEXT",
          user_id: "TEXT",
          name: "TEXT",
          tool_name: "TEXT",
          description: "TEXT",
          tags: "TEXT",
          thumbnail: "TEXT",
          thumbnail_url: "TEXT",
          graph: "TEXT",
          settings: "TEXT",
          package_name: "TEXT",
          path: "TEXT",
          run_mode: "TEXT",
          workspace_id: "TEXT",
          html_app: "TEXT",
          app_doc: "TEXT",
          receive_clipboard: "INTEGER",
          access: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_jobs: {
          id: "TEXT",
          user_id: "TEXT",
          job_type: "TEXT",
          workflow_id: "TEXT",
          status: "TEXT",
          name: "TEXT",
          graph: "TEXT",
          params: "TEXT",
          worker_id: "TEXT",
          heartbeat_at: "TEXT",
          started_at: "TEXT",
          finished_at: "TEXT",
          completed_at: "TEXT",
          failed_at: "TEXT",
          error: "TEXT",
          error_message: "TEXT",
          cost: "REAL",
          logs: "TEXT",
          retry_count: "INTEGER",
          max_retries: "INTEGER",
          version: "INTEGER",
          suspended_node_id: "TEXT",
          suspension_reason: "TEXT",
          suspension_state_json: "TEXT",
          suspension_metadata_json: "TEXT",
          execution_strategy: "TEXT",
          execution_id: "TEXT",
          metadata_json: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_messages: {
          id: "TEXT",
          user_id: "TEXT",
          thread_id: "TEXT",
          role: "TEXT",
          name: "TEXT",
          content: "TEXT",
          tool_calls: "TEXT",
          tool_call_id: "TEXT",
          input_files: "TEXT",
          output_files: "TEXT",
          provider: "TEXT",
          model: "TEXT",
          cost: "REAL",
          workflow_id: "TEXT",
          graph: "TEXT",
          tools: "TEXT",
          collections: "TEXT",
          agent_mode: "INTEGER",
          help_mode: "INTEGER",
          agent_execution_id: "TEXT",
          execution_event_type: "TEXT",
          workflow_target: "TEXT",
          media_generation: "TEXT",
          created_at: "TEXT"
        },
        nodetool_threads: {
          id: "TEXT",
          user_id: "TEXT",
          title: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_assets: {
          id: "TEXT",
          user_id: "TEXT",
          parent_id: "TEXT",
          file_id: "TEXT",
          name: "TEXT",
          content_type: "TEXT",
          size: "REAL",
          duration: "REAL",
          metadata: "TEXT",
          workflow_id: "TEXT",
          node_id: "TEXT",
          job_id: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_secrets: {
          id: "TEXT",
          user_id: "TEXT",
          key: "TEXT",
          encrypted_value: "TEXT",
          description: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_workspaces: {
          id: "TEXT",
          user_id: "TEXT",
          name: "TEXT",
          path: "TEXT",
          is_default: "INTEGER",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_workflow_versions: {
          id: "TEXT",
          workflow_id: "TEXT",
          user_id: "TEXT",
          name: "TEXT",
          description: "TEXT",
          graph: "TEXT",
          version: "INTEGER",
          save_type: "TEXT",
          autosave_metadata: "TEXT",
          created_at: "TEXT"
        },
        nodetool_oauth_credentials: {
          id: "TEXT",
          user_id: "TEXT",
          provider: "TEXT",
          account_id: "TEXT",
          encrypted_access_token: "TEXT",
          encrypted_refresh_token: "TEXT",
          username: "TEXT",
          token_type: "TEXT",
          scope: "TEXT",
          received_at: "TEXT",
          expires_at: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        run_node_state: {
          id: "TEXT",
          run_id: "TEXT",
          node_id: "TEXT",
          status: "TEXT",
          attempt: "INTEGER",
          scheduled_at: "TEXT",
          started_at: "TEXT",
          completed_at: "TEXT",
          failed_at: "TEXT",
          suspended_at: "TEXT",
          updated_at: "TEXT",
          last_error: "TEXT",
          retryable: "INTEGER",
          suspension_reason: "TEXT",
          resume_state_json: "TEXT",
          outputs_json: "TEXT"
        },
        nodetool_predictions: {
          id: "TEXT",
          user_id: "TEXT",
          node_id: "TEXT",
          provider: "TEXT",
          model: "TEXT",
          workflow_id: "TEXT",
          error: "TEXT",
          logs: "TEXT",
          status: "TEXT",
          cost: "REAL",
          input_tokens: "INTEGER",
          output_tokens: "INTEGER",
          total_tokens: "INTEGER",
          cached_tokens: "INTEGER",
          reasoning_tokens: "INTEGER",
          created_at: "TEXT",
          started_at: "TEXT",
          completed_at: "TEXT",
          duration: "REAL",
          hardware: "TEXT",
          input_size: "INTEGER",
          output_size: "INTEGER",
          parameters: "TEXT",
          metadata: "TEXT"
        },
        run_events: {
          id: "TEXT",
          run_id: "TEXT",
          seq: "INTEGER",
          event_type: "TEXT",
          event_time: "TEXT",
          node_id: "TEXT",
          payload: "TEXT"
        },
        run_leases: {
          run_id: "TEXT",
          worker_id: "TEXT",
          acquired_at: "TEXT",
          expires_at: "TEXT"
        },
        nodetool_team_tasks: {
          id: "TEXT",
          team_id: "TEXT",
          title: "TEXT",
          description: "TEXT",
          status: "TEXT",
          created_by: "TEXT",
          claimed_by: "TEXT",
          depends_on: "TEXT",
          required_skills: "TEXT",
          priority: "INTEGER",
          artifacts: "TEXT",
          parent_task_id: "TEXT",
          result: "TEXT",
          failure_reason: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        },
        nodetool_settings: {
          id: "TEXT",
          user_id: "TEXT",
          key: "TEXT",
          value: "TEXT",
          description: "TEXT",
          created_at: "TEXT",
          updated_at: "TEXT"
        }
      } satisfies Record<string, Record<string, string>>;

      for (const [tableName, columns] of Object.entries(tableColumns)) {
        if (!(await db.tableExists(tableName))) {
          continue;
        }
        for (const [columnName, columnType] of Object.entries(columns)) {
          if (!(await db.columnExists(tableName, columnName))) {
            await db.execute(
              `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`
            );
          }
        }
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Create timeline_sequences ──────────────────────────────────────
  {
    version: "20260505_000000",
    name: "create_timeline_sequences",
    createsTables: ["timeline_sequences"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS timeline_sequences (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          workflow_id TEXT,
          name TEXT NOT NULL,
          fps INTEGER NOT NULL DEFAULT 30,
          width INTEGER NOT NULL DEFAULT 1920,
          height INTEGER NOT NULL DEFAULT 1080,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          document TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_timeline_sequence_user
        ON timeline_sequences (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_timeline_sequence_project
        ON timeline_sequences (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_timeline_sequence_updated
        ON timeline_sequences (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_timeline_sequence_user");
      await db.execute("DROP INDEX IF EXISTS idx_timeline_sequence_project");
      await db.execute("DROP INDEX IF EXISTS idx_timeline_sequence_updated");
      await db.execute("DROP TABLE IF EXISTS timeline_sequences");
    }
  },

  // ── Create image_documents ──────────────────────────────────────
  {
    version: "20260509_000000",
    name: "create_image_documents",
    createsTables: ["image_documents"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS image_documents (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          workflow_id TEXT,
          name TEXT NOT NULL,
          width INTEGER NOT NULL DEFAULT 1024,
          height INTEGER NOT NULL DEFAULT 1024,
          background_color TEXT NOT NULL DEFAULT '#ffffff',
          document TEXT NOT NULL,
          thumbnail_asset_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_image_document_user
        ON image_documents (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_image_document_project
        ON image_documents (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_image_document_updated
        ON image_documents (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_image_document_user");
      await db.execute("DROP INDEX IF EXISTS idx_image_document_project");
      await db.execute("DROP INDEX IF EXISTS idx_image_document_updated");
      await db.execute("DROP TABLE IF EXISTS image_documents");
    }
  },

  // ── Add unit-based billing columns to predictions ───────────────────
  // Lets non-token providers (FAL image/video/audio generation, etc.) record
  // how an estimated cost was derived: cost = unit_price * quantity (currency).
  {
    version: "20260529_000000",
    name: "add_prediction_billing_fields",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      const columns = {
        billing_unit: "TEXT",
        quantity: "REAL",
        unit_price: "REAL",
        currency: "TEXT"
      } satisfies Record<string, string>;
      if (!(await db.tableExists("nodetool_predictions"))) return;
      for (const [columnName, columnType] of Object.entries(columns)) {
        if (!(await db.columnExists("nodetool_predictions", columnName))) {
          await db.execute(
            `ALTER TABLE nodetool_predictions ADD COLUMN ${columnName} ${columnType}`
          );
        }
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Add node_type to predictions ───────────────────────────────
  {
    version: "20260531_000000",
    name: "add_prediction_node_type",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (!(await db.tableExists("nodetool_predictions"))) return;
      if (!(await db.columnExists("nodetool_predictions", "node_type"))) {
        await db.execute(
          `ALTER TABLE nodetool_predictions ADD COLUMN node_type TEXT NOT NULL DEFAULT ''`
        );
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Add provider_request_id for cost reconciliation ────────────
  // Lets the runner refine an estimated provider cost into the actual billed
  // amount by looking the charge up via the provider's request id (e.g. FAL).
  {
    version: "20260601_000000",
    name: "add_prediction_provider_request_id",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (!(await db.tableExists("nodetool_predictions"))) return;
      if (
        !(await db.columnExists("nodetool_predictions", "provider_request_id"))
      ) {
        await db.execute(
          `ALTER TABLE nodetool_predictions ADD COLUMN provider_request_id TEXT`
        );
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Link rendered videos back to their source timeline ───────────
  // A video exported from the timeline editor stores the sequence id here so
  // "edit" on the video can reopen its underlying timeline.
  {
    version: "20260601_000001",
    name: "add_timeline_id_to_assets",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "timeline_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN timeline_id TEXT"
        );
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Promote the sketch→asset link to a first-class column ────────
  // The sketch document backing an image asset used to live in the asset's
  // `metadata` JSON under `sketchDocumentId`. Hoist it into a dedicated
  // `sketch_document_id` column and backfill existing rows from metadata.
  {
    version: "20260602_000000",
    name: "add_sketch_document_id_to_assets",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "sketch_document_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN sketch_document_id TEXT"
        );
      }
      // Backfill from the legacy metadata key. `metadata` is stored as JSON
      // text in both dialects, so extract dialect-appropriately.
      const extract =
        db.dbType === "postgres"
          ? "metadata::json->>'sketchDocumentId'"
          : "json_extract(metadata, '$.sketchDocumentId')";
      await db.execute(
        `UPDATE nodetool_assets
           SET sketch_document_id = ${extract}
         WHERE sketch_document_id IS NULL
           AND metadata IS NOT NULL
           AND ${extract} IS NOT NULL`
      );
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Create worker_profiles and worker_instances ─────────────────────
  // GPU-worker provisioning is DB-native: profiles are declarative presets,
  // instances are ephemeral, billing-sensitive live handles. See spec §5.
  {
    version: "20260608_000000",
    name: "create_worker_tables",
    createsTables: ["worker_profiles", "worker_instances"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS worker_profiles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          target TEXT NOT NULL,
          image TEXT NOT NULL,
          spec TEXT NOT NULL,
          token_policy TEXT NOT NULL,
          idle_timeout_minutes INTEGER,
          max_lifetime_minutes INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_profiles_name
        ON worker_profiles (name)
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS worker_instances (
          id TEXT PRIMARY KEY,
          profile_name TEXT NOT NULL,
          target TEXT NOT NULL,
          provider_ref TEXT NOT NULL,
          ws_url TEXT NOT NULL,
          encrypted_token TEXT,
          status TEXT NOT NULL,
          attached_to TEXT,
          created_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL,
          estimated_cost_usd REAL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_worker_instances_status
        ON worker_instances (status)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_worker_instances_profile_name
        ON worker_instances (profile_name)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_worker_instances_profile_name"
      );
      await db.execute("DROP INDEX IF EXISTS idx_worker_instances_status");
      await db.execute("DROP TABLE IF EXISTS worker_instances");
      await db.execute("DROP INDEX IF EXISTS idx_worker_profiles_name");
      await db.execute("DROP TABLE IF EXISTS worker_profiles");
    }
  },

  // ── Add provider_session to messages ───────────────────────────────
  // Durable per-message continuation token (ProviderSession) so session-based
  // providers (Claude Agent SDK, future OpenAI Responses) resume an upstream
  // conversation across turns instead of replaying the whole transcript.
  // Dialect-agnostic: runs for both SQLite and Postgres via the runner.
  {
    version: "20260624_000000",
    name: "add_provider_session_to_messages",
    createsTables: [],
    modifiesTables: ["nodetool_messages"],
    async up(db) {
      if (!(await db.tableExists("nodetool_messages"))) return;
      if (!(await db.columnExists("nodetool_messages", "provider_session"))) {
        await db.execute(
          "ALTER TABLE nodetool_messages ADD COLUMN provider_session TEXT"
        );
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Scope chat threads to a workflow ───────────────────────────────
  // Threads gain a nullable `workflow_id` so the node editor can list only
  // the conversations for the open workflow and reopen the last one. Null
  // means workflow-agnostic (e.g. the global chat).
  {
    version: "20260701_000001",
    name: "add_workflow_id_to_threads",
    createsTables: [],
    modifiesTables: ["nodetool_threads"],
    async up(db) {
      if (!(await db.tableExists("nodetool_threads"))) return;
      if (!(await db.columnExists("nodetool_threads", "workflow_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_threads ADD COLUMN workflow_id TEXT"
        );
      }
      await db.execute(
        `CREATE INDEX IF NOT EXISTS idx_threads_user_workflow
         ON nodetool_threads (user_id, workflow_id)`
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_threads_user_workflow");
    }
  },

  // ── Add app_doc to workflows ───────────────────────────────────────
  // First-class storage for the app-builder document (Puck layout + bindings),
  // replacing the legacy `settings.__appbuilder__` JSON string.
  // Dialect-agnostic: runs for both SQLite and Postgres via the runner.
  //
  // Version note: this migration originally shipped as `20260701_000000`,
  // which collided with `add_workflow_id_to_threads` — that version had
  // already been recorded as applied on existing databases, so the runner
  // (which tracks by version string) silently skipped app_doc and the column
  // was never created. Renumbered to a unique, never-applied version so the
  // migration runs everywhere; the `columnExists` guard keeps it idempotent
  // on databases where the column was already added out of band.
  {
    version: "20260705_000000",
    name: "add_app_doc_to_workflows",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "app_doc"))) {
        await db.execute(
          "ALTER TABLE nodetool_workflows ADD COLUMN app_doc TEXT"
        );
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Create trigger_registrations ───────────────────────────────────
  {
    version: "20260710_000000",
    name: "create_trigger_registrations",
    createsTables: ["trigger_registrations"],
    modifiesTables: [],
    async up(db) {
      if (await db.tableExists("trigger_registrations")) return;
      await db.execute(`
        CREATE TABLE IF NOT EXISTS trigger_registrations (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          workflow_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          config_json TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          cursor TEXT,
          last_fired_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_trigger_reg_workflow
        ON trigger_registrations(workflow_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_trigger_reg_kind_enabled
        ON trigger_registrations(kind, enabled)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_trigger_reg_workflow_node
        ON trigger_registrations(workflow_id, node_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_trigger_reg_workflow");
      await db.execute("DROP INDEX IF EXISTS idx_trigger_reg_kind_enabled");
      await db.execute("DROP INDEX IF EXISTS idx_trigger_reg_workflow_node");
      await db.execute("DROP TABLE IF EXISTS trigger_registrations");
    }
  },

  // ── Create workflow sharing tables ─────────────────────────────────
  {
    version: "20260711_000000",
    name: "create_workflow_sharing_tables",
    createsTables: [
      "nodetool_workflow_collaborators",
      "nodetool_workflow_shares"
    ],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_workflow_collaborators (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'viewer',
          invited_by TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_wcol_workflow_user
        ON nodetool_workflow_collaborators(workflow_id, user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_wcol_user_id
        ON nodetool_workflow_collaborators(user_id)
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_workflow_shares (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          token TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'viewer',
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_wshare_token
        ON nodetool_workflow_shares(token)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_wshare_workflow_id
        ON nodetool_workflow_shares(workflow_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_wcol_workflow_user");
      await db.execute("DROP INDEX IF EXISTS idx_wcol_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_workflow_collaborators");
      await db.execute("DROP INDEX IF EXISTS idx_wshare_token");
      await db.execute("DROP INDEX IF EXISTS idx_wshare_workflow_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_workflow_shares");
    }
  },

  // ── Create storyboards ──────────────────────────────────────
  {
    version: "20260718_000000",
    name: "create_storyboards",
    createsTables: ["storyboards"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS storyboards (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          document TEXT NOT NULL,
          timeline_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_storyboard_user
        ON storyboards (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_storyboard_project
        ON storyboards (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_storyboard_updated
        ON storyboards (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_storyboard_user");
      await db.execute("DROP INDEX IF EXISTS idx_storyboard_project");
      await db.execute("DROP INDEX IF EXISTS idx_storyboard_updated");
      await db.execute("DROP TABLE IF EXISTS storyboards");
    }
  },

  // ── Create scripts ──────────────────────────────────────────
  {
    version: "20260719_000000",
    name: "create_scripts",
    createsTables: ["scripts"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS scripts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          document TEXT NOT NULL,
          timeline_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_script_user
        ON scripts (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_script_project
        ON scripts (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_script_updated
        ON scripts (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_script_user");
      await db.execute("DROP INDEX IF EXISTS idx_script_project");
      await db.execute("DROP INDEX IF EXISTS idx_script_updated");
      await db.execute("DROP TABLE IF EXISTS scripts");
    }
  },

  // ── Create thread_memories ──────────────────────────────────────────
  // Durable, per-conversation memory. Rows are scoped to a chat thread and
  // can reference assets (generated images/videos) so an agent can record
  // and reuse the media it produces across a creative project.
  //
  // Superseded by 20260827_000001, which drops the thread boundary and
  // renames the table. This one keeps writing the shape it was written
  // against — a migration is history, not a description of today's schema.
  {
    version: "20260722_000000",
    name: "create_thread_memories",
    createsTables: ["nodetool_thread_memories"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_thread_memories (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'note',
          title TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          resources TEXT,
          metadata TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_thread_memory_thread_created
        ON nodetool_thread_memories (thread_id, created_at)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_thread_memory_user
        ON nodetool_thread_memories (user_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_thread_memory_thread_created");
      await db.execute("DROP INDEX IF EXISTS idx_thread_memory_user");
      await db.execute("DROP TABLE IF EXISTS nodetool_thread_memories");
    }
  },

  // ── Create applications ─────────────────────────────────────────────
  // Mini apps get their own identity. Before this, an app *was* a workflow
  // (`workflow.app_doc`), so it could expose exactly one operation and had no
  // history. An application row owns a UI document plus typed bindings, and
  // each binding names a workflow.
  {
    version: "20260725_000000",
    name: "create_applications",
    createsTables: ["applications", "application_versions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS applications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          document TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_user
        ON applications (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_project
        ON applications (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_updated
        ON applications (updated_at)
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS application_versions (
          id TEXT PRIMARY KEY,
          application_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          document TEXT NOT NULL,
          capabilities TEXT NOT NULL,
          released INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_version_app
        ON application_versions (application_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_version_released
        ON application_versions (released)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_application_version_released");
      await db.execute("DROP INDEX IF EXISTS idx_application_version_app");
      await db.execute("DROP TABLE IF EXISTS application_versions");
      await db.execute("DROP INDEX IF EXISTS idx_application_updated");
      await db.execute("DROP INDEX IF EXISTS idx_application_project");
      await db.execute("DROP INDEX IF EXISTS idx_application_user");
      await db.execute("DROP TABLE IF EXISTS applications");
    }
  },

  // ── Add revision to the resource document tables ────────────────────
  // Mini-app resource bindings hand widgets a `ResourceRef { kind, id,
  // revision }`. A write carrying a stale revision is rejected, so an
  // interactive editing widget cannot silently clobber a concurrent edit.
  {
    version: "20260725_000001",
    name: "add_revision_to_resource_documents",
    createsTables: [],
    modifiesTables: ["timeline_sequences", "storyboards", "image_documents"],
    async up(db) {
      for (const table of [
        "timeline_sequences",
        "storyboards",
        "image_documents"
      ]) {
        if (!(await db.columnExists(table, "revision"))) {
          await db.execute(
            `ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`
          );
        }
      }
    },
    async down(db) {
      for (const table of [
        "timeline_sequences",
        "storyboards",
        "image_documents"
      ]) {
        if (await db.columnExists(table, "revision")) {
          await db.execute(`ALTER TABLE ${table} DROP COLUMN revision`);
        }
      }
    }
  },

  // ── Create application budgets and the invocation ledger ────────────
  // A published app runs on the creator's secrets, so runs are checked against
  // a hard budget before the job is created and settled from the run's actual
  // provider cost afterwards. The ledger doubles as release telemetry, keyed by
  // (application_id, invocation_id).
  {
    version: "20260725_000002",
    name: "create_application_budgets",
    createsTables: ["application_budgets", "application_invocations"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS application_budgets (
          application_id TEXT PRIMARY KEY,
          period TEXT NOT NULL DEFAULT 'month',
          max_usd REAL,
          max_invocations INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS application_invocations (
          id TEXT PRIMARY KEY,
          application_id TEXT NOT NULL,
          version INTEGER,
          invocation_id TEXT NOT NULL,
          operation_id TEXT NOT NULL DEFAULT '',
          estimated_usd REAL NOT NULL DEFAULT 0,
          actual_usd REAL,
          status TEXT NOT NULL DEFAULT 'running',
          created_at TEXT NOT NULL,
          settled_at TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_invocation_app
        ON application_invocations (application_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_invocation_created
        ON application_invocations (created_at)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_invocation_invocation
        ON application_invocations (invocation_id)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_application_invocation_invocation"
      );
      await db.execute(
        "DROP INDEX IF EXISTS idx_application_invocation_created"
      );
      await db.execute("DROP INDEX IF EXISTS idx_application_invocation_app");
      await db.execute("DROP TABLE IF EXISTS application_invocations");
      await db.execute("DROP TABLE IF EXISTS application_budgets");
    }
  },

  // ── Pin the graphs an application release runs ──────────────────────
  // A release used to copy the draft document and nothing else, so it ran
  // whatever the workflow happened to hold at run time. Publishing now freezes
  // each referenced workflow's graph onto the snapshot.
  {
    version: "20260726_000000",
    name: "add_workflow_graphs_to_application_versions",
    createsTables: [],
    modifiesTables: ["application_versions"],
    async up(db) {
      if (!(await db.columnExists("application_versions", "workflow_graphs"))) {
        await db.execute(
          "ALTER TABLE application_versions ADD COLUMN workflow_graphs TEXT"
        );
      }
    },
    async down() {
      // SQLite cannot drop a column on older engines; the column is nullable
      // and unread by prior code, so leaving it is harmless.
    }
  },

  // ── Operational safety columns on trigger_registrations ────────────
  // A trigger that fails every time used to keep firing forever. These
  // columns hold the counters the dispatcher settles against so it can
  // disarm a registration and say why (PRD O1), plus the two bounds a
  // registration may carry (F8).
  {
    version: "20260726_000001",
    name: "add_trigger_registration_safety_columns",
    createsTables: [],
    modifiesTables: ["trigger_registrations"],
    async up(db) {
      if (!(await db.tableExists("trigger_registrations"))) return;
      const columns: Array<[string, string]> = [
        ["disabled_reason", "TEXT"],
        ["consecutive_failures", "INTEGER NOT NULL DEFAULT 0"],
        ["run_count", "INTEGER NOT NULL DEFAULT 0"],
        ["expires_at", "TEXT"],
        ["max_runs", "INTEGER"]
      ];
      for (const [name, type] of columns) {
        if (await db.columnExists("trigger_registrations", name)) continue;
        await db.execute(
          `ALTER TABLE trigger_registrations ADD COLUMN ${name} ${type}`
        );
      }
    },
    async down() {
      // no-op: SQLite cannot drop columns portably, and leaving them is inert.
    }
  },

  // ── Lift workflow.app_doc into the applications table ───────────────
  // An app used to live on the workflow that hosted it. Every stored
  // `app_doc` becomes an application row of its own and the column is
  // cleared; the column itself is dropped a release later, once old clients
  // that still read it have upgraded.
  //
  // A workflow that was already turned into an application by
  // `create({ fromWorkflowId })` has a fork in the wild: two documents, the
  // application's possibly newer. The application wins — its draft is left
  // untouched — and the `app_doc` is written as an unreleased
  // `application_versions` row so the divergent copy shows up in the app's
  // version history instead of vanishing.
  //
  // Idempotent by construction: a lifted workflow's `app_doc` is NULL, so a
  // second run sees nothing to migrate.
  {
    version: "20260726_000002",
    name: "lift_workflow_app_docs_to_applications",
    createsTables: [],
    modifiesTables: [
      "nodetool_workflows",
      "applications",
      "application_versions"
    ],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.tableExists("applications"))) return;
      if (!(await db.columnExists("nodetool_workflows", "app_doc"))) return;

      const hosts = await db.fetchall(
        `SELECT id, user_id, name, description, app_doc, created_at, updated_at
           FROM nodetool_workflows
          WHERE app_doc IS NOT NULL AND app_doc <> ''`
      );
      if (hosts.length === 0) return;

      // Which application already binds which workflow. Read once and matched
      // in memory so the migration needs no dialect-specific JSON operators.
      const existing = await db.fetchall(
        "SELECT id, document, created_at FROM applications"
      );
      const appsByWorkflow = new Map<string, string>();
      for (const row of [...existing].sort(
        (a, b) =>
          String(a.created_at ?? "").localeCompare(
            String(b.created_at ?? "")
          ) || String(a.id).localeCompare(String(b.id))
      )) {
        for (const workflowId of boundWorkflowIds(row.document)) {
          if (!appsByWorkflow.has(workflowId)) {
            appsByWorkflow.set(workflowId, String(row.id));
          }
        }
      }

      for (const host of hosts) {
        const workflowId = String(host.id);
        const document = liftLegacyAppDoc({
          id: workflowId,
          app_doc: host.app_doc
        });
        const now = new Date().toISOString();

        if (document) {
          const applicationId = appsByWorkflow.get(workflowId);
          if (applicationId) {
            // The application wins. Archive the fork as an unreleased version.
            const highest = await db.fetchone(
              "SELECT MAX(version) AS value FROM application_versions WHERE application_id = ?",
              [applicationId]
            );
            const nextVersion = Number(highest?.value ?? 0) + 1;
            await db.execute(
              `INSERT INTO application_versions
                 (id, application_id, version, document, capabilities, released, created_at)
               VALUES (?, ?, ?, ?, ?, 0, ?)`,
              [
                newRowId(),
                applicationId,
                nextVersion,
                JSON.stringify(document),
                capabilitiesOf(document),
                now
              ]
            );
          } else {
            const createdId = newRowId();
            await db.execute(
              `INSERT INTO applications
                 (id, user_id, project_id, name, description, document, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                createdId,
                String(host.user_id ?? ""),
                "default",
                String(host.name || "Untitled app"),
                String(host.description ?? ""),
                JSON.stringify(document),
                String(host.created_at ?? now),
                String(host.updated_at ?? now)
              ]
            );
            appsByWorkflow.set(workflowId, createdId);
          }
        }

        // Cleared whether or not the document parsed: an `app_doc` no code
        // reads and no parser accepts is not worth carrying forward.
        await db.execute(
          "UPDATE nodetool_workflows SET app_doc = NULL WHERE id = ?",
          [workflowId]
        );
      }
    },
    async down() {
      // no-op: the lifted documents are the canonical copy now, and pushing
      // them back onto workflows would resurrect the storage this removes.
    }
  },

  // ── Tie an application's children to the application ────────────────
  // `application_versions`, `application_invocations` and
  // `application_budgets` referenced `applications.id` by convention only:
  // no foreign key, no owner of their own. Deleting an app removed the parent
  // row and left the children behind, and an application id is
  // client-supplied — so recreating a deleted id handed the previous owner's
  // snapshots, ledger and budget to whoever claimed it next.
  //
  // Orphans are removed, the children gain the owner they were written for,
  // duplicate versions are collapsed so `(application_id, version)` can be
  // unique, and the tables get real ON DELETE CASCADE foreign keys.
  {
    version: "20260801_000000",
    name: "cascade_and_own_application_children",
    createsTables: [],
    modifiesTables: [
      "application_versions",
      "application_invocations",
      "application_budgets"
    ],
    async up(db) {
      if (!(await db.tableExists("applications"))) return;

      const children = [
        "application_versions",
        "application_invocations",
        "application_budgets"
      ];
      const present: string[] = [];
      for (const table of children) {
        if (await db.tableExists(table)) present.push(table);
      }

      // Children whose parent is already gone. These are exactly the rows a
      // recreated id would inherit.
      for (const table of present) {
        await db.execute(
          `DELETE FROM ${table}
            WHERE application_id NOT IN (SELECT id FROM applications)`
        );
      }

      // Ownership, backfilled from the parent.
      for (const table of ["application_versions", "application_invocations"]) {
        if (!present.includes(table)) continue;
        if (!(await db.columnExists(table, "user_id"))) {
          await db.execute(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
        }
        await db.execute(
          `UPDATE ${table}
              SET user_id = (
                SELECT user_id FROM applications
                 WHERE applications.id = ${table}.application_id
              )
            WHERE user_id IS NULL`
        );
      }

      if (present.includes("application_versions")) {
        await dedupeApplicationVersions(db);
        await db.execute(
          `CREATE UNIQUE INDEX IF NOT EXISTS idx_application_version_app_version
             ON application_versions (application_id, version)`
        );
      }

      for (const table of present) {
        await addApplicationForeignKey(db, table);
      }
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_application_version_app_version"
      );
      if (db.dbType !== "postgres") return;
      for (const table of [
        "application_versions",
        "application_invocations",
        "application_budgets"
      ]) {
        await db.execute(
          `ALTER TABLE IF EXISTS ${table}
             DROP CONSTRAINT IF EXISTS ${table}_application_id_fkey`
        );
      }
      // The `user_id` columns stay: SQLite cannot drop a column portably and
      // the column is inert to code that does not read it.
    }
  },

  // ── Workflow supervision opt-in on trigger_registrations ───────────
  // A trigger run can be supervised: a failing node escalates to a model
  // instead of failing the run outright. The column defaults to 0 and no
  // existing registration is touched — enabling supervision shares failure
  // context with a model, so consent is per-registration and forward-looking
  // (docs/workflow-supervisor-design.md §6.1).
  {
    version: "20260801_000001",
    name: "add_trigger_registration_supervise",
    createsTables: [],
    modifiesTables: ["trigger_registrations"],
    async up(db) {
      if (!(await db.tableExists("trigger_registrations"))) return;
      if (await db.columnExists("trigger_registrations", "supervise")) return;
      await db.execute(
        "ALTER TABLE trigger_registrations ADD COLUMN supervise INTEGER NOT NULL DEFAULT 0"
      );
    },
    async down() {
      // no-op: SQLite cannot drop columns portably, and leaving it is inert.
    }
  },

  // ── Timeline version history ───────────────────────────────────────
  // Snapshots of a timeline sequence: the document plus the render settings it
  // was written against, so restoring one restores what the editor showed.
  // `save_type` separates manual saves from autosaves and the snapshot taken
  // before a restore — only autosaves are pruned. The unique index on
  // (timeline_id, version) is what keeps two concurrent writers from minting
  // the same version number; the foreign key keeps a deleted sequence's
  // history from outliving it.
  {
    version: "20260804_000000",
    name: "create_timeline_sequence_versions",
    createsTables: ["timeline_sequence_versions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS timeline_sequence_versions (
          id TEXT PRIMARY KEY NOT NULL,
          timeline_id TEXT NOT NULL REFERENCES timeline_sequences (id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT NOT NULL DEFAULT 'manual',
          fps INTEGER NOT NULL DEFAULT 30,
          width INTEGER NOT NULL DEFAULT 1920,
          height INTEGER NOT NULL DEFAULT 1080,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          document TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_tsv_timeline ON timeline_sequence_versions (timeline_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_tsv_user ON timeline_sequence_versions (user_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_tsv_timeline_save_type_created ON timeline_sequence_versions (timeline_id, save_type, created_at)"
      );
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_tsv_timeline_version ON timeline_sequence_versions (timeline_id, version)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_tsv_timeline_version");
      await db.execute(
        "DROP INDEX IF EXISTS idx_tsv_timeline_save_type_created"
      );
      await db.execute("DROP INDEX IF EXISTS idx_tsv_user");
      await db.execute("DROP INDEX IF EXISTS idx_tsv_timeline");
      await db.execute("DROP TABLE IF EXISTS timeline_sequence_versions");
    }
  },

  // ── Stamp the machine executing a run onto its job row ─────────────
  // With more than one server instance behind the Fly proxy, a reconnecting
  // client lands on a random machine while the run lives on exactly one. The
  // row records which, so the upgrade can be replayed to the owner and a
  // cancel can be addressed at it. Null everywhere on a single-machine
  // deployment, where the column is inert.
  {
    version: "20260805_000000",
    name: "add_runner_instance_to_jobs",
    createsTables: [],
    modifiesTables: ["nodetool_jobs"],
    async up(db) {
      if (!(await db.tableExists("nodetool_jobs"))) return;
      if (await db.columnExists("nodetool_jobs", "runner_instance")) return;
      await db.execute(
        "ALTER TABLE nodetool_jobs ADD COLUMN runner_instance TEXT"
      );
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Sketch version history ─────────────────────────────────────────
  // Snapshots of an image document: the document plus the canvas settings it
  // was written against, so restoring one restores what the editor showed.
  // `save_type` separates manual saves from autosaves and the snapshot taken
  // before a restore — only autosaves are pruned. The unique index on
  // (image_document_id, version) is what keeps two concurrent writers from
  // minting the same version number; the foreign key keeps a deleted
  // document's history from outliving it.
  {
    version: "20260805_000001",
    name: "create_image_document_versions",
    createsTables: ["image_document_versions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS image_document_versions (
          id TEXT PRIMARY KEY NOT NULL,
          image_document_id TEXT NOT NULL REFERENCES image_documents (id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT NOT NULL DEFAULT 'manual',
          width INTEGER NOT NULL DEFAULT 1024,
          height INTEGER NOT NULL DEFAULT 1024,
          background_color TEXT NOT NULL DEFAULT '#ffffff',
          document TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_idv_document ON image_document_versions (image_document_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_idv_user ON image_document_versions (user_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_idv_document_save_type_created ON image_document_versions (image_document_id, save_type, created_at)"
      );
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_idv_document_version ON image_document_versions (image_document_id, version)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_idv_document_version");
      await db.execute(
        "DROP INDEX IF EXISTS idx_idv_document_save_type_created"
      );
      await db.execute("DROP INDEX IF EXISTS idx_idv_user");
      await db.execute("DROP INDEX IF EXISTS idx_idv_document");
      await db.execute("DROP TABLE IF EXISTS image_document_versions");
    }
  },

  // ── User credits and subscription plans ────────────────────────────
  // The Studio product's billing veneer. The ledger holds grants only
  // (plan accruals, top-ups, adjustments); spend already lives in
  // nodetool_predictions, so balance = sum(delta) - spend-in-credits.
  // Plan grants use the id `plan:<userId>:<periodKey>` so the lazy monthly
  // accrual is idempotent by primary key. One subscription row per user;
  // payment state stays out until a payment provider is wired in.
  {
    version: "20260806_000000",
    name: "create_credit_ledger_and_subscriptions",
    createsTables: ["nodetool_credit_ledger", "nodetool_user_subscriptions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_credit_ledger (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          delta INTEGER NOT NULL,
          kind TEXT NOT NULL,
          description TEXT,
          period_key TEXT,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON nodetool_credit_ledger (user_id)"
      );
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_user_subscriptions (
          user_id TEXT PRIMARY KEY NOT NULL,
          plan_id TEXT NOT NULL DEFAULT 'free',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_user_subscriptions");
      await db.execute("DROP INDEX IF EXISTS idx_credit_ledger_user");
      await db.execute("DROP TABLE IF EXISTS nodetool_credit_ledger");
    }
  },

  // ── Create js_scripts ───────────────────────────────────────────────
  // A JS script document: a named, user-owned script with declared ports,
  // sandbox packages, secrets and saved test cases. Distinct from `scripts`,
  // which holds video/voiceover scripts.
  {
    version: "20260812_000000",
    name: "create_js_scripts",
    createsTables: ["js_scripts"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS js_scripts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          document TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_js_script_user
        ON js_scripts (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_js_script_project
        ON js_scripts (project_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_js_script_updated
        ON js_scripts (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_js_script_user");
      await db.execute("DROP INDEX IF EXISTS idx_js_script_project");
      await db.execute("DROP INDEX IF EXISTS idx_js_script_updated");
      await db.execute("DROP TABLE IF EXISTS js_scripts");
    }
  },

  // ── Create js_script_versions ───────────────────────────────────────
  // Whole-document snapshot history for a JS script, mirroring
  // image_document_versions.
  {
    version: "20260812_000001",
    name: "create_js_script_versions",
    createsTables: ["js_script_versions"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS js_script_versions (
          id TEXT PRIMARY KEY NOT NULL,
          js_script_id TEXT NOT NULL REFERENCES js_scripts (id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          name TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT NOT NULL DEFAULT 'manual',
          document TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `);
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_jsv_script ON js_script_versions (js_script_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_jsv_user ON js_script_versions (user_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_jsv_script_save_type_created ON js_script_versions (js_script_id, save_type, created_at)"
      );
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_jsv_script_version ON js_script_versions (js_script_id, version)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_jsv_script_version");
      await db.execute("DROP INDEX IF EXISTS idx_jsv_script_save_type_created");
      await db.execute("DROP INDEX IF EXISTS idx_jsv_user");
      await db.execute("DROP INDEX IF EXISTS idx_jsv_script");
      await db.execute("DROP TABLE IF EXISTS js_script_versions");
    }
  },

  // ── Link a script back to its storyboard ────────────────────────────
  // The storyboard owns the link (it projects line text into shots); the
  // script keeps a back-pointer so "open storyboard" works from the script
  // editor, exactly like the existing timeline_id back-pointer.
  {
    version: "20260816_000000",
    name: "add_storyboard_id_to_scripts",
    createsTables: [],
    modifiesTables: ["scripts"],
    async up(db) {
      if (!(await db.tableExists("scripts"))) return;
      if (!(await db.columnExists("scripts", "storyboard_id"))) {
        await db.execute("ALTER TABLE scripts ADD COLUMN storyboard_id TEXT");
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // ── Create external_identities ──────────────────────────────────────
  // Messaging-platform accounts bound to NodeTool users. `provider` is a
  // column, so a second adapter adds a string rather than a table.
  {
    version: "20260818_000000",
    name: "create_external_identities",
    createsTables: ["external_identities"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS external_identities (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          external_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          linked_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_external_identity_provider_external
        ON external_identities (provider, external_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_external_identity_user
        ON external_identities (user_id)
      `);
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_external_identity_provider_external"
      );
      await db.execute("DROP INDEX IF EXISTS idx_external_identity_user");
      await db.execute("DROP TABLE IF EXISTS external_identities");
    }
  },

  // ── Create access_tokens ────────────────────────────────────────────
  // Revocable bearer tokens an external agent presents instead of a session.
  // Only a hash of the secret half is stored; the row id is the token's
  // public half, so verification is one indexed read.
  {
    version: "20260822_000000",
    name: "create_access_tokens",
    createsTables: ["access_tokens"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS access_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          secret_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          last_used_at TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_access_token_user
        ON access_tokens (user_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_access_token_user");
      await db.execute("DROP TABLE IF EXISTS access_tokens");
    }
  },

  // ── Create MCP OAuth tables ─────────────────────────────────────────
  // DCR clients, per-(user, client) grants, and the access/refresh tokens
  // minted for a grant. Same secret-hash scheme as access_tokens; see
  // docs/mcp-oauth-design.md § "Token model and storage".
  {
    version: "20260823_000000",
    name: "create_mcp_oauth_tables",
    createsTables: [
      "mcp_oauth_clients",
      "mcp_oauth_grants",
      "mcp_oauth_tokens"
    ],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
          id TEXT PRIMARY KEY,
          client_name TEXT NOT NULL,
          redirect_uris TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_used_at TEXT
        )
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          client_id TEXT NOT NULL,
          client_name TEXT NOT NULL,
          scope TEXT NOT NULL,
          resource TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_mcp_oauth_grant_user
        ON mcp_oauth_grants (user_id)
      `);
      await db.execute(`
        CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
          id TEXT PRIMARY KEY,
          grant_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          secret_hash TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          rotated_from TEXT,
          last_used_at TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_mcp_oauth_token_grant
        ON mcp_oauth_tokens (grant_id)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_oauth_token_rotated_from
        ON mcp_oauth_tokens (rotated_from)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_mcp_oauth_token_rotated_from");
      await db.execute("DROP INDEX IF EXISTS idx_mcp_oauth_token_grant");
      await db.execute("DROP TABLE IF EXISTS mcp_oauth_tokens");
      await db.execute("DROP INDEX IF EXISTS idx_mcp_oauth_grant_user");
      await db.execute("DROP TABLE IF EXISTS mcp_oauth_grants");
      await db.execute("DROP TABLE IF EXISTS mcp_oauth_clients");
    }
  },

  // ── Drop the unwired durable-execution tables ──────────────────────
  // `run_leases` and `run_node_state` were ported from the Python codebase
  // for a resume-from-suspension runtime that was never built. Nothing read
  // or wrote either table. The suspend/resume code they belonged to is gone;
  // these follow it.
  {
    version: "20260826_000000",
    name: "drop_run_leases_and_run_node_state",
    createsTables: [],
    modifiesTables: [],
    async up(db) {
      await db.execute("DROP INDEX IF EXISTS idx_run_leases_expires");
      await db.execute("DROP TABLE IF EXISTS run_leases");
      await db.execute("DROP INDEX IF EXISTS idx_run_node_state_run_status");
      await db.execute("DROP INDEX IF EXISTS idx_run_node_state_run_node");
      await db.execute("DROP TABLE IF EXISTS run_node_state");
    },
    async down() {
      // One-way: the tables held no data any code ever wrote.
    }
  },

  // ── Create skills ────────────────────────────────────────────────────
  // DB-backed agent skills, replacing filesystem SKILL.md files. Name and
  // description are columns (no frontmatter), content is markdown.
  {
    version: "20260827_000000",
    name: "create_skills",
    createsTables: ["skills"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS skills (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_skills_user
        ON skills (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_skills_user_name
        ON skills (user_id, name)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_skills_updated
        ON skills (updated_at)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_skills_user_name_unique
        ON skills (user_id, name)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_skills_user_name_unique");
      await db.execute("DROP INDEX IF EXISTS idx_skills_updated");
      await db.execute("DROP INDEX IF EXISTS idx_skills_user_name");
      await db.execute("DROP INDEX IF EXISTS idx_skills_user");
      await db.execute("DROP TABLE IF EXISTS skills");
    }
  },

  // ── Rename thread_memories → memories ────────────────────────────────
  // Memory stops being per-conversation. The rows are user-scoped now and
  // every thread reads all of them, so `thread_id` becomes provenance and
  // the hot index moves to (user_id, created_at). A fresh install already
  // has the new table from the create-schema DDL, so the rename is skipped.
  {
    version: "20260827_000001",
    name: "rename_thread_memories_to_memories",
    createsTables: [],
    modifiesTables: ["nodetool_memories"],
    async up(db) {
      if (await db.tableExists("nodetool_thread_memories")) {
        if (await db.tableExists("nodetool_memories")) {
          // Both present: the new table came from the create-schema DDL on a
          // database that also carries the old one. Move the rows over rather
          // than failing the rename, then retire the old table.
          await db.execute(`
            INSERT INTO nodetool_memories (
              id, user_id, thread_id, kind, title, content,
              resources, metadata, created_at, updated_at
            )
            SELECT id, user_id, thread_id, kind, title, content,
                   resources, metadata, created_at, updated_at
              FROM nodetool_thread_memories
             WHERE id NOT IN (SELECT id FROM nodetool_memories)
          `);
          await db.execute("DROP TABLE nodetool_thread_memories");
        } else {
          await db.execute(
            "ALTER TABLE nodetool_thread_memories RENAME TO nodetool_memories"
          );
        }
      }
      await db.execute("DROP INDEX IF EXISTS idx_thread_memory_thread_created");
      await db.execute("DROP INDEX IF EXISTS idx_thread_memory_user");
      // Neither table is present when a `down()` sequence has torn the schema
      // back past the create step; there is nothing to index.
      if (!(await db.tableExists("nodetool_memories"))) return;
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_memory_user_created
        ON nodetool_memories (user_id, created_at)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_memory_thread_created
        ON nodetool_memories (thread_id, created_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_memory_user_created");
      await db.execute("DROP INDEX IF EXISTS idx_memory_thread_created");
      if (!(await db.tableExists("nodetool_memories"))) return;
      await db.execute(
        "ALTER TABLE nodetool_memories RENAME TO nodetool_thread_memories"
      );
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_thread_memory_thread_created
        ON nodetool_thread_memories (thread_id, created_at)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_thread_memory_user
        ON nodetool_thread_memories (user_id)
      `);
    }
  },

  // ── Create projects ──────────────────────────────────────────────────
  // The project is the unit of the workspace. Every document table already
  // carries `project_id`; this is the row it points at. `"default"` stays the
  // loose-documents bucket and gets no row — nothing is migrated into one.
  {
    version: "20260829_000000",
    name: "create_projects",
    createsTables: ["projects"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_project_user ON projects (user_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_project_updated ON projects (updated_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_project_updated");
      await db.execute("DROP INDEX IF EXISTS idx_project_user");
      await db.execute("DROP TABLE IF EXISTS projects");
    }
  },

  // ── Attribute ledger rows to a project and a document ────────────────
  // A project's spend is the sum of the prediction rows that name it. Both
  // columns are nullable and every existing row keeps a null: a run outside a
  // project has no project, and saying so beats inventing one.
  {
    version: "20260829_000001",
    name: "add_prediction_project_attribution",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (!(await db.columnExists("nodetool_predictions", "project_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_predictions ADD COLUMN project_id TEXT"
        );
      }
      if (!(await db.columnExists("nodetool_predictions", "document_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_predictions ADD COLUMN document_id TEXT"
        );
      }
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_project
        ON nodetool_predictions (user_id, project_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_project");
      // SQLite before 3.35 cannot drop a column, and the data in these two is
      // attribution nothing else reads. Leaving them is the safe direction.
    }
  },

  // ── Create application_deployments ───────────────────────────────────
  // An app served from a hidden URL with no login. One live row per app; the
  // token is the whole secret, so it is unique across every app on the
  // server, and revoking sets `revoked_at` rather than deleting the row.
  {
    version: "20260829_000003",
    name: "create_application_deployments",
    createsTables: ["application_deployments"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS application_deployments (
          id TEXT PRIMARY KEY,
          application_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          token TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        )
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_application_deployment_app
        ON application_deployments (application_id)
      `);
      await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_application_deployment_token
        ON application_deployments (token)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_application_deployment_token");
      await db.execute("DROP INDEX IF EXISTS idx_application_deployment_app");
      await db.execute("DROP TABLE IF EXISTS application_deployments");
    }
  },

  // ── Constrain public deployment and invocation identities ───────────
  {
    version: "20260829_000004",
    name: "constrain_application_deployments_and_invocations",
    createsTables: [],
    modifiesTables: ["application_deployments", "application_invocations"],
    async up(db) {
      const revokedAt = new Date().toISOString();
      const duplicateDeployments = await db.fetchall(
        `SELECT application_id
           FROM application_deployments
          WHERE revoked_at IS NULL
          GROUP BY application_id
         HAVING COUNT(*) > 1`
      );
      for (const duplicate of duplicateDeployments) {
        const rows = await db.fetchall(
          `SELECT id
             FROM application_deployments
            WHERE application_id = ? AND revoked_at IS NULL
            ORDER BY created_at DESC, id DESC`,
          [duplicate.application_id]
        );
        for (const row of rows.slice(1)) {
          await db.execute(
            "UPDATE application_deployments SET revoked_at = ? WHERE id = ?",
            [revokedAt, row.id]
          );
        }
      }

      const duplicateInvocations = await db.fetchall(
        `SELECT application_id, invocation_id
           FROM application_invocations
          GROUP BY application_id, invocation_id
         HAVING COUNT(*) > 1`
      );
      for (const duplicate of duplicateInvocations) {
        const rows = await db.fetchall(
          `SELECT id
             FROM application_invocations
            WHERE application_id = ? AND invocation_id = ?
            ORDER BY created_at DESC, id DESC`,
          [duplicate.application_id, duplicate.invocation_id]
        );
        for (const row of rows.slice(1)) {
          await db.execute(
            "UPDATE application_invocations SET invocation_id = ? WHERE id = ?",
            [`legacy:${row.id}`, row.id]
          );
        }
      }

      await db.execute(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_application_deployment_one_live
           ON application_deployments (application_id)
         WHERE revoked_at IS NULL`
      );
      await db.execute(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_application_invocation_app_invocation
           ON application_invocations (application_id, invocation_id)`
      );
    },
    async down(db) {
      await db.execute(
        "DROP INDEX IF EXISTS idx_application_invocation_app_invocation"
      );
      await db.execute(
        "DROP INDEX IF EXISTS idx_application_deployment_one_live"
      );
    }
  },

  // ── Bind a project to its agent thread ───────────────────────────────
  // The overview's left column is the conversation that built the project.
  // Nullable: a project made by hand has never been talked to, and a null
  // says so where a fabricated empty thread row would not.
  //
  // Numbered _000005 rather than _000002, which it held on the branch that
  // introduced it. The deployments branch used _000002 for
  // `create_application_deployments` before both merged, so a database
  // migrated on either branch has _000002 recorded already and the runner —
  // which keys on the version alone — would skip this one forever, leaving
  // `projects` without the column. A version no database has consumed runs
  // everywhere.
  {
    version: "20260829_000005",
    name: "add_project_thread",
    createsTables: [],
    modifiesTables: ["projects"],
    async up(db) {
      if (!(await db.columnExists("projects", "thread_id"))) {
        await db.execute("ALTER TABLE projects ADD COLUMN thread_id TEXT");
      }
    },
    async down(db) {
      // SQLite before 3.35 cannot drop a column; the value is one id nothing
      // else reads, so leaving it is the safe direction.
      void db;
    }
  },

  // ── Generation lifecycle on predictions ─────────────────────────────
  // A ledger row is opened before the provider is called and closed with
  // its outcome (docs/media-generation-tracking-design.md § 7).
  {
    version: "20260903_000000",
    name: "add_prediction_generation_lifecycle",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (!(await db.tableExists("nodetool_predictions"))) return;
      const columns = {
        capability: "TEXT",
        surface: "TEXT",
        thread_id: "TEXT",
        tool_call_id: "TEXT",
        job_id: "TEXT",
        asset_ids: "TEXT",
        reconciled_at: "TEXT",
        reconcile_attempts: "INTEGER NOT NULL DEFAULT 0"
      } satisfies Record<string, string>;
      for (const [columnName, columnType] of Object.entries(columns)) {
        if (!(await db.columnExists("nodetool_predictions", columnName))) {
          await db.execute(
            `ALTER TABLE nodetool_predictions ADD COLUMN ${columnName} ${columnType}`
          );
        }
      }
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_status
        ON nodetool_predictions(user_id, status)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_thread
        ON nodetool_predictions(user_id, thread_id)
      `);
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_job
        ON nodetool_predictions(job_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_status");
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_thread");
      await db.execute("DROP INDEX IF EXISTS idx_prediction_job");
      // Columns stay: dropping them is unsafe across dialects and versions.
    }
  },

  // ── Create nodetool_user_events ─────────────────────────────────────
  // A narrow, privacy-scoped audit log keyed by user id: auth and credential
  // changes, irreversible or outward-facing actions, and consent/policy/DSR
  // events. Behavioral analytics is deliberately out of scope and stays
  // aggregate in Plausible. No ip_address, no user_agent, no free-text
  // column — see schema/user-events.ts for why each is absent.
  {
    version: "20260903_000001",
    name: "create_user_events",
    createsTables: ["nodetool_user_events"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS nodetool_user_events (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          subject_type TEXT,
          subject_id TEXT,
          metadata TEXT,
          created_at TEXT NOT NULL
        )
      `);
      // Serves the erasure and export range scans.
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_user_event_user_created
        ON nodetool_user_events (user_id, created_at)
      `);
      // Serves the retention sweep, which walks by type because the
      // consent/policy/DSR types are never pruned.
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_user_event_type_created
        ON nodetool_user_events (event_type, created_at)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_user_event_user_created");
      await db.execute("DROP INDEX IF EXISTS idx_user_event_type_created");
      await db.execute("DROP TABLE IF EXISTS nodetool_user_events");
    }
  },

  // ── The rpc surface's request id on a generation row ─────────────────
  // A `generate_media` reply is an `rpc_response` with no job_id and no
  // thread_id, so it goes to the socket that asked and is dropped if that
  // socket has gone. Recording the client's own request id here is what lets a
  // client that reloaded ask what became of the render it can no longer
  // receive (docs/media-generation-tracking-design.md § 5.3).
  {
    version: "20260906_000000",
    name: "add_prediction_request_id",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (!(await db.tableExists("nodetool_predictions"))) return;
      if (!(await db.columnExists("nodetool_predictions", "request_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_predictions ADD COLUMN request_id TEXT"
        );
      }
      // Scoped by user, because the lookup is: a caller reads only its own
      // rows, so the index matches the query rather than the column alone.
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_prediction_user_request
        ON nodetool_predictions(user_id, request_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_prediction_user_request");
      // The column stays: dropping it is unsafe across dialects and versions.
    }
  },

  // ── Project membership on assets ────────────────────────────────────
  // An entity is an image asset carrying the entity marker, so its project
  // membership goes on the asset row — the same one column every document
  // table already carries. Existing rows land in the loose bucket.
  {
    version: "20260906_000001",
    name: "add_asset_project",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "project_id"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default'"
        );
      }
      // Serves the per-project entity read; the loose bucket is the bulk of
      // it, which is why the user id leads.
      await db.execute(`
        CREATE INDEX IF NOT EXISTS idx_assets_user_project
        ON nodetool_assets (user_id, project_id)
      `);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_assets_user_project");
      // The column stays: dropping one is unsafe across dialects and versions,
      // and its value is a bucket id nothing else reads.
    }
  },

  // ── Add ownership to legacy resource containers ────────────────────
  // `default` is a compatibility value. Authenticated startup resolves a
  // user's Personal project and moves only rows carrying that value.
  {
    version: "20260910_000000",
    name: "add_project_ownership_to_legacy_resources",
    createsTables: [],
    modifiesTables: [
      "nodetool_workflows",
      "nodetool_threads",
      "nodetool_jobs",
      "nodetool_workspaces"
    ],
    async up(db) {
      const tables = [
        "nodetool_workflows",
        "nodetool_threads",
        "nodetool_jobs",
        "nodetool_workspaces"
      ];
      for (const table of tables) {
        if (!(await db.tableExists(table))) continue;
        if (!(await db.columnExists(table, "project_id"))) {
          await db.execute(
            `ALTER TABLE ${table} ADD COLUMN project_id TEXT NOT NULL DEFAULT 'default'`
          );
        }
        await db.execute(
          `CREATE INDEX IF NOT EXISTS idx_${table.replace("nodetool_", "")}_user_project ` +
            `ON ${table} (user_id, project_id)`
        );
      }
    },
    async down(db) {
      for (const index of [
        "workflows_user_project",
        "threads_user_project",
        "jobs_user_project",
        "workspaces_user_project"
      ]) {
        await db.execute(`DROP INDEX IF EXISTS idx_${index}`);
      }
    }
  },

  // ── Project lifecycle ───────────────────────────────────────────────
  // Deletion is a tombstone rather than a row removal. It makes late writes
  // from a cancelled job reject instead of recreating a dead project's data.
  {
    version: "20260911_000000",
    name: "add_project_lifecycle",
    createsTables: [],
    modifiesTables: ["projects"],
    async up(db) {
      if (!(await db.tableExists("projects"))) return;
      if (!(await db.columnExists("projects", "archived_at"))) {
        await db.execute("ALTER TABLE projects ADD COLUMN archived_at TEXT");
      }
      if (!(await db.columnExists("projects", "deleted_at"))) {
        await db.execute("ALTER TABLE projects ADD COLUMN deleted_at TEXT");
      }
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_project_lifecycle ON projects (user_id, archived_at, deleted_at)"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_project_lifecycle");
    }
  },

  // ── Durable generation acceptance and recovery records ─────────────
  {
    version: "20260913_000000",
    name: "create_durable_generation_records",
    createsTables: [
      "nodetool_generation_attempts",
      "nodetool_generation_webhook_deliveries",
      "nodetool_generation_outputs",
      "nodetool_generation_attachments"
    ],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      if (await db.tableExists("nodetool_predictions")) {
        const columns: Record<string, string> = {
          idempotency_key: "TEXT",
          input_fingerprint: "TEXT",
          lifecycle_owner: "TEXT NOT NULL DEFAULT 'legacy'",
          submission_status: "TEXT NOT NULL DEFAULT 'accepted'",
          provider_status: "TEXT NOT NULL DEFAULT 'unknown'",
          output_status: "TEXT NOT NULL DEFAULT 'pending'",
          attachment_status: "TEXT NOT NULL DEFAULT 'pending'",
          accepted_at: "TEXT",
          lease_owner: "TEXT",
          lease_expires_at: "TEXT",
          lease_version: "INTEGER NOT NULL DEFAULT 0",
          next_check_at: "TEXT",
          attempt_count: "INTEGER NOT NULL DEFAULT 0",
          cancel_requested_at: "TEXT"
        };
        for (const [name, type] of Object.entries(columns)) {
          if (!(await db.columnExists("nodetool_predictions", name))) {
            await db.execute(
              `ALTER TABLE nodetool_predictions ADD COLUMN ${name} ${type}`
            );
          }
        }
        await db.execute(
          "CREATE UNIQUE INDEX IF NOT EXISTS idx_prediction_user_idempotency ON nodetool_predictions (user_id, idempotency_key)"
        );
        await db.execute(
          "CREATE INDEX IF NOT EXISTS idx_prediction_durable_due ON nodetool_predictions (lifecycle_owner, next_check_at)"
        );
        await db.execute(
          "CREATE INDEX IF NOT EXISTS idx_prediction_lease ON nodetool_predictions (lease_expires_at)"
        );
      }
      await db.execute(`CREATE TABLE IF NOT EXISTS nodetool_generation_attempts (
        id TEXT PRIMARY KEY NOT NULL,
        generation_id TEXT NOT NULL REFERENCES nodetool_predictions (id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        provider TEXT NOT NULL,
        provider_account_ref TEXT,
        provider_request_id TEXT,
        gateway_request_id TEXT,
        provider_execution_id TEXT,
        endpoint TEXT,
        callback_token_hash TEXT,
        callback_token_ciphertext TEXT,
        decoder_version TEXT,
        input_fingerprint TEXT,
        submission_idempotency_key TEXT,
        submission_status TEXT NOT NULL DEFAULT 'accepted',
        provider_status TEXT NOT NULL DEFAULT 'unknown',
        request_payload TEXT,
        raw_result_ref TEXT,
        lease_owner TEXT,
        lease_expires_at TEXT,
        lease_version INTEGER NOT NULL DEFAULT 0,
        next_check_at TEXT,
        check_attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        cancel_requested_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_attempt_generation_number ON nodetool_generation_attempts (generation_id, attempt_number)"
      );
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_attempt_provider_request ON nodetool_generation_attempts (provider, provider_account_ref, provider_request_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_attempt_due ON nodetool_generation_attempts (submission_status, next_check_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_attempt_lease ON nodetool_generation_attempts (lease_expires_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_attempt_callback_token ON nodetool_generation_attempts (callback_token_hash)"
      );
      await db.execute(`CREATE TABLE IF NOT EXISTS nodetool_generation_webhook_deliveries (
        id TEXT PRIMARY KEY NOT NULL,
        provider TEXT NOT NULL,
        provider_account_ref TEXT NOT NULL,
        provider_request_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        generation_id TEXT REFERENCES nodetool_predictions (id) ON DELETE SET NULL,
        attempt_id TEXT REFERENCES nodetool_generation_attempts (id) ON DELETE SET NULL,
        raw_payload TEXT NOT NULL,
        signature TEXT,
        observation TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        lease_owner TEXT,
        lease_expires_at TEXT,
        lease_version INTEGER NOT NULL DEFAULT 0,
        received_at TEXT NOT NULL,
        processed_at TEXT,
        error TEXT
      )`);
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_webhook_identity ON nodetool_generation_webhook_deliveries (provider, provider_account_ref, provider_request_id, payload_hash)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_webhook_pending ON nodetool_generation_webhook_deliveries (status, received_at)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_webhook_generation ON nodetool_generation_webhook_deliveries (generation_id)"
      );
      await db.execute(`CREATE TABLE IF NOT EXISTS nodetool_generation_outputs (
        id TEXT PRIMARY KEY NOT NULL,
        generation_id TEXT NOT NULL REFERENCES nodetool_predictions (id) ON DELETE CASCADE,
        attempt_id TEXT NOT NULL REFERENCES nodetool_generation_attempts (id) ON DELETE CASCADE,
        output_key TEXT NOT NULL,
        output_index INTEGER NOT NULL DEFAULT 0,
        output_type TEXT NOT NULL DEFAULT 'media',
        provider_ref TEXT,
        raw_result TEXT,
        storage_key TEXT,
        asset_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_output_identity ON nodetool_generation_outputs (generation_id, attempt_id, output_key, output_index)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_output_generation ON nodetool_generation_outputs (generation_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_output_status ON nodetool_generation_outputs (status)"
      );
      await db.execute(`CREATE TABLE IF NOT EXISTS nodetool_generation_attachments (
        id TEXT PRIMARY KEY NOT NULL,
        generation_id TEXT NOT NULL REFERENCES nodetool_predictions (id) ON DELETE CASCADE,
        output_id TEXT NOT NULL REFERENCES nodetool_generation_outputs (id) ON DELETE CASCADE,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        selected INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await db.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_attachment_identity ON nodetool_generation_attachments (generation_id, output_id, target_type, target_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_attachment_target ON nodetool_generation_attachments (target_type, target_id)"
      );
      await db.execute(
        "CREATE INDEX IF NOT EXISTS idx_generation_attachment_status ON nodetool_generation_attachments (status)"
      );
    },
    async down() {
      // Durable rows are retained on rollback. A rollback must not erase a
      // paid request's provenance or output history.
    }
  },

  // ── In-place file references on assets ──────────────────────────────
  // A large local import keeps the file where it is and records its path
  // here instead of copying it under the storage root. Cloud rows keep null.
  {
    version: "20260925_000000",
    name: "add_asset_external_path",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "external_path"))) {
        await db.execute(
          "ALTER TABLE nodetool_assets ADD COLUMN external_path TEXT"
        );
      }
    },
    async down() {
      // The column stays: dropping one is unsafe across dialects and versions.
    }
  },
  {
    version: "20260926_000000",
    name: "create_games",
    createsTables: ["games"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`CREATE TABLE IF NOT EXISTS games (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        source_root TEXT NOT NULL,
        current_revision TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      await db.execute("CREATE INDEX IF NOT EXISTS idx_game_user_project ON games (user_id, project_id)");
      await db.execute("CREATE INDEX IF NOT EXISTS idx_game_workspace ON games (workspace_id)");
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS games");
    }
  },
  {
    version: "20260927_000000",
    name: "add_game_drafts_and_changes",
    createsTables: ["game_draft_changes"],
    modifiesTables: ["games"],
    async up(db) {
      if (!(await db.columnExists("games", "draft_updated_at"))) {
        await db.execute("ALTER TABLE games ADD COLUMN draft_updated_at TEXT NOT NULL DEFAULT ''");
      }
      if (!(await db.columnExists("games", "draft_base_revision"))) {
        await db.execute("ALTER TABLE games ADD COLUMN draft_base_revision TEXT NOT NULL DEFAULT ''");
      }
      if (!(await db.columnExists("games", "draft_version_id"))) {
        await db.execute("ALTER TABLE games ADD COLUMN draft_version_id TEXT NOT NULL DEFAULT ''");
      }
      await db.execute("UPDATE games SET draft_updated_at = updated_at WHERE draft_updated_at = ''");
      await db.execute("UPDATE games SET draft_base_revision = current_revision WHERE draft_base_revision = ''");
      await db.execute(`CREATE TABLE IF NOT EXISTS game_draft_changes (
        id TEXT PRIMARY KEY NOT NULL,
        game_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        thread_id TEXT,
        message_id TEXT,
        ops TEXT NOT NULL,
        summary TEXT NOT NULL,
        before_updated_at TEXT NOT NULL,
        before_digest TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      await db.execute("CREATE INDEX IF NOT EXISTS idx_game_draft_change_game_created ON game_draft_changes (game_id, created_at)");
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS game_draft_changes");
    }
  },
  {
    version: "20260927_000001",
    name: "add_game_revision_messages",
    createsTables: ["game_revision_messages"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`CREATE TABLE IF NOT EXISTS game_revision_messages (
        revision TEXT PRIMARY KEY NOT NULL,
        game_id TEXT NOT NULL,
        message TEXT,
        created_at TEXT NOT NULL
      )`);
      await db.execute("CREATE INDEX IF NOT EXISTS idx_game_revision_message_game ON game_revision_messages (game_id)");
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS game_revision_messages");
    }
  },
  {
    version: SQLITE_BASELINE_VERSION,
    name: "sqlite_legacy_baseline_compatibility",
    createsTables: [],
    modifiesTables: [],
    async up(db) {
      if (db instanceof SQLiteMigrationAdapter) {
        applySqliteBaseline(db.rawDatabase);
      }
    },
    async down() {
      // Additive legacy compatibility has no destructive inverse.
    }
  },
  // ── Unwrap JSON text that PostgreSQL writes encoded twice ─────────────
  // DBModel.persist briefly sent models' already-serialized JSON text through
  // the Pg `jsonText` encoder, which stored it as a JSON string literal.
  // Readers decode once and got a string where they expected a document.
  // SQLite never took that path.
  {
    version: "20261003_000000",
    name: "unwrap_double_encoded_pg_json_text",
    createsTables: [],
    modifiesTables: DOUBLE_ENCODED_DOCUMENT_TABLES,
    async up(db) {
      if (db.dbType !== "postgres") return;
      for (const table of DOUBLE_ENCODED_DOCUMENT_TABLES) {
        await unwrapDoubleEncoded(db, table, "document", (inner) => {
          const value: unknown = JSON.parse(inner);
          return value !== null && typeof value === "object";
        });
      }
    },
    async down() {
      // Restoring the double encoding would only reintroduce the defect.
    }
  },
  // ── Re-encode message content stored as raw text ──────────────────────
  // Message content is `jsonText` in both declarations, so a string message
  // was always stored as a JSON string literal. The migration above used to
  // unwrap those literals, and DBModel.persist briefly wrote string content
  // without encoding it. Both left raw text that readers fail to decode,
  // which made messages.list and threads.summarize return 500.
  {
    version: "20261003_000001",
    name: "reencode_raw_pg_message_content",
    createsTables: [],
    modifiesTables: ["nodetool_messages"],
    async up(db) {
      if (db.dbType !== "postgres") return;
      if (!(await db.tableExists("nodetool_messages"))) return;
      const rows = await db.fetchall(
        `SELECT id, content FROM nodetool_messages
          WHERE content IS NOT NULL AND created_at >= ?`,
        ["2026-10-01"]
      );
      for (const row of rows) {
        const content = String(row.content);
        try {
          JSON.parse(content);
          continue;
        } catch {
          // Raw text: encode it as the string it was saved as.
        }
        await db.execute(
          "UPDATE nodetool_messages SET content = ? WHERE id = ?",
          [JSON.stringify(content), row.id]
        );
      }
    },
    async down() {
      // Removing the encoding would only reintroduce the defect.
    }
  },
  // ── Create nodetool_error_traces ──────────────────────────────────────
  // Redacted error traces kept in the deployment's own database. On Supabase
  // the table gets row-level security: the server connects as the table
  // owner and is unaffected, while the Data API shows a signed-in user only
  // their own rows and anonymous callers nothing. See schema/error-traces.ts.
  {
    version: "20261003_000002",
    name: "create_error_traces",
    createsTables: ["nodetool_error_traces"],
    modifiesTables: [],
    async up(db) {
      for (const statement of ERROR_TRACES_DDL) {
        await db.execute(statement);
      }
      if (db.dbType !== "postgres") return;
      await db.execute(
        "ALTER TABLE nodetool_error_traces ENABLE ROW LEVEL SECURITY"
      );
      // `auth.uid()` exists only on Supabase. Plain PostgreSQL keeps RLS on
      // with no policy, which denies every role but the owner.
      await db.execute(`
        DO $$
        BEGIN
          IF to_regprocedure('auth.uid()') IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM pg_policies
               WHERE tablename = 'nodetool_error_traces'
                 AND policyname = 'error_traces_owner_read'
             ) THEN
            EXECUTE 'CREATE POLICY error_traces_owner_read
              ON nodetool_error_traces FOR SELECT TO authenticated
              USING (user_id = (SELECT auth.uid())::text)';
          END IF;
        END
        $$
      `);
    },
    async down(db) {
      if (db.dbType === "postgres") {
        await db.execute(
          "DROP POLICY IF EXISTS error_traces_owner_read ON nodetool_error_traces"
        );
      }
      await db.execute("DROP INDEX IF EXISTS idx_error_trace_user_created");
      await db.execute("DROP INDEX IF EXISTS idx_error_trace_fingerprint");
      await db.execute("DROP INDEX IF EXISTS idx_error_trace_created");
      await db.execute("DROP TABLE IF EXISTS nodetool_error_traces");
    }
  },
  // ── Create nodetool_bug_reports ───────────────────────────────────────
  // Bug reports submitted from the hosted web app. On Supabase the table gets
  // row-level security like nodetool_error_traces: the server connects as the
  // owner, and the Data API shows a signed-in user only their own reports.
  {
    version: "20261004_000000",
    name: "create_bug_reports",
    createsTables: ["nodetool_bug_reports"],
    modifiesTables: [],
    async up(db) {
      for (const statement of BUG_REPORTS_DDL) {
        await db.execute(statement);
      }
      if (db.dbType !== "postgres") return;
      await db.execute(
        "ALTER TABLE nodetool_bug_reports ENABLE ROW LEVEL SECURITY"
      );
      await db.execute(`
        DO $$
        BEGIN
          IF to_regprocedure('auth.uid()') IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM pg_policies
               WHERE tablename = 'nodetool_bug_reports'
                 AND policyname = 'bug_reports_owner_read'
             ) THEN
            EXECUTE 'CREATE POLICY bug_reports_owner_read
              ON nodetool_bug_reports FOR SELECT TO authenticated
              USING (user_id = (SELECT auth.uid())::text)';
          END IF;
        END
        $$
      `);
    },
    async down(db) {
      if (db.dbType === "postgres") {
        await db.execute(
          "DROP POLICY IF EXISTS bug_reports_owner_read ON nodetool_bug_reports"
        );
      }
      await db.execute("DROP INDEX IF EXISTS idx_bug_report_user_created");
      await db.execute("DROP INDEX IF EXISTS idx_bug_report_created");
      await db.execute("DROP TABLE IF EXISTS nodetool_bug_reports");
    }
  },
  {
    version: "20261004_000001", name: "app_instances_and_durable_runs",
    createsTables: ["app_instances"], modifiesTables: ["application_invocations"],
    async up(db) {
      for (const statement of APP_INSTANCES_DDL) await db.execute(statement);
      if (await db.columnExists("application_invocations", "instance_id")) {
        for (const statement of APP_RUN_INDEX_DDL) await db.execute(statement);
        if (db.dbType === "sqlite") {
          await db.execute(APP_RUN_TRIGGER_SQLITE_DDL);
        }
        return;
      }
      if (db.dbType === "sqlite") {
        for (const statement of APP_RUN_SQLITE_DDL) await db.execute(statement);
        return;
      }
      await db.execute("ALTER TABLE application_invocations ALTER COLUMN application_id DROP NOT NULL");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN instance_id TEXT REFERENCES app_instances(id) ON DELETE CASCADE");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN origin TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN execution_started_at TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN known_llm_usd REAL");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN runner_instance TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN snapshot TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN inputs TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN outputs TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN documents TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN instance_revision INTEGER");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN trace_id TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN root_span_id TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN error TEXT");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN state_conflict INTEGER NOT NULL DEFAULT 0");
      await db.execute("ALTER TABLE application_invocations ADD COLUMN content_expired INTEGER NOT NULL DEFAULT 0");
      for (const statement of APP_RUN_INDEX_DDL) await db.execute(statement);
      await db.execute(`CREATE OR REPLACE FUNCTION delete_app_run_attachments() RETURNS trigger AS $$
        BEGIN DELETE FROM nodetool_generation_attachments WHERE target_type = 'app_run' AND target_id = OLD.id; RETURN OLD; END;
        $$ LANGUAGE plpgsql`);
      await db.execute("CREATE TRIGGER app_run_delete_attachments AFTER DELETE ON application_invocations FOR EACH ROW EXECUTE FUNCTION delete_app_run_attachments()");
      await db.execute("ALTER TABLE app_instances ENABLE ROW LEVEL SECURITY");
      await db.execute("ALTER TABLE application_invocations ENABLE ROW LEVEL SECURITY");
      await db.execute(`DO $$ BEGIN
        IF to_regprocedure('auth.uid()') IS NOT NULL THEN
          EXECUTE 'CREATE POLICY app_instances_owner_read ON app_instances FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid())::text)';
          EXECUTE 'CREATE POLICY app_runs_owner_read ON application_invocations FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid())::text)';
        END IF;
      END $$`);
    },
    async down(db) {
      if (await db.tableExists("application_invocations")) {
        if (await db.tableExists("nodetool_generation_attachments")) {
          await db.execute(`DELETE FROM nodetool_generation_attachments
            WHERE target_type = 'app_run'
              AND target_id IN (SELECT id FROM application_invocations)`);
        }
        if (db.dbType === "sqlite") {
          await db.execute("DROP TRIGGER IF EXISTS app_run_delete_attachments");
          if (await db.columnExists("application_invocations", "instance_id")) {
            const legacy = SQLITE_CHILD_TABLES.application_invocations;
            await db.execute("DROP TABLE IF EXISTS application_invocations__legacy");
            await db.execute(`CREATE TABLE application_invocations__legacy (${legacy.definition})`);
            const columns = legacy.columns.join(",");
            await db.execute(`INSERT INTO application_invocations__legacy (${columns})
              SELECT ${columns} FROM application_invocations WHERE application_id IS NOT NULL`);
            await db.execute("DROP TABLE application_invocations");
            await db.execute("ALTER TABLE application_invocations__legacy RENAME TO application_invocations");
            for (const statement of legacy.indexes) {
              await db.execute(statement);
            }
            await db.execute(APP_RUN_INDEX_DDL[3]);
          }
        } else {
          await db.execute("DROP TRIGGER IF EXISTS app_run_delete_attachments ON application_invocations");
          await db.execute("DROP POLICY IF EXISTS app_runs_owner_read ON application_invocations");
          await db.execute("ALTER TABLE application_invocations DISABLE ROW LEVEL SECURITY");
          await db.execute("DELETE FROM application_invocations WHERE application_id IS NULL");
          await db.execute("DROP INDEX IF EXISTS idx_app_run_instance_created");
          await db.execute("DROP INDEX IF EXISTS idx_app_run_idempotency");
          for (const column of [
            "instance_id", "origin", "execution_started_at", "known_llm_usd", "runner_instance",
            "snapshot", "inputs", "outputs", "documents", "instance_revision", "trace_id",
            "root_span_id", "error", "state_conflict", "content_expired"
          ]) {
            await db.execute(`ALTER TABLE application_invocations DROP COLUMN IF EXISTS ${column}`);
          }
          await db.execute("ALTER TABLE application_invocations ALTER COLUMN application_id SET NOT NULL");
        }
      }
      if (db.dbType === "postgres") {
        await db.execute("DROP FUNCTION IF EXISTS delete_app_run_attachments()");
      }
      await db.execute("DROP TABLE IF EXISTS app_instances");
    }
  },
  {
    version: "20261004_000002", name: "registered_run_trace_store",
    createsTables: ["nodetool_run_traces", "nodetool_run_spans"], modifiesTables: [],
    async up(db) {
      for (const statement of RUN_TRACES_DDL) { await db.execute(statement); }
      await applyRunTraceRls(db);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_run_spans");
      await db.execute("DROP TABLE IF EXISTS nodetool_run_traces");
    }
  },
  {
    version: "20261004_000003", name: "job_trace_provenance",
    createsTables: [], modifiesTables: ["nodetool_jobs"],
    async up(db) {
      if (!await db.columnExists("nodetool_jobs", "has_run_trace")) { await db.execute(JOB_TRACE_MARKER_DDL); }
      await db.execute("UPDATE nodetool_jobs SET has_run_trace = 1 WHERE EXISTS (SELECT 1 FROM nodetool_run_traces t WHERE t.kind = 'workflow' AND t.source_id = nodetool_jobs.id AND t.user_id = nodetool_jobs.user_id)");
    },
    async down(db) {
      if (await db.columnExists("nodetool_jobs", "has_run_trace")) {
        await db.execute("ALTER TABLE nodetool_jobs DROP COLUMN has_run_trace");
      }
    }
  },

  // ── Favorite assets ─────────────────────────────────────────────────
  // A star the user sets on an asset; the browser's Favorites view lists them.
  {
    version: "20261006_000000",
    name: "add_asset_favorite",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "favorite"))) {
        await db.execute(ASSET_FAVORITE_DDL);
      }
    },
    async down() {
      // The column stays: dropping one is unsafe across dialects and versions.
    }
  },

  // ── Anonymous product analytics ─────────────────────────────────────
  // Raw events (pruned after 30 days) and daily counts. No column can hold
  // an account, IP address or user agent. On PostgreSQL row-level security is
  // on with no policy, so the Supabase Data API exposes neither table; the
  // server connects as the owner.
  {
    version: "20261017_000000",
    name: "create_analytics_tables",
    createsTables: ["nodetool_analytics_events", "nodetool_analytics_daily"],
    modifiesTables: [],
    async up(db) {
      for (const statement of ANALYTICS_DDL) {
        await db.execute(statement);
      }
      if (db.dbType !== "postgres") return;
      await db.execute(
        "ALTER TABLE nodetool_analytics_events ENABLE ROW LEVEL SECURITY"
      );
      await db.execute(
        "ALTER TABLE nodetool_analytics_daily ENABLE ROW LEVEL SECURITY"
      );
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_analytics_event_received_day");
      await db.execute("DROP INDEX IF EXISTS idx_analytics_event_name_hour");
      await db.execute("DROP INDEX IF EXISTS idx_analytics_daily_day_event");
      await db.execute("DROP TABLE IF EXISTS nodetool_analytics_events");
      await db.execute("DROP TABLE IF EXISTS nodetool_analytics_daily");
    }
  },
  {
    version: "20261023_000000",
    name: "resource_change_outbox",
    createsTables: ["resource_change_outbox"],
    modifiesTables: [],
    async up(db) {
      for (const statement of RESOURCE_CHANGE_OUTBOX_DDL) { await db.execute(statement); }
      if (db.dbType === "postgres") {
        await db.execute("ALTER TABLE resource_change_outbox ENABLE ROW LEVEL SECURITY");
      }
    },
    async down(db) { await db.execute("DROP TABLE IF EXISTS resource_change_outbox"); }
  },

  // ── Document sharing ────────────────────────────────────────────────
  // Collaborators and share links for storyboards, scripts, timelines,
  // sketches, apps and JS scripts. Workflows keep their own tables.
  {
    version: "20261024_000000",
    name: "create_document_sharing_tables",
    createsTables: [
      "nodetool_document_collaborators",
      "nodetool_document_shares"
    ],
    modifiesTables: [],
    async up(db) {
      for (const statement of DOCUMENT_SHARING_DDL) {
        await db.execute(statement);
      }
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_dcol_document_user");
      await db.execute("DROP INDEX IF EXISTS idx_dcol_user_id");
      await db.execute("DROP TABLE IF EXISTS nodetool_document_collaborators");
      await db.execute("DROP INDEX IF EXISTS idx_dshare_token");
      await db.execute("DROP INDEX IF EXISTS idx_dshare_document");
      await db.execute("DROP TABLE IF EXISTS nodetool_document_shares");
    }
  },
  {
    version: "20261031_000000",
    name: "generation_presets",
    createsTables: [],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      for (const column of ["preset_ids", "preset_warnings"]) {
        if (!(await db.columnExists("nodetool_predictions", column))) {
          await db.execute(`ALTER TABLE nodetool_predictions ADD COLUMN ${column} TEXT`);
        }
      }
    },
    async down() {
      // Preserve generation provenance on rollback.
    }
  },

  // ── Create nodetool_user_accounts ───────────────────────────────────
  // The user directory for self-hosted servers: one row per person who has
  // signed in, with the role and status an admin manages.
  {
    version: "20261107_000000",
    name: "create_user_accounts",
    createsTables: ["nodetool_user_accounts"],
    modifiesTables: [],
    async up(db) {
      for (const statement of USER_ACCOUNTS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_user_accounts_email");
      await db.execute("DROP TABLE IF EXISTS nodetool_user_accounts");
    }
  },

  // Spend limits for self-hosted servers, and which key paid for each
  // prediction, so spend on a user's own keys stays out of their quota.
  {
    version: "20261108_000000",
    name: "create_user_quotas",
    createsTables: ["nodetool_user_quotas"],
    modifiesTables: ["nodetool_predictions"],
    async up(db) {
      for (const statement of USER_QUOTAS_DDL) await db.execute(statement);
      if (!(await db.columnExists("nodetool_predictions", "key_source"))) {
        await db.execute("ALTER TABLE nodetool_predictions ADD COLUMN key_source TEXT");
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_user_quotas");
      // Keep key_source: dropping it would lose which key paid.
    }
  },

  // Permission flags for self-hosted servers.
  {
    version: "20261109_000000",
    name: "create_user_permissions",
    createsTables: ["nodetool_user_permissions"],
    modifiesTables: [],
    async up(db) {
      for (const statement of USER_PERMISSIONS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_user_permissions");
    }
  },

  // A thread is either a conversation or a Create session, whose takes are
  // generations tagged with its id rather than chat messages.
  {
    version: "20261110_000000",
    name: "add_thread_kind",
    createsTables: [],
    modifiesTables: ["nodetool_threads"],
    async up(db) {
      if (!(await db.columnExists("nodetool_threads", "kind"))) {
        await db.execute(THREAD_KIND_DDL);
      }
    },
    async down() {
      // Keep kind: dropping it would turn Create sessions into empty chats.
    }
  },

  // Edit and Retry keep the replaced tail of a conversation as an earlier
  // version instead of deleting it, so the person can switch back to it.
  {
    version: "20261115_000000",
    name: "add_message_branches",
    createsTables: [],
    modifiesTables: ["nodetool_messages"],
    async up(db) {
      if (!(await db.tableExists("nodetool_messages"))) return;
      const columns = ["branch_id", "branch_after"];
      for (const [index, column] of columns.entries()) {
        if (!(await db.columnExists("nodetool_messages", column))) {
          await db.execute(MESSAGE_BRANCH_DDL[index]);
        }
      }
    },
    async down() {
      // no-op: dropping columns is unsafe across dialects and versions
    }
  },

  // Every project has one folder: `projects.workspace_id` names its workspace
  // row, and `nodetool_workspaces.origin` says who made the folder.
  {
    version: "20261116_000000",
    name: "add_project_folder",
    createsTables: [],
    modifiesTables: ["projects", "nodetool_workspaces"],
    async up(db) {
      const columns: Array<[string, string]> = [
        ["projects", "workspace_id"],
        ["nodetool_workspaces", "origin"]
      ];
      for (const [index, [table, column]] of columns.entries()) {
        if (!(await db.tableExists(table))) continue;
        if (!(await db.columnExists(table, column))) {
          await db.execute(PROJECT_FOLDER_DDL[index]);
        }
      }
    },
    async down() {
      // Keep both columns: dropping them would lose which folder is a project's.
    }
  },

  // An asset is a file in its project's folder. `workspace_path` is that
  // file's path relative to the folder. Rows from before keep null and read
  // their bytes from `external_path` or the legacy storage key.
  {
    version: "20261117_000000",
    name: "add_asset_workspace_path",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "workspace_path"))) {
        await db.execute(ASSET_WORKSPACE_PATH_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose where each asset's file is.
    }
  },

  // The SHA-256 of an asset's whole file in its project folder. A background
  // job fills it in, so every row starts with null.
  {
    version: "20261118_000000",
    name: "add_asset_content_hash",
    createsTables: [],
    modifiesTables: ["nodetool_assets"],
    async up(db) {
      if (!(await db.tableExists("nodetool_assets"))) return;
      if (!(await db.columnExists("nodetool_assets", "content_hash"))) {
        await db.execute(ASSET_CONTENT_HASH_DDL);
      }
    },
    async down() {
      // The column stays: a dropped hash costs a full read of every file.
    }
  },

  // A project workflow is a JSON file in its project's folder. `file_path`
  // is that file's path relative to the folder. Rows from before keep null
  // until the project is next reconciled, which writes their files.
  {
    version: "20261119_000000",
    name: "add_workflow_file_path",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "file_path"))) {
        await db.execute(WORKFLOW_FILE_PATH_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose where each workflow's file is.
    }
  },

  // The SHA-256 of the workflow file content last synced with the row. The
  // reconciler compares it with the file to tell an outside edit apart.
  {
    version: "20261120_000000",
    name: "add_workflow_file_hash",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "file_hash"))) {
        await db.execute(WORKFLOW_FILE_HASH_DDL);
      }
    },
    async down() {
      // The column stays: without it every file reads as an outside edit.
    }
  },

  // What the last reconcile found wrong with a workflow's file: the file is
  // missing, or an edit to it was refused. Null while row and file agree.
  {
    version: "20261121_000000",
    name: "add_workflow_file_error",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "file_error"))) {
        await db.execute(WORKFLOW_FILE_ERROR_DDL);
      }
    },
    async down() {
      // The column stays: the next reconcile would record the same state.
    }
  },

  // A project timeline is a JSON file in its project's folder. `file_path`
  // is that file's path relative to the folder. Rows from before keep null
  // until the project is next reconciled, which writes their files.
  {
    version: "20261122_000000",
    name: "add_timeline_file_path",
    createsTables: [],
    modifiesTables: ["timeline_sequences"],
    async up(db) {
      if (!(await db.tableExists("timeline_sequences"))) return;
      if (!(await db.columnExists("timeline_sequences", "file_path"))) {
        await db.execute(TIMELINE_FILE_PATH_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose where each timeline's file is.
    }
  },

  // The SHA-256 of the timeline file content last synced with the row. The
  // reconciler compares it with the file to tell an outside edit apart.
  {
    version: "20261123_000000",
    name: "add_timeline_file_hash",
    createsTables: [],
    modifiesTables: ["timeline_sequences"],
    async up(db) {
      if (!(await db.tableExists("timeline_sequences"))) return;
      if (!(await db.columnExists("timeline_sequences", "file_hash"))) {
        await db.execute(TIMELINE_FILE_HASH_DDL);
      }
    },
    async down() {
      // The column stays: without it every file reads as an outside edit.
    }
  },

  // What the last reconcile found wrong with a timeline's file: the file is
  // missing, or an edit to it was refused. Null while row and file agree.
  {
    version: "20261124_000000",
    name: "add_timeline_file_error",
    createsTables: [],
    modifiesTables: ["timeline_sequences"],
    async up(db) {
      if (!(await db.tableExists("timeline_sequences"))) return;
      if (!(await db.columnExists("timeline_sequences", "file_error"))) {
        await db.execute(TIMELINE_FILE_ERROR_DDL);
      }
    },
    async down() {
      // The column stays: the next reconcile would record the same state.
    }
  },

  // Native device sessions: the grant columns that tell a native sign-in
  // apart from an MCP connection, the revocation handle, and the shared
  // authorize-flow table (docs/plans/native-cloud-sync/technical-design.md,
  // "Sign-in protocol").
  {
    version: "20261125_000000",
    name: "add_native_oauth_sessions",
    createsTables: ["oauth_pending_entries"],
    modifiesTables: ["mcp_oauth_grants"],
    async up(db) {
      if (await db.tableExists("mcp_oauth_grants")) {
        const columns: Array<[string, string]> = [
          ["kind", NATIVE_OAUTH_SESSION_DDL[0]!],
          ["app_name", NATIVE_OAUTH_SESSION_DDL[1]!],
          ["device_name", NATIVE_OAUTH_SESSION_DDL[2]!],
          ["last_used_at", NATIVE_OAUTH_SESSION_DDL[3]!],
          ["revocation_handle_hash", NATIVE_OAUTH_SESSION_DDL[4]!]
        ];
        for (const [column, statement] of columns) {
          if (!(await db.columnExists("mcp_oauth_grants", column))) {
            await db.execute(statement);
          }
        }
        await db.execute(NATIVE_OAUTH_SESSION_DDL[5]!);
      }
      await db.execute(NATIVE_OAUTH_SESSION_DDL[6]!);
      await db.execute(NATIVE_OAUTH_SESSION_DDL[7]!);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_oauth_pending_created");
      await db.execute("DROP TABLE IF EXISTS oauth_pending_entries");
      // The grant columns stay: dropping them would forget which grants are
      // device sessions and leave their handles unable to end them.
    }
  },
  // The native apps' local store for cloud documents: durable drafts and the
  // last known open state of each document.
  {
    version: "20261126_000000",
    name: "add_cloud_local_store",
    createsTables: ["cloud_drafts", "cloud_open_state"],
    modifiesTables: [],
    async up(db) {
      for (const statement of CLOUD_LOCAL_STORE_DDL) {
        await db.execute(statement);
      }
    },
    // The draft table holds the only copy of edits the cloud server has not
    // accepted. A rollback leaves both tables in place: an older server
    // never reads them, and moving forward again finds them intact.
    async down() {}
  },
  // Link and invitation options, disabled links, a grant per link, one
  // active link per role, and the reference sets
  // (docs/plans/native-cloud-sync/technical-design.md, WP1.4 and WP1.5).
  // Existing links and grants get every option off (D2). Existing view links
  // on timelines carry a notice to their owner, because their viewers read
  // history before and do not now (R7).
  {
    version: "20261127_000000",
    name: "add_sharing_options_and_document_refs",
    createsTables: [
      "nodetool_document_refs",
      "nodetool_document_ref_sets",
      "nodetool_document_admitted_files"
    ],
    modifiesTables: [
      "nodetool_document_collaborators",
      "nodetool_workflow_collaborators",
      "nodetool_document_shares",
      "nodetool_workflow_shares"
    ],
    async up(db) {
      for (const entry of SHARING_OPTION_COLUMNS) {
        if (!(await db.tableExists(entry.table))) continue;
        if (!(await db.columnExists(entry.table, entry.column))) {
          await db.execute(entry.ddl);
        }
      }
      const now = new Date().toISOString();
      for (const [table, key] of [
        ["nodetool_document_shares", "document_type, document_id"],
        ["nodetool_workflow_shares", "workflow_id"]
      ] as const) {
        if (!(await db.tableExists(table))) continue;
        await db.execute(
          `UPDATE ${table} SET disabled_at = revoked_at
             WHERE revoked_at IS NOT NULL AND disabled_at IS NULL`
        );
        // Keep the newest active link of each role, disable the others.
        const same = key
          .split(", ")
          .map((column) => `newer.${column} = ${table}.${column}`)
          .join(" AND ");
        await db.execute(
          `UPDATE ${table} SET disabled_at = ?, revoked_at = COALESCE(revoked_at, ?)
             WHERE disabled_at IS NULL AND EXISTS (
               SELECT 1 FROM ${table} newer
                WHERE ${same} AND newer.role = ${table}.role
                  AND newer.disabled_at IS NULL
                  AND (newer.created_at > ${table}.created_at
                    OR (newer.created_at = ${table}.created_at
                      AND newer.id > ${table}.id)))`,
          [now, now]
        );
      }
      if (await db.tableExists("nodetool_document_shares")) {
        await db.execute(
          `UPDATE nodetool_document_shares SET owner_notice = 'history_off'
             WHERE document_type = 'timeline' AND role = 'viewer'
               AND disabled_at IS NULL AND owner_notice IS NULL`
        );
      }
      for (const statement of SHARING_GRANT_INDEX_DDL) {
        await db.execute(statement);
      }
      for (const statement of DOCUMENT_REFS_DDL) {
        await db.execute(statement);
      }
    },
    async down() {
      // The columns and tables stay: dropping them would reopen disabled
      // links and give every grant on a document one row again.
    }
  },
  // The editing instance that wrote a document's stored revision, and the
  // document schema version it was written in. A save from another instance
  // keeps the stored revision as a version first. A save in a lower schema
  // version is refused.
  {
    version: "20261128_000000",
    name: "add_workflow_last_writer_instance",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "last_writer_instance"))) {
        await db.execute(WORKFLOW_LAST_WRITER_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose which writer to keep.
    }
  },
  {
    version: "20261128_000001",
    name: "add_workflow_schema_version",
    createsTables: [],
    modifiesTables: ["nodetool_workflows"],
    async up(db) {
      if (!(await db.tableExists("nodetool_workflows"))) return;
      if (!(await db.columnExists("nodetool_workflows", "schema_version"))) {
        await db.execute(WORKFLOW_SCHEMA_VERSION_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose which writer to keep.
    }
  },
  {
    version: "20261128_000002",
    name: "add_timeline_last_writer_instance",
    createsTables: [],
    modifiesTables: ["timeline_sequences"],
    async up(db) {
      if (!(await db.tableExists("timeline_sequences"))) return;
      if (!(await db.columnExists("timeline_sequences", "last_writer_instance"))) {
        await db.execute(TIMELINE_LAST_WRITER_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose which writer to keep.
    }
  },
  {
    version: "20261128_000003",
    name: "add_timeline_schema_version",
    createsTables: [],
    modifiesTables: ["timeline_sequences"],
    async up(db) {
      if (!(await db.tableExists("timeline_sequences"))) return;
      if (!(await db.columnExists("timeline_sequences", "schema_version"))) {
        await db.execute(TIMELINE_SCHEMA_VERSION_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose which writer to keep.
    }
  },

  // A storyboard is a JSON file in its project's folder.
  documentFileMigration("20261129_000000", "storyboards"),

  // A script is a JSON file in its project's folder.
  documentFileMigration("20261129_000001", "scripts"),

  // A application is a JSON file in its project's folder.
  documentFileMigration("20261129_000002", "applications"),

  // A JS script is a JSON file in its project's folder.
  documentFileMigration("20261129_000003", "js_scripts"),
  // A sketch is one OpenRaster file in its project's folder.
  documentFileMigration("20261129_000004", "image_documents"),

  // Deleted documents kept for 30 days, so their owner can restore them
  // (docs/plans/native-cloud-sync/technical-design.md, WP2.2).
  {
    version: "20261130_000000",
    name: "add_deleted_documents",
    createsTables: ["nodetool_deleted_documents"],
    modifiesTables: [],
    async up(db) {
      for (const statement of DELETED_DOCUMENTS_DDL) {
        await db.execute(statement);
      }
    },
    // The table holds the only copy of each deleted document. A rollback
    // leaves it: an older server never reads it.
    async down() {}
  },

  // Content-addressed files of cloud projects
  // (docs/plans/native-cloud-sync/technical-design.md, WP2.1).
  {
    version: "20261130_000001",
    name: "add_project_blobs",
    createsTables: ["project_blobs"],
    modifiesTables: [],
    async up(db) {
      for (const statement of PROJECT_BLOBS_DDL) {
        await db.execute(
          db.dbType === "sqlite" ? statement : statement.replace("size INTEGER", "size BIGINT")
        );
      }
    },
    // The rows name the only copies of committed files. A rollback leaves
    // them: an older server never reads them.
    async down() {}
  },
  {
    version: "20261130_000002",
    name: "add_access_epochs",
    createsTables: ["access_epochs"],
    modifiesTables: [],
    async up(db) {
      for (const statement of ACCESS_EPOCHS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS access_epochs");
    }
  },
  {
    version: "20261130_000003",
    name: "add_cloud_transfers",
    createsTables: ["cloud_transfers", "cloud_transfer_attempts"],
    modifiesTables: [],
    async up(db) {
      for (const statement of CLOUD_TRANSFERS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS cloud_transfer_attempts");
      await db.execute("DROP TABLE IF EXISTS cloud_transfers");
    }
  },
  {
    version: "20261130_000004",
    name: "add_transfer_files",
    createsTables: ["transfer_placements", "recovery_copies"],
    modifiesTables: [],
    async up(db) {
      for (const statement of TRANSFER_FILES_DDL) {
        await db.execute(
          db.dbType === "sqlite" ? statement : statement.replace("size INTEGER", "size BIGINT")
        );
      }
    },
    // A recovery copy names the only copy of replaced bytes. A rollback
    // leaves the rows: an older server never reads them.
    async down() {}
  },
  {
    version: "20261130_000005",
    name: "add_document_activity",
    createsTables: ["document_activity", "transferred_conversations"],
    modifiesTables: [],
    async up(db) {
      for (const statement of TRANSFER_ACTIVITY_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS transferred_conversations");
      await db.execute("DROP TABLE IF EXISTS document_activity");
    }
  },
  {
    version: "20261130_000006",
    name: "add_revision_sets",
    createsTables: ["revision_sets", "revision_set_entries", "revision_set_files"],
    modifiesTables: [],
    async up(db) {
      for (const statement of REVISION_SETS_DDL) {
        await db.execute(
          db.dbType === "sqlite" ? statement : statement.replace("size INTEGER", "size BIGINT")
        );
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS revision_set_files");
      await db.execute("DROP TABLE IF EXISTS revision_set_entries");
      await db.execute("DROP TABLE IF EXISTS revision_sets");
    }
  },
  {
    version: "20261130_000007",
    name: "add_cloud_links",
    createsTables: ["cloud_links", "cloud_link_documents", "cloud_link_files", "cloud_receives"],
    modifiesTables: [],
    async up(db) {
      for (const statement of CLOUD_LINKS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS cloud_receives");
      await db.execute("DROP TABLE IF EXISTS cloud_link_files");
      await db.execute("DROP TABLE IF EXISTS cloud_link_documents");
      await db.execute("DROP TABLE IF EXISTS cloud_links");
    }
  },
  {
    version: "20261130_000008",
    name: "add_cloud_sends",
    createsTables: ["cloud_sends"],
    modifiesTables: [],
    async up(db) {
      for (const statement of CLOUD_SENDS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS cloud_sends");
    }
  },

  // The turn-scoped blocks a chat turn sends after a user message, kept on
  // that message so later turns replay them unchanged.
  {
    version: "20261130_000009",
    name: "add_message_turn_context",
    createsTables: [],
    modifiesTables: ["nodetool_messages"],
    async up(db) {
      if (!(await db.tableExists("nodetool_messages"))) return;
      if (!(await db.columnExists("nodetool_messages", "turn_context"))) {
        await db.execute(MESSAGE_TURN_CONTEXT_DDL);
      }
    },
    async down() {
      // The column stays: without it a thread's next turn resends every block.
    }
  },
  {
    version: "20261130_000010",
    name: "add_project_file_lists",
    createsTables: ["project_erased_files", "project_missing_files"],
    modifiesTables: [],
    async up(db) {
      for (const statement of PROJECT_FILE_LISTS_DDL) {
        await db.execute(db.dbType === "sqlite" ? statement : statement.replace(/size INTEGER/g, "size BIGINT"));
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS project_missing_files");
      await db.execute("DROP TABLE IF EXISTS project_erased_files");
    }
  },
  {
    version: "20261130_000011",
    name: "add_cloud_link_workspace_files",
    createsTables: ["cloud_link_workspace_files"],
    modifiesTables: [],
    async up(db) {
      for (const statement of CLOUD_LINK_WORKSPACE_FILES_DDL) {
        await db.execute(
          db.dbType === "sqlite" ? statement : statement.replace(/(size|mtime_ms) INTEGER/g, "$1 BIGINT")
        );
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS cloud_link_workspace_files");
    }
  },
  {
    version: "20261130_000012",
    name: "add_receive_workspace_files",
    createsTables: ["project_workspace_hashes", "revision_set_workspace_files"],
    modifiesTables: [],
    async up(db) {
      for (const statement of RECEIVE_WORKSPACE_FILES_DDL) {
        await db.execute(
          db.dbType === "sqlite" ? statement : statement.replace(/(size|mtime_ms) INTEGER/g, "$1 BIGINT")
        );
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS revision_set_workspace_files");
      await db.execute("DROP TABLE IF EXISTS project_workspace_hashes");
    }
  },
  // Publishing an app writes `save_type: "publish"` into the bound workflow's
  // history. The 20260104 migration added `save_type` with a CHECK listing only
  // the save types of that time, so every database it ran on rejected the
  // publish. The SQLite baseline never had the constraint, so fresh SQLite
  // databases already accept the row.
  {
    version: "20261201_000001",
    name: "allow_publish_workflow_save_type",
    createsTables: [],
    modifiesTables: ["nodetool_workflow_versions"],
    async up(db) {
      if (db.dbType === "postgres") {
        await db.execute(
          "ALTER TABLE nodetool_workflow_versions DROP CONSTRAINT IF EXISTS nodetool_workflow_versions_save_type_check"
        );
        return;
      }
      await dropSqliteSaveTypeCheck(db);
    },
    async down() {
      // The constraint stays dropped: restoring it would reject published rows.
    }
  },
  // ── Create text_document_versions ───────────────────────────────────
  // Whole-Markdown history of a document (a text asset), document editor
  // PRD R11. The cascade drops a deleted asset's history with it.
  {
    version: "20261202_000001",
    name: "create_text_document_versions",
    createsTables: ["text_document_versions"],
    modifiesTables: [],
    async up(db) {
      for (const statement of TEXT_DOCUMENT_VERSIONS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP INDEX IF EXISTS idx_tdv_asset_version");
      await db.execute("DROP INDEX IF EXISTS idx_tdv_asset_cause");
      await db.execute("DROP INDEX IF EXISTS idx_tdv_user");
      await db.execute("DROP INDEX IF EXISTS idx_tdv_asset");
      await db.execute("DROP TABLE IF EXISTS text_document_versions");
    }
  },
  // ── Create the library index ────────────────────────────────────────
  // docs/plans/library-search.md, D2: item and chunk tables plus the lexical
  // index, an FTS5 table on SQLite and a tsvector column on PostgreSQL.
  {
    version: "20261203_000001",
    name: "create_library_search_index",
    createsTables: ["nodetool_search_items", "nodetool_search_chunks", "nodetool_search_leases"],
    modifiesTables: [],
    async up(db) {
      for (const statement of SEARCH_INDEX_TABLES_DDL) await db.execute(statement);
      await db.execute(SEARCH_LEASES_DDL);
      if (db.dbType === "postgres") {
        await db.execute("ALTER TABLE nodetool_search_leases ENABLE ROW LEVEL SECURITY");
      }
      const lexical =
        db.dbType === "postgres" ? SEARCH_INDEX_PG_FTS_DDL : SEARCH_INDEX_SQLITE_FTS_DDL;
      for (const statement of lexical) await db.execute(statement);
    },
    async down(db) {
      if (db.dbType === "sqlite") {
        await db.execute("DROP TRIGGER IF EXISTS nodetool_search_chunks_au");
        await db.execute("DROP TRIGGER IF EXISTS nodetool_search_chunks_ad");
        await db.execute("DROP TRIGGER IF EXISTS nodetool_search_chunks_ai");
        await db.execute("DROP TABLE IF EXISTS nodetool_search_chunks_fts");
      }
      await db.execute("DROP TABLE IF EXISTS nodetool_search_leases");
      await db.execute("DROP TABLE IF EXISTS nodetool_search_chunks");
      await db.execute("DROP TABLE IF EXISTS nodetool_search_items");
    }
  },
  // ── Library index enrichment state ──────────────────────────────────
  // docs/plans/library-search.md, D15: captions and transcripts are written
  // by a separate pass, so each item records what it was enriched from.
  {
    version: "20261204_000001",
    name: "add_library_search_enrichment",
    createsTables: [],
    modifiesTables: ["nodetool_search_items"],
    async up(db) {
      if (!(await db.tableExists("nodetool_search_items"))) return;
      for (const [name, type] of SEARCH_ENRICHMENT_COLUMNS) {
        if (!(await db.columnExists("nodetool_search_items", name))) {
          await db.execute(`ALTER TABLE nodetool_search_items ADD COLUMN ${name} ${type}`);
        }
      }
    },
    async down() {
      // The columns stay: dropping them would only make every item enrich again.
    }
  },
  // ── Library index image vectors ─────────────────────────────────────
  // Images are embedded by a multimodal model in their own pass, so each
  // item records what its image vector was made from.
  {
    version: "20261205_000001",
    name: "add_library_search_image_embeddings",
    createsTables: [],
    modifiesTables: ["nodetool_search_items"],
    async up(db) {
      if (!(await db.tableExists("nodetool_search_items"))) return;
      for (const [name, type] of SEARCH_IMAGE_EMBEDDING_COLUMNS) {
        if (!(await db.columnExists("nodetool_search_items", name))) {
          await db.execute(`ALTER TABLE nodetool_search_items ADD COLUMN ${name} ${type}`);
        }
      }
    },
    async down() {
      // The columns stay: dropping them would only make every image embed again.
    }
  },
  // ── Share role limits ───────────────────────────────────────────────
  // An owner's demotion or removal holds when the person redeems a link
  // they kept.
  {
    version: "20261206_000001",
    name: "add_share_role_limits",
    createsTables: ["nodetool_share_role_limits"],
    modifiesTables: [],
    async up(db) {
      for (const statement of SHARE_ROLE_LIMITS_DDL) await db.execute(statement);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_share_role_limits");
    }
  },
  // ── Declared files of a transfer ────────────────────────────────────
  // A stage accepts only the files the transfer's manifest declares.
  {
    version: "20261206_000002",
    name: "add_cloud_transfer_manifest_files",
    createsTables: [],
    modifiesTables: ["cloud_transfers"],
    async up(db) {
      if (!(await db.tableExists("cloud_transfers"))) return;
      if (!(await db.columnExists("cloud_transfers", "manifest_files"))) {
        await db.execute(CLOUD_TRANSFER_MANIFEST_FILES_DDL);
      }
    },
    async down() {
      // The column stays: open transfers would lose their declared files.
    }
  },
  // ── Results of document saves ───────────────────────────────────────
  // A save whose reply was lost is delivered again and gets its result back.
  {
    version: "20261207_000001",
    name: "add_document_mutations",
    createsTables: ["document_mutations"],
    modifiesTables: [],
    async up(db) {
      for (const statement of DOCUMENT_MUTATIONS_DDL) await db.execute(statement);
      if (db.dbType === "postgres") {
        await db.execute("ALTER TABLE document_mutations ENABLE ROW LEVEL SECURITY");
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS document_mutations");
    }
  },
  // A replay of a save that moved a document removes the file it left.
  {
    version: "20261207_000002",
    name: "add_document_mutation_left_file",
    createsTables: [],
    modifiesTables: ["document_mutations"],
    async up(db) {
      if (!(await db.tableExists("document_mutations"))) return;
      if (!(await db.columnExists("document_mutations", "left_file_json"))) {
        await db.execute(DOCUMENT_MUTATION_LEFT_FILE_DDL);
      }
    },
    async down() {
      // The column stays: a replay of a recorded move would leave its file.
    }
  },
  // Historical dual-writer change_log migration preserved in history so
  // existing databases at 20261208_000001 can upgrade to 20261209_000001 and
  // roll back cleanly without missing-migration errors.
  {
    version: "20261208_000001",
    name: "add_change_log",
    createsTables: ["change_log"],
    modifiesTables: [],
    async up(db) {
      await createHistoricalChangeLog(db);
    },
    async down(db) {
      await dropHistoricalChangeLog(db);
    }
  },
  // Remove the retired dual-writer change_log table and all 31 SQLite triggers
  // installed by 20261208_000001 (T20).
  {
    version: "20261209_000001",
    name: "drop_change_log",
    createsTables: [],
    modifiesTables: [],
    async up(db) {
      await dropHistoricalChangeLog(db);
    },
    async down(db) {
      await createHistoricalChangeLog(db);
    }
  },
  // Idempotent SQLite baseline repair for databases that previously recorded
  // 20261001_000000 through a plain-object adapter that skipped
  // `applySqliteBaseline`, leaving baseline columns/indexes (including
  // `idx_oauth_user_provider_account`) missing (A1R4-1).
  {
    version: "20261210_000001",
    name: "repair_sqlite_baseline_constraints",
    createsTables: [],
    modifiesTables: [],
    async up(db) {
      if (db instanceof SQLiteMigrationAdapter) {
        applySqliteBaseline(db.rawDatabase, () => db.assertAliveSync());
      }
    },
    async down() {
      // Additive baseline repair has no destructive inverse.
    }
  },
  // The staged daemon import of a generation output: {handle, assetId} is
  // stored before assets.import, so recovery replays the same handle
  // (sidecar.md 4.4).
  {
    version: "20261211_000001",
    name: "add_generation_output_pending_import",
    createsTables: [],
    modifiesTables: ["nodetool_generation_outputs"],
    async up(db) {
      if (!(await db.tableExists("nodetool_generation_outputs"))) return;
      if (!(await db.columnExists("nodetool_generation_outputs", "pending_import"))) {
        await db.execute(GENERATION_OUTPUT_PENDING_IMPORT_DDL);
      }
    },
    async down() {
      // The column stays: dropping it would lose a staged import.
    }
  },
  // The daemon's write count of the generic row kinds: an `expect` on it
  // fences a read against every later write, also within one millisecond.
  {
    version: "20261212_000001",
    name: "add_generic_row_version",
    createsTables: [],
    modifiesTables: GENERIC_ROW_VERSION_DDL.map((change) => change.table),
    async up(db) {
      for (const change of GENERIC_ROW_VERSION_DDL) {
        if (!(await db.tableExists(change.table))) continue;
        if (await db.columnExists(change.table, "row_version")) continue;
        await db.execute(db.dbType === "postgres" ? change.postgres : change.sqlite);
      }
    },
    async down() {
      // The column stays: dropping it would end the fence of a running daemon.
    }
  },
  {
    version: "20261213_000001",
    name: "create_credit_reservations",
    createsTables: ["nodetool_credit_reservations"],
    modifiesTables: [],
    async up(db) {
      for (const statement of creditReservationsDdl(db.dbType)) {
        await db.execute(statement);
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_credit_reservations");
    }
  },
  // Unified headless live document state (D1): monotonic integer `revision`
  // on the remaining six document tables, replay metadata on
  // `document_mutations`, `document_undo_entries`, and
  // `document_revision_deltas`.
  {
    version: "20261214_000001",
    name: "add_live_document_state",
    createsTables: ["document_undo_entries", "document_revision_deltas"],
    modifiesTables: [
      "nodetool_workflows",
      "scripts",
      "applications",
      "js_scripts",
      "games",
      "nodetool_assets",
      "document_mutations"
    ],
    async up(db) {
      for (const entry of DOCUMENT_REVISION_COLUMNS) {
        if (!(await db.tableExists(entry.table))) continue;
        if (await db.columnExists(entry.table, "revision")) continue;
        await db.execute(entry.ddl);
      }
      if (await db.tableExists("document_mutations")) {
        for (const entry of DOCUMENT_MUTATION_LIVE_COLUMNS) {
          if (await db.columnExists("document_mutations", entry.column)) continue;
          await db.execute(entry.ddl);
        }
      }
      for (const statement of DOCUMENT_UNDO_ENTRIES_DDL) {
        await db.execute(statement);
      }
      for (const statement of DOCUMENT_REVISION_DELTAS_DDL) {
        await db.execute(statement);
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS document_revision_deltas");
      await db.execute("DROP TABLE IF EXISTS document_undo_entries");
      // Additive columns stay in place to preserve existing rows.
    }
  },
  {
    version: "20261215_000001",
    name: "create_mcp_connections",
    createsTables: ["nodetool_mcp_connections"],
    modifiesTables: [],
    async up(db) {
      for (const statement of mcpConnectionsDdl(
        db.dbType === "postgres" ? "postgres" : "sqlite"
      )) {
        await db.execute(statement);
      }
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS nodetool_mcp_connections");
    }
  }
];

const HISTORICAL_CHANGE_LOG_TABLES: readonly { table: string; kind: string }[] = [
  { table: "nodetool_assets", kind: "asset" },
  { table: "nodetool_workflows", kind: "workflow" },
  { table: "nodetool_jobs", kind: "job" },
  { table: "nodetool_threads", kind: "thread" },
  { table: "nodetool_messages", kind: "message" },
  { table: "scripts", kind: "script" },
  { table: "storyboards", kind: "storyboard" },
  { table: "image_documents", kind: "image_document" },
  { table: "timeline_sequences", kind: "timeline" },
  { table: "projects", kind: "project" }
];

const HISTORICAL_CHANGE_LOG_FILE_SYNC_COLUMNS = new Set([
  "file_path",
  "file_hash",
  "file_error"
]);

const HISTORICAL_CHANGE_LOG_COLUMNS = `kind TEXT NOT NULL,
    row_id TEXT NOT NULL,
    event TEXT NOT NULL,
    updated_at TEXT,
    schema_version INTEGER,
    owner_user_id TEXT,
    project_id TEXT,
    shared_with_json TEXT,
    writer_instance TEXT,
    ops_json TEXT`;

const HISTORICAL_CHANGE_LOG_SQLITE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS change_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    ${HISTORICAL_CHANGE_LOG_COLUMNS}
  )`,
  `CREATE INDEX IF NOT EXISTS idx_change_log_row ON change_log (kind, row_id)`
];

const HISTORICAL_CHANGE_LOG_POSTGRES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS change_log (
    seq INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    ${HISTORICAL_CHANGE_LOG_COLUMNS}
  )`,
  `CREATE INDEX IF NOT EXISTS idx_change_log_row ON change_log (kind, row_id)`
];

function historicalChangeLogTriggerStatements(
  columnsOf: (table: string) => readonly string[] | null
): string[] {
  const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
  const statements: string[] = [
    "DROP TRIGGER IF EXISTS change_log_prune",
    "CREATE TRIGGER change_log_prune AFTER INSERT ON change_log BEGIN DELETE FROM change_log WHERE seq <= NEW.seq - 10000; END"
  ];
  for (const { table, kind } of HISTORICAL_CHANGE_LOG_TABLES) {
    const columns = columnsOf(table);
    if (!columns || !columns.includes("id")) continue;
    const has = (c: string) => columns.includes(c);
    const values = (row: "NEW" | "OLD", event: string) =>
      [
        `'${kind}'`,
        `${row}.id`,
        `'${event}'`,
        has("updated_at") ? `${row}.updated_at` : "NULL",
        has("schema_version") ? `${row}.schema_version` : "NULL",
        has("user_id") ? `${row}.user_id` : "NULL",
        has("project_id") ? `${row}.project_id` : "NULL"
      ].join(", ");
    const insert = (row: "NEW" | "OLD", event: string) =>
      `INSERT INTO change_log (kind, row_id, event, updated_at, schema_version, owner_user_id, project_id) VALUES (${values(row, event)});`;
    const watched = columns.filter((c) => !HISTORICAL_CHANGE_LOG_FILE_SYNC_COLUMNS.has(c));
    const changed = watched.map((c) => `OLD.${quote(c)} IS NOT NEW.${quote(c)}`).join(" OR ");
    statements.push(
      `DROP TRIGGER IF EXISTS change_log_${table}_insert`,
      `CREATE TRIGGER change_log_${table}_insert AFTER INSERT ON ${table} BEGIN ${insert("NEW", "created")} END`,
      `DROP TRIGGER IF EXISTS change_log_${table}_update`,
      `CREATE TRIGGER change_log_${table}_update AFTER UPDATE ON ${table} WHEN ${changed} BEGIN ${insert("NEW", "updated")} END`,
      `DROP TRIGGER IF EXISTS change_log_${table}_delete`,
      `CREATE TRIGGER change_log_${table}_delete AFTER DELETE ON ${table} BEGIN ${insert("OLD", "deleted")} END`
    );
  }
  return statements;
}

async function createHistoricalChangeLog(db: MigrationDBAdapter): Promise<void> {
  if (db.dbType === "postgres") {
    for (const statement of HISTORICAL_CHANGE_LOG_POSTGRES_DDL) await db.execute(statement);
    await db.execute("ALTER TABLE change_log ENABLE ROW LEVEL SECURITY");
    return;
  }
  for (const statement of HISTORICAL_CHANGE_LOG_SQLITE_DDL) await db.execute(statement);
  const columns = new Map<string, string[]>();
  for (const { table } of HISTORICAL_CHANGE_LOG_TABLES) {
    if (await db.tableExists(table)) columns.set(table, await db.getColumns(table));
  }
  for (const statement of historicalChangeLogTriggerStatements((t) => columns.get(t) ?? null)) {
    await db.execute(statement);
  }
}

async function dropHistoricalChangeLog(db: MigrationDBAdapter): Promise<void> {
  if (db.dbType !== "postgres") {
    await db.execute("DROP TRIGGER IF EXISTS change_log_prune");
    for (const { table } of HISTORICAL_CHANGE_LOG_TABLES) {
      for (const op of ["insert", "update", "delete"]) {
        await db.execute(`DROP TRIGGER IF EXISTS change_log_${table}_${op}`);
      }
    }
  }
  await db.execute("DROP TABLE IF EXISTS change_log");
}

interface SqliteTableInfoColumn {
  name: string;
  type: string;
  notnull: number;
  dfltValue: string | null;
  pk: number;
}

const WORKFLOW_VERSIONS_COLUMN_TYPES: Readonly<Record<string, "TEXT" | "INTEGER">> =
  {
    id: "TEXT",
    workflow_id: "TEXT",
    user_id: "TEXT",
    name: "TEXT",
    description: "TEXT",
    graph: "TEXT",
    version: "INTEGER",
    save_type: "TEXT",
    autosave_metadata: "TEXT",
    created_at: "TEXT"
  };

const WORKFLOW_VERSIONS_NOT_NULL_ALWAYS = [
  "workflow_id",
  "user_id",
  "version",
  "created_at"
] as const;

const WORKFLOW_VERSIONS_NULLABLE_ALWAYS = [
  "name",
  "description",
  "autosave_metadata"
] as const;

function normalizeSqliteDefaultLiteral(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  const singleQuoted = /^'(.*)'$/s.exec(trimmed);
  return singleQuoted ? singleQuoted[1]! : trimmed;
}

type WorkflowVersionsSchemaVariant = "legacy" | "baseline";

async function readWorkflowVersionsTableInfo(
  db: MigrationDBAdapter,
  tableName: "nodetool_workflow_versions" | "nodetool_workflow_versions__new"
): Promise<SqliteTableInfoColumn[]> {
  const rows = await db.fetchall(`PRAGMA table_info("${tableName}")`);
  return rows.map((row) => ({
    name: String(row.name),
    type: String(row.type ?? "").trim().toUpperCase(),
    notnull: Number(row.notnull ?? 0),
    dfltValue:
      row.dflt_value === null || row.dflt_value === undefined
        ? null
        : String(row.dflt_value),
    pk: Number(row.pk ?? 0)
  }));
}

async function validateWorkflowVersionsSchema(
  db: MigrationDBAdapter,
  tableName: "nodetool_workflow_versions" | "nodetool_workflow_versions__new"
): Promise<{ columns: string[]; variant: WorkflowVersionsSchemaVariant }> {
  const info = await readWorkflowVersionsTableInfo(db, tableName);
  const byName = new Map(info.map((col) => [col.name, col]));
  const expectedNames = Object.keys(WORKFLOW_VERSIONS_COLUMN_TYPES);

  const missing = expectedNames.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Cannot migrate ${tableName}: missing required columns (${missing.join(", ")}).`
    );
  }
  const unexpected = info
    .map((col) => col.name)
    .filter((name) => !(name in WORKFLOW_VERSIONS_COLUMN_TYPES));
  if (unexpected.length > 0) {
    throw new Error(
      `Cannot migrate ${tableName}: unexpected columns (${unexpected.join(", ")}).`
    );
  }

  const pkCols = info.filter((col) => col.pk > 0);
  if (pkCols.length !== 1 || pkCols[0]!.name !== "id" || pkCols[0]!.pk !== 1) {
    throw new Error(
      `Cannot migrate ${tableName}: primary key must be single column (id).`
    );
  }

  for (const [colName, expectedType] of Object.entries(
    WORKFLOW_VERSIONS_COLUMN_TYPES
  )) {
    const col = byName.get(colName)!;
    if (col.type !== expectedType) {
      throw new Error(
        `Cannot migrate ${tableName}: column ${colName} has type "${col.type}", expected "${expectedType}".`
      );
    }
  }

  for (const colName of WORKFLOW_VERSIONS_NOT_NULL_ALWAYS) {
    if (byName.get(colName)!.notnull !== 1) {
      throw new Error(
        `Cannot migrate ${tableName}: column ${colName} must be NOT NULL.`
      );
    }
  }

  for (const colName of WORKFLOW_VERSIONS_NULLABLE_ALWAYS) {
    if (byName.get(colName)!.notnull !== 0) {
      throw new Error(
        `Cannot migrate ${tableName}: column ${colName} must be nullable.`
      );
    }
  }

  const versionDefault = normalizeSqliteDefaultLiteral(
    byName.get("version")!.dfltValue
  );
  if (versionDefault !== "1") {
    throw new Error(
      `Cannot migrate ${tableName}: column version must default to 1.`
    );
  }

  const saveTypeDefault = normalizeSqliteDefaultLiteral(
    byName.get("save_type")!.dfltValue
  );
  if (saveTypeDefault !== "manual") {
    throw new Error(
      `Cannot migrate ${tableName}: column save_type must default to 'manual'.`
    );
  }

  const idCol = byName.get("id")!;
  const graphCol = byName.get("graph")!;
  const saveTypeCol = byName.get("save_type")!;
  const nameCol = byName.get("name")!;
  const descCol = byName.get("description")!;
  const metaCol = byName.get("autosave_metadata")!;

  const isBaselineVariant =
    idCol.notnull === 1 &&
    graphCol.notnull === 1 &&
    saveTypeCol.notnull === 1 &&
    nameCol.dfltValue === null &&
    descCol.dfltValue === null &&
    graphCol.dfltValue === null &&
    metaCol.dfltValue === null;

  const isLegacyVariant = saveTypeCol.notnull === 0;

  if (!isBaselineVariant && !isLegacyVariant) {
    throw new Error(
      `Cannot migrate ${tableName}: table constraints do not match the legacy or baseline nodetool_workflow_versions schema.`
    );
  }

  return {
    columns: info.map((col) => col.name),
    variant: isBaselineVariant ? "baseline" : "legacy"
  };
}

async function hasNonBaselinedLegacyWorkflowVersionsMigration(
  db: MigrationDBAdapter
): Promise<boolean> {
  if (!(await db.tableExists("_nodetool_migrations"))) {
    return false;
  }
  const row = await db.fetchone(
    "SELECT baselined FROM _nodetool_migrations WHERE version = ?",
    ["20260102_000000"]
  );
  return row !== null && Number(row.baselined) === 0;
}

async function hasUniqueWorkflowVersionIndex(
  db: MigrationDBAdapter
): Promise<boolean> {
  const indexes = await db.fetchall(
    'PRAGMA index_list("nodetool_workflow_versions")'
  );
  for (const idx of indexes) {
    if (Number(idx.unique) !== 1) continue;
    const idxName = String(idx.name);
    const cols = await db.fetchall(
      `PRAGMA index_info("${idxName.replace(/"/g, '""')}")`
    );
    const colNames = cols
      .sort((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((c) => String(c.name));
    if (
      colNames.length === 2 &&
      colNames[0] === "workflow_id" &&
      colNames[1] === "version"
    ) {
      return true;
    }
  }
  return false;
}

async function ensureWorkflowVersionIndexes(
  db: MigrationDBAdapter,
  options: { legacy: boolean }
): Promise<void> {
  const existingIndexes = await db.fetchall(
    "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
    ["nodetool_workflow_versions"]
  );
  const names = new Set(existingIndexes.map((row) => String(row.name)));
  const hasWorkflowIdIndex =
    names.has("idx_wv_workflow_id") ||
    names.has("idx_nodetool_workflow_versions_workflow_id");
  const hasSaveTypeIndex =
    names.has(
      "idx_nodetool_workflow_versions_workflow_id_save_type_created_at"
    ) || names.has("idx_nodetool_workflow_versions_save_type");

  if (options.legacy) {
    if (!(await hasUniqueWorkflowVersionIndex(db))) {
      await db.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS "idx_nodetool_workflow_versions_workflow_version" ON "nodetool_workflow_versions" ("workflow_id", "version")'
      );
    }
    if (!hasWorkflowIdIndex) {
      await db.execute(
        'CREATE INDEX IF NOT EXISTS "idx_nodetool_workflow_versions_workflow_id" ON "nodetool_workflow_versions" ("workflow_id")'
      );
    }
    if (!hasSaveTypeIndex) {
      await db.execute(
        'CREATE INDEX IF NOT EXISTS "idx_nodetool_workflow_versions_save_type" ON "nodetool_workflow_versions" ("workflow_id", "save_type", "created_at")'
      );
    }
    if (
      (await db.tableExists("_nodetool_migrations")) &&
      (await db.fetchone(
        "SELECT 1 FROM _nodetool_migrations WHERE version = ?",
        [SQLITE_BASELINE_VERSION]
      )) !== null
    ) {
      if (!names.has("idx_wv_workflow_id")) {
        await db.execute(
          'CREATE INDEX IF NOT EXISTS "idx_wv_workflow_id" ON "nodetool_workflow_versions" ("workflow_id")'
        );
      }
      if (!names.has("idx_wv_user_id")) {
        await db.execute(
          'CREATE INDEX IF NOT EXISTS "idx_wv_user_id" ON "nodetool_workflow_versions" ("user_id")'
        );
      }
      if (
        !names.has(
          "idx_nodetool_workflow_versions_workflow_id_save_type_created_at"
        )
      ) {
        await db.execute(
          'CREATE INDEX IF NOT EXISTS "idx_nodetool_workflow_versions_workflow_id_save_type_created_at" ON "nodetool_workflow_versions" ("workflow_id", "save_type", "created_at")'
        );
      }
    }
    return;
  }

  if (!hasWorkflowIdIndex) {
    await db.execute(
      'CREATE INDEX IF NOT EXISTS "idx_wv_workflow_id" ON "nodetool_workflow_versions" ("workflow_id")'
    );
  }
  if (!hasSaveTypeIndex) {
    await db.execute(
      'CREATE INDEX IF NOT EXISTS "idx_nodetool_workflow_versions_workflow_id_save_type_created_at" ON "nodetool_workflow_versions" ("workflow_id", "save_type", "created_at")'
    );
  }
  if (!names.has("idx_wv_user_id")) {
    await db.execute(
      'CREATE INDEX IF NOT EXISTS "idx_wv_user_id" ON "nodetool_workflow_versions" ("user_id")'
    );
  }
}

/**
 * SQLite cannot drop a column constraint, so rebuild the table from its own
 * stored definition minus the CHECK, then restore its indexes. Inspects both
 * the main table and any surviving `__new` table from an interrupted rebuild
 * before deciding to return so a missing main table is validated and recovered
 * (including legacy `(workflow_id, version)` uniqueness) or rejected.
 */
async function dropSqliteSaveTypeCheck(db: MigrationDBAdapter): Promise<void> {
  const table = "nodetool_workflow_versions";
  const tempTable = `${table}__new`;
  const check = /\s*CHECK\s*\(\s*save_type\s+IN\s*\([^)]*\)\s*\)/i;

  const current = await db.fetchone(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
    [table]
  );
  const replacement = await db.fetchone(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
    [tempTable]
  );

  // Crash recovery: main table was dropped before RENAME completed.
  if (!current) {
    if (!replacement) {
      throw new Error(
        `Cannot migrate ${table}: neither ${table} nor ${tempTable} exists.`
      );
    }
    const replacementDef = String(replacement.sql ?? "");
    if (check.test(replacementDef)) {
      throw new Error(
        `Cannot recover ${table}: replacement table ${tempTable} still carries the obsolete save_type CHECK constraint.`
      );
    }
    const validated = await validateWorkflowVersionsSchema(db, tempTable);
    if (validated.variant !== "legacy") {
      throw new Error(
        `Cannot recover ${table}: replacement table ${tempTable} does not match the rebuilt legacy schema.`
      );
    }
    await db.execute(`ALTER TABLE ${tempTable} RENAME TO ${table}`);
    await ensureWorkflowVersionIndexes(db, { legacy: true });
    return;
  }

  const definition = String(current.sql ?? "");
  if (!check.test(definition)) {
    if (replacement) {
      throw new Error(
        `Ambiguous ${table} migration state: ${table} has no save_type CHECK constraint, but ${tempTable} also exists.`
      );
    }
    const validated = await validateWorkflowVersionsSchema(db, table);
    const legacy =
      validated.variant === "legacy" ||
      (await hasNonBaselinedLegacyWorkflowVersionsMigration(db));
    await ensureWorkflowVersionIndexes(db, { legacy });
    return;
  }

  const indexes = await db.fetchall(
    "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
    [table]
  );
  const validated = await validateWorkflowVersionsSchema(db, table);
  const columns = validated.columns.map((name) => `"${name}"`).join(", ");
  const rebuilt = definition
    .replace(check, "")
    .replace(
      /^CREATE TABLE\s+("?)nodetool_workflow_versions\1/i,
      `CREATE TABLE ${tempTable}`
    );
  if (rebuilt === definition || !rebuilt.includes(tempTable)) {
    throw new Error(
      `Cannot rebuild ${table}: unexpected CREATE TABLE definition.`
    );
  }
  await db.execute(`DROP TABLE IF EXISTS ${tempTable}`);
  await db.execute(rebuilt);
  await db.execute(
    `INSERT INTO ${tempTable} (${columns}) SELECT ${columns} FROM ${table}`
  );
  await db.execute(`DROP TABLE ${table}`);
  await db.execute(`ALTER TABLE ${tempTable} RENAME TO ${table}`);
  for (const index of indexes) {
    const sql = String(index.sql).replace(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE $1INDEX IF NOT EXISTS "
    );
    await db.execute(sql);
  }
}

/**
 * Replace each JSON string literal in `column` with the text it encodes, when
 * `accept` says that text is what the column should hold.
 */
async function unwrapDoubleEncoded(
  db: MigrationDBAdapter,
  table: string,
  column: string,
  accept: (inner: string) => boolean
): Promise<void> {
  if (!(await db.tableExists(table))) return;
  const rows = await db.fetchall(
    `SELECT id, ${column} AS value FROM ${table}
      WHERE ${column} LIKE '"%'`
  );
  for (const row of rows) {
    let inner: unknown;
    try {
      inner = JSON.parse(String(row.value));
      if (typeof inner !== "string" || !accept(inner)) continue;
    } catch {
      continue;
    }
    await db.execute(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [
      inner,
      row.id
    ]);
  }
}

/**
 * Collapse what the missing constraints allowed: two snapshots sharing a
 * version number, and two snapshots flagged released. The newest row wins in
 * both cases, which is the one a client last saw.
 */
async function dedupeApplicationVersions(
  db: MigrationDBAdapter
): Promise<void> {
  const duplicates = await db.fetchall(
    `SELECT application_id, version
       FROM application_versions
      GROUP BY application_id, version
     HAVING COUNT(*) > 1`
  );
  for (const duplicate of duplicates) {
    const rows = await db.fetchall(
      `SELECT id FROM application_versions
        WHERE application_id = ? AND version = ?
        ORDER BY created_at DESC, id DESC`,
      [duplicate.application_id, duplicate.version]
    );
    for (const row of rows.slice(1)) {
      await db.execute("DELETE FROM application_versions WHERE id = ?", [
        row.id
      ]);
    }
  }

  const multiReleased = await db.fetchall(
    `SELECT application_id
       FROM application_versions
      WHERE released = 1
      GROUP BY application_id
     HAVING COUNT(*) > 1`
  );
  for (const app of multiReleased) {
    const rows = await db.fetchall(
      `SELECT id FROM application_versions
        WHERE application_id = ? AND released = 1
        ORDER BY version DESC`,
      [app.application_id]
    );
    for (const row of rows.slice(1)) {
      await db.execute(
        "UPDATE application_versions SET released = 0 WHERE id = ?",
        [row.id]
      );
    }
  }
}

/** The columns and indexes each child table is rebuilt with under SQLite. */
const SQLITE_CHILD_TABLES: Record<
  string,
  { definition: string; columns: string[]; indexes: string[] }
> = {
  application_versions: {
    definition: `
      id TEXT PRIMARY KEY NOT NULL,
      application_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
      user_id TEXT,
      version INTEGER NOT NULL,
      document TEXT NOT NULL,
      capabilities TEXT NOT NULL,
      workflow_graphs TEXT,
      released INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    `,
    columns: [
      "id",
      "application_id",
      "user_id",
      "version",
      "document",
      "capabilities",
      "workflow_graphs",
      "released",
      "created_at"
    ],
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_application_version_app ON application_versions (application_id)",
      "CREATE INDEX IF NOT EXISTS idx_application_version_released ON application_versions (released)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_application_version_app_version ON application_versions (application_id, version)"
    ]
  },
  application_invocations: {
    definition: `
      id TEXT PRIMARY KEY NOT NULL,
      application_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
      user_id TEXT,
      version INTEGER,
      invocation_id TEXT NOT NULL,
      operation_id TEXT NOT NULL DEFAULT '',
      estimated_usd REAL NOT NULL DEFAULT 0,
      actual_usd REAL,
      status TEXT NOT NULL DEFAULT 'running',
      created_at TEXT NOT NULL,
      settled_at TEXT
    `,
    columns: [
      "id",
      "application_id",
      "user_id",
      "version",
      "invocation_id",
      "operation_id",
      "estimated_usd",
      "actual_usd",
      "status",
      "created_at",
      "settled_at"
    ],
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_application_invocation_app ON application_invocations (application_id)",
      "CREATE INDEX IF NOT EXISTS idx_application_invocation_created ON application_invocations (created_at)",
      "CREATE INDEX IF NOT EXISTS idx_application_invocation_invocation ON application_invocations (invocation_id)"
    ]
  },
  application_budgets: {
    definition: `
      application_id TEXT PRIMARY KEY NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
      period TEXT NOT NULL DEFAULT 'month',
      max_usd REAL,
      max_invocations INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    `,
    columns: [
      "application_id",
      "period",
      "max_usd",
      "max_invocations",
      "created_at",
      "updated_at"
    ],
    indexes: []
  }
};

/**
 * Point a child table at `applications.id` with ON DELETE CASCADE.
 *
 * PostgreSQL takes the constraint directly. SQLite cannot add one to an
 * existing table, so the table is rebuilt — the standard copy/drop/rename —
 * and skipped entirely once the declaration is there.
 */
async function addApplicationForeignKey(
  db: MigrationDBAdapter,
  table: string
): Promise<void> {
  if (db.dbType === "postgres") {
    const existing = await db.fetchone(
      "SELECT 1 AS found FROM pg_constraint WHERE conname = ?",
      [`${table}_application_id_fkey`]
    );
    if (existing) return;
    await db.execute(
      `ALTER TABLE ${table}
         ADD CONSTRAINT ${table}_application_id_fkey
         FOREIGN KEY (application_id) REFERENCES applications (id)
         ON DELETE CASCADE`
    );
    return;
  }

  const spec = SQLITE_CHILD_TABLES[table];
  if (!spec) return;
  const current = await db.fetchone(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
    [table]
  );
  if (String(current?.sql ?? "").includes("REFERENCES")) {
    for (const index of spec.indexes) await db.execute(index);
    return;
  }

  const columns = spec.columns.join(", ");
  await db.execute(`DROP TABLE IF EXISTS ${table}__new`);
  await db.execute(`CREATE TABLE ${table}__new (${spec.definition})`);
  await db.execute(
    `INSERT INTO ${table}__new (${columns}) SELECT ${columns} FROM ${table}`
  );
  await db.execute(`DROP TABLE ${table}`);
  await db.execute(`ALTER TABLE ${table}__new RENAME TO ${table}`);
  for (const index of spec.indexes) await db.execute(index);
}
