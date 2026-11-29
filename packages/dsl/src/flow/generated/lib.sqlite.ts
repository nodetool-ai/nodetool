// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";

// Get Database Path — lib.sqlite.GetDatabasePath
export type GetDatabasePathInputs = {
  /** Name of the SQLite database file */
  database_name?: string;
};

export interface GetDatabasePathOutputs {
  output: string;
}

/**
 * Get the full path to a SQLite database file.
 * sqlite, database, path, location
 *
 * Use cases:
 * - Reference database location
 * - Verify database exists
 * - Pass path to external tools
 */
export function getDatabasePath(inputs: GetDatabasePathInputs): Promise<GetDatabasePathOutputs> {
  return callNode<GetDatabasePathOutputs>("lib.sqlite.GetDatabasePath", inputs);
}
