// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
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
export declare function getDatabasePath(inputs: GetDatabasePathInputs, options?: NodeOptions): NodeWithOutputs<GetDatabasePathOutputs, "output">;
