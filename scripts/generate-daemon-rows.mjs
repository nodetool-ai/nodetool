#!/usr/bin/env node
// Writes native/daemon/server/row_descriptors.generated.h: the row descriptors
// of the generic row kinds of rows.generic.v1 (sidecar.md 4.2, contract B of
// docs/plans/native-apps/sidecar-contracts.md). Each column, its type, its NOT
// NULL and its default come from the SQLite Drizzle table in
// packages/models/src/schema/. POLICY below adds what the schema does not say.
//
//   node scripts/generate-daemon-rows.mjs          write the header
//   node scripts/generate-daemon-rows.mjs --check  exit 1 on drift
//
// Reads the built package, so run `npm run build:packages` first.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import {
  appSettings,
  applications,
  assets,
  games,
  generationAttachments,
  generationAttempts,
  generationOutputs,
  imageDocuments,
  imageDocumentVersions,
  jobs,
  jsScripts,
  memories,
  messages,
  predictions,
  projects,
  runEvents,
  scripts,
  storyboards,
  threads,
  timelineSequences,
  timelineSequenceVersions,
  triggerInputs,
  triggerRegistrations,
  workflows,
  workflowVersions,
  workspaces
} from "@nodetool-ai/models";
import { migrations } from "@nodetool-ai/models/migrations";
import {
  applicationVersions,
  documentRefs,
  documentRefSets,
  documentRevisionDeltas,
  documentUndoEntries,
  jsScriptVersions,
  skills,
  textDocumentVersions
} from "../packages/models/dist/schema/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TARGET = resolve(root, "native/daemon/server/row_descriptors.generated.h");
export const DESCRIPTORS_TARGET = resolve(root, "native/daemon/server/descriptors.json");

const RESERVED_TABLES = new Set([
  "nodetool_secrets",
  "_nodetool_migrations",
  "_nodetool_migration_lock",
  "document_mutations",
  "recovery_copies"
]);
const ALLOWED_OPERATIONS = new Set(["get", "list", "put", "patch", "delete"]);

/**
 * The daemon's rules for each kind, in the order of the descriptor table.
 * `child`: the kind's `generation_id` names the prediction that holds its
 * owner and project. `link`: the column and the kind of the sibling row of
 * the same generation it names. `fixed`: the id, the owner, the project and
 * the parent links, which a patch cannot change. `shortText`: the ids,
 * timestamps, statuses and type names, whose length the daemon bounds and
 * which `order` takes.
 */
export const POLICY = [
  {
    kind: "prediction",
    table: predictions,
    child: false,
    link: null,
    fixed: ["id", "user_id", "project_id"],
    shortText: [
      "id",
      "project_id",
      "status",
      "lifecycle_owner",
      "submission_status",
      "provider_status",
      "output_status",
      "attachment_status",
      "accepted_at",
      "lease_expires_at",
      "next_check_at",
      "cancel_requested_at",
      "reconciled_at",
      "created_at",
      "started_at",
      "completed_at"
    ]
  },
  {
    kind: "generation_attempt",
    table: generationAttempts,
    child: true,
    link: null,
    fixed: ["id", "generation_id"],
    shortText: [
      "id",
      "generation_id",
      "submission_status",
      "provider_status",
      "lease_expires_at",
      "next_check_at",
      "cancel_requested_at",
      "created_at",
      "updated_at"
    ]
  },
  {
    kind: "generation_output",
    table: generationOutputs,
    child: true,
    link: { column: "attempt_id", kind: "generation_attempt" },
    fixed: ["id", "generation_id", "attempt_id"],
    shortText: ["id", "generation_id", "attempt_id", "output_key", "output_type", "asset_id", "status", "created_at", "updated_at"]
  },
  {
    kind: "generation_attachment",
    table: generationAttachments,
    child: true,
    link: { column: "output_id", kind: "generation_output" },
    fixed: ["id", "generation_id", "output_id"],
    shortText: ["id", "generation_id", "output_id", "target_type", "status", "created_at", "updated_at"]
  }
];

