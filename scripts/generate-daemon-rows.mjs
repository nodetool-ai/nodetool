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
import { generationAttachments, generationAttempts, generationOutputs, predictions } from "@nodetool-ai/models";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TARGET = resolve(root, "native/daemon/server/row_descriptors.generated.h");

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
  if (type === "Boolean" && typeof value === "boolean") return value ? "1" : "0";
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

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let text;
  try {
    text = render();
  } catch (error) {
    console.error(`generate-daemon-rows: ${error.message}`);
    process.exit(1);
  }
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(TARGET, "utf8");
    } catch {
      // A missing header is drift.
    }
    if (current.replaceAll("\r\n", "\n") !== text) {
      console.error("native/daemon/server/row_descriptors.generated.h is out of date.");
      console.error("Run: node scripts/generate-daemon-rows.mjs");
      process.exit(1);
    }
    console.log(`row_descriptors.generated.h is current (${POLICY.length} kinds).`);
  } else {
    writeFileSync(TARGET, text);
    console.log(`wrote ${TARGET} (${POLICY.length} kinds).`);
  }
}
