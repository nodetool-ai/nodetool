/**
 * Pieces shared by the version-history tools of workflows, JS scripts,
 * sketches and timelines: the `list_*_versions` schema properties, the limit
 * clamp, the version-number check and the snapshot-document parse.
 */

import { isString } from "../utils/type-guards.js";
import type { ToolError } from "./tool-error.js";

const DEFAULT_VERSION_LIMIT = 20;
const MAX_VERSION_LIMIT = 100;

export const SAVE_TYPE_PROPERTY = {
  type: "string" as const,
  enum: ["manual", "autosave", "restore"],
  description:
    "Only versions of this kind: 'manual' (a save someone asked for), " +
    "'autosave' (taken on a document write), 'restore' (the pre-restore " +
    "snapshot). Omit for all of them."
};

export const VERSION_LIMIT_PROPERTY = {
  type: "number" as const,
  description: `Max versions to return (default ${DEFAULT_VERSION_LIMIT}, max ${MAX_VERSION_LIMIT}).`
};

/** The `limit` argument of a `list_*_versions` call, clamped to 1..MAX. */
export function versionLimit(value: unknown): number {
  return Math.max(
    1,
    Math.min(Number(value) || DEFAULT_VERSION_LIMIT, MAX_VERSION_LIMIT)
  );
}

/** A positive integer version, or an error naming the tool that lists them. */
export function versionNumber(
  value: unknown,
  listTool: string
): number | ToolError {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    return {
      error: `version must be a positive integer (use ${listTool} to see the available ones).`
    };
  }
  return n;
}

/**
 * A snapshot's document is JSON text on SQLite and an object on Postgres, so
 * parse only when it is a string. A row that is neither is corrupt, and saying
 * so beats handing back a string the caller will treat as a document.
 */
export function parseVersionDocument(raw: unknown): unknown {
  if (!isString(raw)) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { error: "The stored version document is not valid JSON." };
  }
}