const CRUD_OPS = ["get", "list", "put", "patch", "delete"];
const GENERIC_V1_OPS = ["get", "list", "put", "patch"];

function liveHistoryChildren(liveKind) {
  return [
    { table: "document_undo_entries", column: "document_id", filterColumn: "kind", filterValue: liveKind },
    { table: "document_revision_deltas", column: "document_id", filterColumn: "kind", filterValue: liveKind }
  ];
}

function documentCommonChildren(documentType, liveKind = documentType) {
  return [
    { table: "nodetool_document_collaborators", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    { table: "nodetool_document_shares", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    { table: "nodetool_share_role_limits", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    { table: "nodetool_document_refs", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    { table: "nodetool_document_ref_sets", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    { table: "nodetool_document_admitted_files", column: "document_id", filterColumn: "document_type", filterValue: documentType },
    ...liveHistoryChildren(liveKind)
  ];
}

/**
 * Runtime table descriptors for native/daemon/server/descriptors.json (T1, T6).
 * Starts with the four generation tables of rows.generic.v1 and adds the core
 * tables explicitly enabled for generic row access. Reserved tables
 * (nodetool_secrets, migration metadata, retry/recovery tables) are never listed.
 */
export const RUNTIME_POLICY = [
  ...POLICY.map((entry) => ({
    ...entry,
    operations: GENERIC_V1_OPS,
    legacyGeneric: true
  })),
  {
    kind: "script",
    table: scripts,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "timeline_id", "storyboard_id", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    children: documentCommonChildren("script")
  },
  {
    kind: "timeline",
    table: timelineSequences,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "workflow_id", "last_writer_instance", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    schemaVersion: "schema_version",
    writer: "last_writer_instance",
    versions: {
      table: "timeline_sequence_versions",
      foreignKey: "timeline_id",
      copyColumns: ["name", "fps", "width", "height", "duration_ms", "document"],
      minIntervalMs: 300000,
      maxKeep: 20
    },
    children: [{ table: "timeline_sequence_versions", column: "timeline_id" }, ...documentCommonChildren("timeline")]
  },
  {
    kind: "storyboard",
    table: storyboards,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "timeline_id", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    children: documentCommonChildren("storyboard")
  },
  {
    kind: "image_document",
    table: imageDocuments,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "workflow_id", "thumbnail_asset_id", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    versions: {
      table: "image_document_versions",
      foreignKey: "image_document_id",
      copyColumns: ["name", "width", "height", "background_color", "document"],
      minIntervalMs: 300000,
      maxKeep: 20
    },
    children: [{ table: "image_document_versions", column: "image_document_id" }, ...documentCommonChildren("sketch", "image_document")]
  },
  {
    kind: "jsscript",
    table: jsScripts,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    versions: {
      table: "js_script_versions",
      foreignKey: "js_script_id",
      copyColumns: ["name", "document"],
      minIntervalMs: 300000,
      maxKeep: 20
    },
    children: [{ table: "js_script_versions", column: "js_script_id" }, ...documentCommonChildren("jsscript")]
  },
  {
    kind: "application",
    table: applications,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    children: [{ table: "application_versions", column: "application_id" }, ...documentCommonChildren("application")]
  },
  {
    kind: "workflow",
    table: workflows,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "workspace_id", "run_mode", "access", "last_writer_instance", "created_at", "updated_at"],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    schemaVersion: "schema_version",
    writer: "last_writer_instance",
    versions: {
      table: "nodetool_workflow_versions",
      foreignKey: "workflow_id",
      copyColumns: ["name", "description", "graph"],
      minIntervalMs: 300000,
      maxKeep: 20
    },
    children: [
      { table: "nodetool_workflow_versions", column: "workflow_id" },
      { table: "nodetool_workflow_collaborators", column: "workflow_id" },
      { table: "nodetool_workflow_shares", column: "workflow_id" },
      { table: "trigger_registrations", column: "workflow_id" },
      { table: "nodetool_share_role_limits", column: "document_id", filterColumn: "document_type", filterValue: "workflow" },
      { table: "nodetool_document_refs", column: "document_id", filterColumn: "document_type", filterValue: "workflow" },
      { table: "nodetool_document_ref_sets", column: "document_id", filterColumn: "document_type", filterValue: "workflow" },
      { table: "nodetool_document_admitted_files", column: "document_id", filterColumn: "document_type", filterValue: "workflow" },
      ...liveHistoryChildren("workflow")
    ]
  },
  {
    kind: "workflow_version",
    table: workflowVersions,
    operations: CRUD_OPS,
    fixed: ["id", "workflow_id", "user_id"],
    shortText: ["id", "workflow_id", "user_id", "save_type", "created_at"]
  },
  {
    kind: "timeline_version",
    table: timelineSequenceVersions,
    operations: CRUD_OPS,
    fixed: ["id", "timeline_id", "user_id"],
    shortText: ["id", "timeline_id", "user_id", "save_type", "created_at"]
  },
  {
    kind: "image_document_version",
    table: imageDocumentVersions,
    operations: CRUD_OPS,
    fixed: ["id", "image_document_id", "user_id"],
    shortText: ["id", "image_document_id", "user_id", "save_type", "created_at"]
  },
  {
    kind: "jsscript_version",
    table: jsScriptVersions,
    operations: CRUD_OPS,
    fixed: ["id", "js_script_id", "user_id"],
    shortText: ["id", "js_script_id", "user_id", "save_type", "created_at"]
  },
  {
    kind: "application_version",
    table: applicationVersions,
    operations: CRUD_OPS,
    fixed: ["id", "application_id", "user_id"],
    shortText: ["id", "application_id", "user_id", "created_at"]
  },
  {
    kind: "text_document_version",
    table: textDocumentVersions,
    operations: CRUD_OPS,
    fixed: ["id", "asset_id", "user_id"],
    shortText: ["id", "asset_id", "user_id", "save_type", "cause_id", "content_hash", "created_at"]
  },
  {
    kind: "project",
    table: projects,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "kind", "archived_at", "deleted_at", "thread_id", "workspace_id", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "asset",
    table: assets,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "parent_id", "content_type", "created_at", "updated_at"],
    liveRevisionColumn: "revision",
    children: [
      { table: "text_document_versions", column: "asset_id" },
      ...liveHistoryChildren("model3d"),
      ...liveHistoryChildren("text-document")
    ]
  },
  {
    kind: "memory",
    table: memories,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "thread_id", "kind", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "skill",
    table: skills,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "name", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "game",
    table: games,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: [
      "id",
      "user_id",
      "project_id",
      "workspace_id",
      "current_revision",
      "draft_updated_at",
      "draft_base_revision",
      "draft_version_id",
      "created_at",
      "updated_at"
    ],
    revision: "updated_at",
    liveRevisionColumn: "revision",
    children: liveHistoryChildren("game")
  },
  {
    kind: "thread",
    table: threads,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "workflow_id", "project_id", "kind", "created_at", "updated_at"],
    revision: "updated_at",
    children: [
      { table: "nodetool_messages", column: "thread_id" },
      { table: "nodetool_memories", column: "thread_id" }
    ]
  },
  {
    kind: "message",
    table: messages,
    operations: CRUD_OPS,
    fixed: ["id", "user_id", "thread_id"],
    shortText: ["id", "user_id", "thread_id", "role", "workflow_id", "created_at"]
  },
  {
    kind: "setting",
    table: appSettings,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "key", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "workspace",
    table: workspaces,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: ["id", "user_id", "project_id", "origin", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "document_ref",
    table: documentRefs,
    operations: CRUD_OPS,
    fixed: ["id"],
    shortText: ["id", "document_type", "document_id", "scope", "version_id", "file"]
  },
  {
    kind: "document_ref_set",
    table: documentRefSets,
    operations: CRUD_OPS,
    fixed: ["id"],
    shortText: ["id", "document_type", "document_id", "version_id", "content_hash", "written_at"]
  },
  {
    kind: "document_undo_entry",
    table: documentUndoEntries,
    operations: CRUD_OPS,
    fixed: ["id", "kind", "document_id", "user_id", "actor_user_id"],
    shortText: [
      "id",
      "kind",
      "document_id",
      "user_id",
      "actor_user_id",
      "state",
      "group_id",
      "mutation_id",
      "actor_instance",
      "payload_format",
      "created_at"
    ]
  },
  {
    kind: "document_revision_delta",
    table: documentRevisionDeltas,
    operations: ["get", "list", "put", "delete"],
    fixed: ["kind", "document_id", "user_id", "revision"],
    shortText: [
      "kind",
      "document_id",
      "user_id",
      "transition_type",
      "mutation_id",
      "actor_instance",
      "created_at"
    ]
  },
  {
    kind: "trigger_registration",
    table: triggerRegistrations,
    operations: CRUD_OPS,
    fixed: ["id", "user_id", "workflow_id", "node_id"],
    shortText: [
      "id",
      "user_id",
      "workflow_id",
      "node_id",
      "kind",
      "last_fired_at",
      "disabled_reason",
      "expires_at",
      "created_at",
      "updated_at"
    ],
    revision: "updated_at"
  },
  {
    kind: "trigger_input",
    table: triggerInputs,
    operations: CRUD_OPS,
    fixed: ["id", "input_id", "run_id", "node_id"],
    shortText: ["id", "input_id", "run_id", "node_id", "processed_at", "created_at", "updated_at"],
    revision: "updated_at"
  },
  {
    kind: "run_event",
    table: runEvents,
    operations: CRUD_OPS,
    fixed: ["id", "run_id"],
    shortText: ["id", "run_id", "event_type", "event_time", "node_id"]
  },
  {
    kind: "job",
    table: jobs,
    operations: CRUD_OPS,
    fixed: ["id", "user_id"],
    shortText: [
      "id",
      "user_id",
      "job_type",
      "workflow_id",
      "project_id",
      "status",
      "worker_id",
      "heartbeat_at",
      "started_at",
      "finished_at",
      "completed_at",
      "failed_at",
      "execution_strategy",
      "execution_id",
      "runner_instance",
      "created_at",
      "updated_at"
    ],
    revision: "updated_at"
  }
];

const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

/** True for a `jsonText` column of packages/models/src/schema/helpers.ts: TEXT that stores JSON.stringify of the value. */
function isJsonText(column) {
  if (column.columnType !== "SQLiteCustomColumn" || column.getSQLType() !== "text") return false;
  const sample = { a: [1, "b"], c: null };
  return column.mapToDriverValue(sample) === JSON.stringify(sample);
}

/** The ColumnType of row_generic.h for a Drizzle column. Throws for a column the daemon cannot serve. */
function typeOf(table, column) {
  switch (column.columnType) {
    case "SQLiteText":
      return "Text";
    case "SQLiteInteger":
      return "Integer";
    case "SQLiteReal":
      return "Real";
    case "SQLiteBoolean":
      return "Boolean";
    default:
      if (isJsonText(column)) return "JsonText";
      throw new Error(`${table}.${column.name}: the daemon has no type for ${column.columnType}`);
  }
}

/** The fallback text of row_generic.h for the Drizzle default of a column, or null when it has none. */
function fallbackOf(table, column, type) {
  if (!column.hasDefault) return null;
  const value = column.default;
  const where = `${table}.${column.name}`;
  if (type === "Text" && typeof value === "string") return value;
  if (type === "Integer" && Number.isSafeInteger(value)) return String(value);
  if (type === "Real" && typeof value === "number" && Number.isFinite(value)) return String(value);
  if (type === "Boolean" && typeof value === "boolean") return value ? "1" : "0";
  if (type === "JsonText" && value !== undefined) return JSON.stringify(value);
  if (typeof value === "object" && value !== null && "queryChunks" in value) return null;
  throw new Error(`${where}: the daemon cannot store the default ${JSON.stringify(value)} of a ${type} column`);
}

/** A C++ string literal of `text`. Bytes outside printable ASCII become octal escapes, which never run into the next character. */
function literal(text) {
  let out = '"';
  for (const byte of Buffer.from(text, "utf8")) {
    if (byte === 0x5c) out += "\\\\";
    else if (byte === 0x22) out += '\\"';
    else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
    else out += "\\" + byte.toString(8).padStart(3, "0");
  }
  return out + '"';
}

/** The C++ name of the column array of `kind`: generation_output gives kGenerationOutputColumns. */
function arrayName(kind) {
  return "k" + kind.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("") + "Columns";
}

/** The descriptor of one policy entry: its table name and its columns in schema order. Throws on a mismatch of the policy and the schema. */
export function describe(entry) {
  const config = getTableConfig(entry.table);
  const table = config.name;
  if (!IDENTIFIER.test(entry.kind) || !IDENTIFIER.test(table)) throw new Error(`${entry.kind}: the kind or the table ${table} is not a plain identifier`);
  const names = config.columns.map((column) => column.name);
  const unknown = [...entry.fixed, ...entry.shortText, ...(entry.link ? [entry.link.column] : [])].filter((name) => !names.includes(name));
  if (unknown.length > 0) throw new Error(`${table}: the policy names columns the schema does not have: ${unknown.join(", ")}`);
  if (entry.child && !names.includes("generation_id")) throw new Error(`${table}: a child kind needs generation_id`);
  if (!entry.child && !names.includes("user_id")) throw new Error(`${table}: a parent kind needs user_id`);
  const columns = config.columns.map((column) => {
    if (!IDENTIFIER.test(column.name)) throw new Error(`${table}.${column.name}: the column is not a plain identifier`);
    const type = typeOf(table, column);
    const shortText = entry.shortText.includes(column.name);
    if (shortText && type !== "Text") throw new Error(`${table}.${column.name}: a short text column must be text`);
    return {
      name: column.name,
      type,
      notNull: column.notNull,
      fallback: fallbackOf(table, column, type),
      fixed: entry.fixed.includes(column.name),
      shortText
    };
  });
  return { ...entry, tableName: table, columns };
}

function renderColumn(column) {
  const fields = [`.name = ${literal(column.name)}`];
  if (column.type !== "Text") fields.push(`.type = ColumnType::${column.type}`);
  if (column.notNull) fields.push(".notNull = true");
  if (column.fallback !== null) fields.push(`.fallback = ${literal(column.fallback)}`);
  if (column.fixed) fields.push(".fixed = true");
  if (column.shortText) fields.push(".shortText = true");
  return `    Column{${fields.join(", ")}},`;
}

/** The header text for the policy `entries`. Throws on a schema the daemon cannot serve. */
export function render(entries = POLICY) {
  if (entries.length === 0) throw new Error("the policy is empty");
  const kinds = entries.map((entry) => entry.kind);
  if (new Set(kinds).size !== kinds.length) throw new Error("the policy has a duplicate kind");
  const described = entries.map(describe);
  described.forEach((entry, index) => {
    if (entry.link && !kinds.slice(0, index).includes(entry.link.kind)) {
      throw new Error(`${entry.kind}: the link kind ${entry.link.kind} is not an earlier kind`);
    }
  });
  const lines = [
    "// Generated by scripts/generate-daemon-rows.mjs from the SQLite Drizzle",
    "// tables of packages/models/src/schema/. Do not edit.",
    "#pragma once",
    "",
    '#include "row_generic.h"',
    "",
    "#include <array>",
    "",
    "namespace nodetool::daemon::server::rowgeneric::generated {",
    ""
  ];
  for (const entry of described) {
    lines.push(`// ${entry.tableName}, in the column order of its Drizzle table.`);
    lines.push(`inline constexpr std::array ${arrayName(entry.kind)}{`);
    lines.push(...entry.columns.map(renderColumn));
    lines.push("};", "");
  }
  lines.push("// Every kind of rows.generic.v1.");
  lines.push("inline constexpr std::array kDescriptors{");
  for (const entry of described) {
    const link = entry.link ? `${literal(entry.link.column)}, ${literal(entry.link.kind)}` : "{}, {}";
    lines.push(`    Descriptor{${literal(entry.kind)}, ${literal(entry.tableName)}, ${arrayName(entry.kind)}, ${entry.child}, ${link}},`);
  }
  lines.push("};", "", "} // namespace nodetool::daemon::server::rowgeneric::generated", "");
  return lines.join("\n");
}

function isReservedTable(name) {
  const lower = String(name).toLowerCase();
  return RESERVED_TABLES.has(lower) || lower.startsWith("sqlite_");
}

/** Describes one runtime policy entry for descriptors.json. */
export function describeRuntime(entry) {
  const config = getTableConfig(entry.table);
  const table = config.name;
  if (!IDENTIFIER.test(entry.kind) || !IDENTIFIER.test(table)) {
    throw new Error(`${entry.kind}: the kind or the table ${table} is not a plain identifier`);
  }
  if (isReservedTable(table)) {
    throw new Error(`${entry.kind}: table ${table} is reserved and cannot be exposed`);
  }
  const ops = entry.operations ?? [];
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error(`${entry.kind}: operations must be a non-empty array`);
  }
  for (const op of ops) {
    if (!ALLOWED_OPERATIONS.has(op)) throw new Error(`${entry.kind}: unknown operation ${op}`);
  }
  const fixed = entry.fixed ?? [];
  const shortText = entry.shortText ?? [];
  const names = config.columns.map((column) => column.name);
  const referenced = [
    ...fixed,
    ...shortText,
    ...(entry.link ? [entry.link.column] : []),
    ...(entry.revision ? [entry.revision] : []),
    ...(entry.liveRevisionColumn ? [entry.liveRevisionColumn] : []),
    ...(entry.schemaVersion ? [entry.schemaVersion] : []),
    ...(entry.writer ? [entry.writer] : [])
  ];
  const unknown = referenced.filter((name) => !names.includes(name));
  if (unknown.length > 0) {
    throw new Error(`${table}: the policy names columns the schema does not have: ${unknown.join(", ")}`);
  }
  if (entry.versions) {
    if (isReservedTable(entry.versions.table)) {
      throw new Error(`${entry.kind}: versions table ${entry.versions.table} is reserved`);
    }
    for (const col of entry.versions.copyColumns) {
      if (!names.includes(col)) {
        throw new Error(`${table}: versions.copyColumns names unknown column ${col}`);
      }
    }
  }
  if (entry.children) {
    for (const child of entry.children) {
      if (isReservedTable(child.table)) {
        throw new Error(`${entry.kind}: child cascade table ${child.table} is reserved`);
      }
      const hasCol = child.filterColumn !== undefined;
      const hasVal = child.filterValue !== undefined;
      if (hasCol !== hasVal) {
        throw new Error(`${entry.kind}: child cascade on ${child.table} must specify both filterColumn and filterValue`);
      }
      if (hasCol && (!IDENTIFIER.test(child.filterColumn) || typeof child.filterValue !== "string" || child.filterValue.length === 0)) {
        throw new Error(`${entry.kind}: child cascade on ${child.table} has invalid filterColumn/filterValue`);
      }
    }
  }
  const columns = config.columns.map((column) => {
    if (!IDENTIFIER.test(column.name)) throw new Error(`${table}.${column.name}: the column is not a plain identifier`);
    const type = typeOf(table, column);
    const isShort = shortText.includes(column.name);
    if (isShort && type !== "Text") throw new Error(`${table}.${column.name}: a short text column must be text`);
    return {
      name: column.name,
      type,
      notNull: column.notNull,
      fallback: fallbackOf(table, column, type),
      fixed: fixed.includes(column.name),
      shortText: isShort
    };
  });
  const out = {
    kind: entry.kind,
    table,
    operations: [...new Set(ops)],
    legacyGeneric: Boolean(entry.legacyGeneric),
    child: Boolean(entry.child),
    link: entry.link ?? null,
    columns
  };
  if (entry.revision) out.revision = entry.revision;
  if (entry.liveRevisionColumn) out.liveRevisionColumn = entry.liveRevisionColumn;
  if (entry.schemaVersion) out.schemaVersion = entry.schemaVersion;
  if (entry.writer) out.writer = entry.writer;
  if (entry.versions) out.versions = entry.versions;
  if (entry.children && entry.children.length > 0) out.children = entry.children;
  return out;
}

/** The JSON text for native/daemon/server/descriptors.json. */
export function renderDescriptorsJson(entries = RUNTIME_POLICY, migrationList = migrations) {
  if (entries.length === 0) throw new Error("the runtime policy is empty");
  const kinds = entries.map((entry) => entry.kind);
  if (new Set(kinds).size !== kinds.length) throw new Error("the runtime policy has a duplicate kind");
  const versions = migrationList.map((m) => m.version);
  if (versions.length === 0) throw new Error("the migration list is empty");
  if (new Set(versions).size !== versions.length) throw new Error("the migration list has a duplicate version");
  const tables = entries.map(describeRuntime);
  tables.forEach((entry, index) => {
    if (entry.link && !kinds.slice(0, index).includes(entry.link.kind)) {
      throw new Error(`${entry.kind}: the link kind ${entry.link.kind} is not an earlier kind`);
    }
  });
  return JSON.stringify(
    {
      version: 1,
      migrations: versions,
      tables
    },
    null,
    2
  ) + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let headerText;
  let jsonText;
  try {
    headerText = render();
    jsonText = renderDescriptorsJson();
  } catch (error) {
    console.error(`generate-daemon-rows: ${error.message}`);
    process.exit(1);
  }
  if (process.argv.includes("--check")) {
    let currentHeader = "";
    let currentJson = "";
    try {
      currentHeader = readFileSync(TARGET, "utf8");
    } catch {
      // Missing header is drift.
    }
    try {
      currentJson = readFileSync(DESCRIPTORS_TARGET, "utf8");
    } catch {
      // Missing descriptors.json is drift.
    }
    let drift = false;
    if (currentHeader.replaceAll("\r\n", "\n") !== headerText) {
      console.error("native/daemon/server/row_descriptors.generated.h is out of date.");
      drift = true;
    }
    if (currentJson.replaceAll("\r\n", "\n") !== jsonText) {
      console.error("native/daemon/server/descriptors.json is out of date.");
      drift = true;
    }
    if (drift) {
      console.error("Run: node scripts/generate-daemon-rows.mjs");
      process.exit(1);
    }
    console.log(`row_descriptors.generated.h (${POLICY.length} kinds) and descriptors.json (${RUNTIME_POLICY.length} tables, ${migrations.length} migrations) are current.`);
  } else {
    writeFileSync(TARGET, headerText);
    writeFileSync(DESCRIPTORS_TARGET, jsonText);
    console.log(`wrote ${TARGET} (${POLICY.length} kinds) and ${DESCRIPTORS_TARGET} (${RUNTIME_POLICY.length} tables, ${migrations.length} migrations).`);
  }
}
