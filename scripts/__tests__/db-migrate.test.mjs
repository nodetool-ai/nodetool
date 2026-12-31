import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_MIGRATE_PATH = path.resolve(__dirname, "..", "db-migrate.mjs");

describe("db-migrate.mjs", () => {
  it("disables checksum validation for bundled startup migrations", () => {
    const source = fs.readFileSync(DB_MIGRATE_PATH, "utf8");
    expect(source).toContain("runner.migrate({ validateChecksums: false })");
    expect(source).not.toContain("validateChecksums: true");
  });
});
