/**
 * Shared CodeAct constants used by both step and chat executors without
 * importing the full step executor or sandbox runtime.
 */

export const DEFAULT_CODEACT_ACTION_TIMEOUT_MS = 600_000;

/**
 * Tools documented in full in the prompt regardless of toolbelt size.
 * Everything else is deferred and discovered through `nodetool.searchTools()`.
 */
export const CODEACT_RESIDENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  // Search family — every discovery entry point stays top level.
  "web_search",
  "image_search",
  "run_search",
  "search",
  "asset_search",
  "grep",
  "glob",
  // Workspace media editing and the one host media binary.
  "media_edit",
  "yt_dlp",
  // Workspace files — the core set stays top level in full.
  "read_file",
  "write_file",
  "edit_file",
  // Shared agent memory.
  "list_shared",
  "read_shared",
  "share_result"
]);

/**
 * Toolbelts at or below this size skip progressive deferral.
 */
export const CODEACT_DEFER_THRESHOLD = 16;
