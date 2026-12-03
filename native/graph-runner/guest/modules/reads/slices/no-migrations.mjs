// The migrations of @nodetool-ai/models, which the read guest never runs:
// initReadOnlyDb applies no baseline and no migration.
const refuse = () => {
  throw new Error("the reads module runs no migrations");
};
export class MigrationRunner {
  constructor() { refuse(); }
}
export class SQLiteMigrationAdapter {
  constructor() { refuse(); }
}
export const POST_BASELINE_TABLE_DDL = [];
export const SQLITE_BASELINE_VERSION = "";
export const TABLE_COLUMNS = {};
export const applySqliteBaseline = refuse;
export const getCreateSchemaSql = refuse;
