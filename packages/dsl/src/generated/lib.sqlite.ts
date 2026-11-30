// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// Get Database Path — lib.sqlite.GetDatabasePath
export type GetDatabasePathInputs = {
  /** Name of the SQLite database file */
  database_name?: Connectable<string>;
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
export function getDatabasePath(inputs: GetDatabasePathInputs, options?: NodeOptions): NodeWithOutputs<GetDatabasePathOutputs, "output"> {
  return createNode("lib.sqlite.GetDatabasePath", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"str"}, defaultOutput: "output" });
}
