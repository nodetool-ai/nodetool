/**
 * Migration runner for the NodeTool database migration system.
 *
 * Port of Python's `nodetool.migrations.runner`.
 *
 * Handles migration discovery, execution, tracking, locking,
 * rollback, checksum validation, and baselining.
 * Works with both SQLite and PostgreSQL/Supabase backends.
 */

import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { MigrationDBAdapter } from "./db-adapter.js";
import {
  BaselineError,
  ChecksumError,
  LockError,
  MigrationError,
  RollbackError
} from "./exceptions.js";
import {
  APPLICATION_TABLES,
  DatabaseState,
  MIGRATION_LOCK_TABLE,
  MIGRATION_TRACKING_TABLE
} from "./state.js";
import {
  migrations as builtinMigrations,
  type MigrationDef
} from "./versions.js";

// ── Types ────────────────────────────────────────────────────────────

export interface Migration {
  version: string;
  name: string;
  checksum: string;
  up: (db: MigrationDBAdapter) => Promise<void>;
  down: (db: MigrationDBAdapter) => Promise<void>;
  createsTables: string[];
  modifiesTables: string[];
}

export interface AppliedMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt: string;
  executionTimeMs: number;
  baselined: boolean;
}

export interface MigrationStatus {
  state: string;
  currentVersion: string | null;
  applied: Array<{
    version: string;
    name: string;
    appliedAt: string;
    executionTimeMs: number;
    baselined: boolean;
  }>;
  pending: Array<{
    version: string;
    name: string;
  }>;
}

export interface MigrationRunnerOptions {
  /**
   * Optional owner namespace prefix stamped into `_nodetool_migration_lock.locked_by`
   * (for example `"migrate-lock"` for processes holding `<dbDir>/migrate.lock`).
   */
  lockOwnerPrefix?: string;
  /** Maximum milliseconds to wait for `_nodetool_migration_lock` (default: 30000). */
  lockTimeoutMs?: number;
}

// ── Helpers ──────────────────────────────────────────────────────────

const checksumCache = new WeakMap<
  MigrationDef,
  { content: string; digest: string }
>();

function serializeMigrationDef(def: MigrationDef): string {
  return [
    def.version,
    def.name,
    def.up.toString(),
    def.down.toString(),
    JSON.stringify(def.createsTables),
    JSON.stringify(def.modifiesTables)
  ].join("\n");
}

function computeChecksum(def: MigrationDef): string {
  const content = serializeMigrationDef(def);
  const cached = checksumCache.get(def);
  if (cached !== undefined && cached.content === content) {
    return cached.digest;
  }
  const digest = createHash("sha256").update(content).digest("hex");
  checksumCache.set(def, { content, digest });
  return digest;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── MigrationRunner ──────────────────────────────────────────────────

export class MigrationRunner {
  private adapter: MigrationDBAdapter;
  private migrationsCache: Migration[] | null = null;
  private customMigrations: MigrationDef[] | null;
  private lockOwnerPrefix: string | null;
  private lockTimeoutMs: number;

  constructor(
    adapter: MigrationDBAdapter,
    customMigrations?: MigrationDef[],
    options?: MigrationRunnerOptions
  ) {
    this.adapter = adapter;
    this.customMigrations = customMigrations ?? null;
    this.lockOwnerPrefix = options?.lockOwnerPrefix ?? null;
    this.lockTimeoutMs = options?.lockTimeoutMs ?? 30000;
  }

  private async runInTransaction<T>(fn: () => Promise<T>): Promise<T> {
    await this.adapter.beginTransaction?.();
    try {
      const result = await fn();
      await this.adapter.commit();
      return result;
    } catch (err) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original failure.
      }
      throw err;
    }
  }

  // ── Migration tracking table management ────────────────────────────

  private async createTrackingTables(): Promise<void> {
    const isPostgres = this.adapter.dbType === "postgres";

    await this.adapter.beginTransaction?.();
    try {
      await this.adapter.execute(`
        CREATE TABLE IF NOT EXISTS ${MIGRATION_TRACKING_TABLE} (
          version TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          checksum TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          execution_time_ms INTEGER NOT NULL,
          baselined INTEGER DEFAULT 0
        )
      `);

      if (isPostgres) {
        await this.adapter.execute(`
          CREATE TABLE IF NOT EXISTS ${MIGRATION_LOCK_TABLE} (
            id INTEGER PRIMARY KEY,
            locked_at TEXT,
            locked_by TEXT,
            CONSTRAINT single_row CHECK (id = 1)
          )
        `);
        await this.adapter.execute(`
          INSERT INTO ${MIGRATION_LOCK_TABLE} (id, locked_at, locked_by)
          VALUES (1, NULL, NULL)
          ON CONFLICT (id) DO NOTHING
        `);
      } else {
        await this.adapter.execute(`
          CREATE TABLE IF NOT EXISTS ${MIGRATION_LOCK_TABLE} (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            locked_at TEXT,
            locked_by TEXT
          )
        `);
        await this.adapter.execute(`
          INSERT OR IGNORE INTO ${MIGRATION_LOCK_TABLE} (id, locked_at, locked_by)
          VALUES (1, NULL, NULL)
        `);
      }

      await this.adapter.commit();
    } catch (err) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original failure.
      }
      throw err;
    }
  }

  private async getAppliedMigrations(
    assumeTrackingTableExists = false
  ): Promise<Map<string, AppliedMigration>> {
    if (
      !assumeTrackingTableExists &&
      !(await this.adapter.tableExists(MIGRATION_TRACKING_TABLE))
    ) {
      return new Map();
    }

    const rows = await this.adapter.fetchall(`
      SELECT version, name, checksum, applied_at, execution_time_ms, baselined
      FROM ${MIGRATION_TRACKING_TABLE}
      ORDER BY version
    `);

    const applied = new Map<string, AppliedMigration>();
    for (const row of rows) {
      applied.set(row.version, {
        version: row.version,
        name: row.name,
        checksum: row.checksum,
        appliedAt: row.applied_at,
        executionTimeMs: row.execution_time_ms,
        baselined: Boolean(row.baselined)
      });
    }
    return applied;
  }

  private async readFastPathSnapshot(): Promise<{
    lockFree: boolean;
    applied: Map<string, AppliedMigration>;
  } | null> {
    const read = async (): Promise<{
      lockFree: boolean;
      applied: Map<string, AppliedMigration>;
    } | null> => {
      if (!(await this.adapter.tableExists(MIGRATION_TRACKING_TABLE))) {
        return null;
      }
      if (!(await this.adapter.tableExists(MIGRATION_LOCK_TABLE))) {
        return null;
      }
      const rows = await this.adapter.fetchall(`
        SELECT
          0 AS row_kind,
          version,
          name,
          checksum,
          applied_at,
          execution_time_ms,
          baselined,
          CAST(NULL AS TEXT) AS locked_at
        FROM ${MIGRATION_TRACKING_TABLE}
        UNION ALL
        SELECT
          1 AS row_kind,
          '' AS version,
          '' AS name,
          '' AS checksum,
          '' AS applied_at,
          0 AS execution_time_ms,
          0 AS baselined,
          locked_at
        FROM ${MIGRATION_LOCK_TABLE}
        WHERE id = 1
      `);
      let lockRowFound = false;
      let lockFree = false;
      const applied = new Map<string, AppliedMigration>();
      for (const row of rows) {
        if (Number(row.row_kind) === 1) {
          lockRowFound = true;
          lockFree = row.locked_at == null;
        } else {
          applied.set(row.version, {
            version: row.version,
            name: row.name,
            checksum: row.checksum,
            appliedAt: row.applied_at,
            executionTimeMs: Number(row.execution_time_ms),
            baselined: Boolean(row.baselined)
          });
        }
      }
      return { lockFree: lockRowFound && lockFree, applied };
    };

    if (this.adapter.withReadSnapshot) {
      return this.adapter.withReadSnapshot(read);
    }
    return read();
  }

  private async insertMigrationRecord(
    migration: Migration,
    executionTimeMs: number,
    baselined = false
  ): Promise<void> {
    await this.adapter.execute(
      `INSERT INTO ${MIGRATION_TRACKING_TABLE}
       (version, name, checksum, applied_at, execution_time_ms, baselined)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        migration.version,
        migration.name,
        migration.checksum,
        new Date().toISOString(),
        executionTimeMs,
        baselined ? 1 : 0
      ]
    );
  }

  private async recordMigration(
    migration: Migration,
    executionTimeMs: number,
    baselined = false
  ): Promise<void> {
    await this.adapter.beginTransaction?.();
    try {
      await this.insertMigrationRecord(migration, executionTimeMs, baselined);
      await this.adapter.commit();
    } catch (err) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original failure.
      }
      throw err;
    }
  }

  private async removeMigrationRecord(version: string): Promise<void> {
    await this.adapter.beginTransaction?.();
    try {
      await this.adapter.execute(
        `DELETE FROM ${MIGRATION_TRACKING_TABLE} WHERE version = ?`,
        [version]
      );
      await this.adapter.commit();
    } catch (err) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original failure.
      }
      throw err;
    }
  }

  // ── Locking mechanism ──────────────────────────────────────────────

  private async acquireLock(timeout = this.lockTimeoutMs): Promise<string> {
    const baseId = `${hostname()}:${randomUUID().slice(0, 8)}`;
    const lockId = this.lockOwnerPrefix
      ? `${this.lockOwnerPrefix}:${baseId}`
      : baseId;
    const start = Date.now();
    let attempts = 0;

    while (attempts === 0 || Date.now() - start < timeout) {
      attempts += 1;

      const acquired = await this.runInTransaction(async () => {
        await this.adapter.execute(
          `UPDATE ${MIGRATION_LOCK_TABLE}
           SET locked_at = ?, locked_by = ?
           WHERE id = 1 AND locked_at IS NULL`,
          [new Date().toISOString(), lockId]
        );
        return this.adapter.getRowcount() > 0;
      });
      if (acquired) {
        return lockId;
      }

      // Check for stale lock (older than 5 minutes) inside one balanced frame.
      const tookStale = await this.runInTransaction(async () => {
        const row = await this.adapter.fetchone(
          `SELECT locked_at, locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
        );
        if (!row?.locked_at) {
          return false;
        }
        const lockedAt = new Date(row.locked_at).getTime();
        if (!Number.isFinite(lockedAt) || Date.now() - lockedAt <= 300_000) {
          return false;
        }
        if (row.locked_by != null) {
          await this.adapter.execute(
            `UPDATE ${MIGRATION_LOCK_TABLE}
             SET locked_at = ?, locked_by = ?
             WHERE id = 1 AND locked_at = ? AND locked_by = ?`,
            [new Date().toISOString(), lockId, row.locked_at, row.locked_by]
          );
        } else {
          await this.adapter.execute(
            `UPDATE ${MIGRATION_LOCK_TABLE}
             SET locked_at = ?, locked_by = ?
             WHERE id = 1 AND locked_at = ? AND locked_by IS NULL`,
            [new Date().toISOString(), lockId, row.locked_at]
          );
        }
        return this.adapter.getRowcount() > 0;
      });
      if (tookStale) {
        return lockId;
      }

      const remaining = timeout - (Date.now() - start);
      if (remaining <= 0) {
        break;
      }
      await sleep(Math.min(500, Math.max(10, remaining)));
    }

    throw new LockError(
      `Could not acquire migration lock within ${timeout}ms. Another migration may be in progress.`
    );
  }

  private async releaseLock(lockId: string): Promise<void> {
    const sql = `UPDATE ${MIGRATION_LOCK_TABLE}
       SET locked_at = NULL, locked_by = NULL
       WHERE id = 1 AND locked_by = ?`;
    if (this.adapter.executeCleanup) {
      await this.adapter.executeCleanup(sql, [lockId]);
      return;
    }
    await this.runInTransaction(async () => {
      await this.adapter.execute(sql, [lockId]);
    });
  }

  // ── Migration discovery ────────────────────────────────────────────

  discoverMigrations(): Migration[] {
    if (this.migrationsCache !== null) {
      return this.migrationsCache;
    }

    const defs = this.customMigrations ?? builtinMigrations;
    const result: Migration[] = defs.map((def) => ({
      version: def.version,
      name: def.name,
      get checksum(): string {
        return computeChecksum(def);
      },
      up: def.up,
      down: def.down,
      createsTables: def.createsTables,
      modifiesTables: def.modifiesTables
    }));

    result.sort((a, b) => a.version.localeCompare(b.version));
    this.migrationsCache = result;
    return result;
  }

  // ── Checksum validation ────────────────────────────────────────────

  private assertChecksumsValid(
    applied: Map<string, AppliedMigration>,
    allMigrations: readonly Migration[]
  ): void {
    const migrationsMap = new Map(allMigrations.map((m) => [m.version, m]));
    for (const [version, appliedMigration] of applied) {
      const migration = migrationsMap.get(version);
      if (migration && migration.checksum !== appliedMigration.checksum) {
        throw new ChecksumError(
          `Migration ${version} checksum mismatch: recorded ${appliedMigration.checksum}, current ${migration.checksum}`,
          version,
          appliedMigration.checksum,
          migration.checksum
        );
      }
    }
  }

  async validateChecksums(): Promise<string[]> {
    const applied = await this.getAppliedMigrations();
    const migrationsMap = new Map(
      this.discoverMigrations().map((m) => [m.version, m])
    );
    const mismatches: string[] = [];

    for (const [version, appliedMigration] of applied) {
      const migration = migrationsMap.get(version);
      if (migration && migration.checksum !== appliedMigration.checksum) {
        mismatches.push(version);
      }
    }

    return mismatches;
  }

  // ── Database state detection ───────────────────────────────────────

  private async detectDatabaseState(): Promise<DatabaseState> {
    if (await this.adapter.tableExists(MIGRATION_TRACKING_TABLE)) {
      return DatabaseState.MIGRATION_TRACKED;
    }

    for (const tableName of APPLICATION_TABLES) {
      if (await this.adapter.tableExists(tableName)) {
        return DatabaseState.LEGACY_DATABASE;
      }
    }

    return DatabaseState.FRESH_INSTALL;
  }

  private hasBaselinedAlterMigrations(
    applied: Map<string, AppliedMigration>,
    allMigrations: readonly Migration[]
  ): boolean {
    let migrationsMap: Map<string, Migration> | null = null;
    for (const [version, appliedMigration] of applied) {
      if (!appliedMigration.baselined) continue;
      if (migrationsMap === null) {
        migrationsMap = new Map(allMigrations.map((m) => [m.version, m]));
      }
      const migration = migrationsMap.get(version);
      if (migration && migration.modifiesTables.length > 0) {
        return true;
      }
    }
    return false;
  }

  // ── Migration execution ────────────────────────────────────────────

  async migrate(opts?: {
    target?: string;
    dryRun?: boolean;
    validateChecksums?: boolean;
  }): Promise<string[]> {
    const {
      target,
      dryRun = false,
      validateChecksums: doValidate = false
    } = opts ?? {};

    const allMigrations = this.discoverMigrations();

    // Read-only fast path: inspect tracking and lock-row state inside one
    // consistent read snapshot (single UNION ALL query inside BEGIN DEFERRED on
    // SQLite) so concurrent commits cannot be mixed across separate reads.
    if (!dryRun) {
      const snapshot = await this.readFastPathSnapshot();
      if (snapshot !== null && snapshot.lockFree) {
        let pending = allMigrations.filter(
          (m) => !snapshot.applied.has(m.version)
        );
        if (target) {
          pending = pending.filter((m) => m.version <= target);
        }
        if (
          pending.length === 0 &&
          !this.hasBaselinedAlterMigrations(snapshot.applied, allMigrations)
        ) {
          if (doValidate) {
            this.assertChecksumsValid(snapshot.applied, allMigrations);
          }
          return [];
        }
      }
    }

    const dbState = await this.detectDatabaseState();

    if (dbState !== DatabaseState.MIGRATION_TRACKED) {
      if (!dryRun) {
        await this.createTrackingTables();
      }
    }

    let lockId: string | null = null;
    if (!dryRun) {
      lockId = await this.acquireLock();
    }

    const appliedVersions: string[] = [];
    let hasPrimaryError = false;
    let releaseError: unknown;
    let hasReleaseError = false;
    try {
      if (dbState === DatabaseState.LEGACY_DATABASE && !dryRun) {
        await this.baselineMigrations();
      }

      const applied = await this.getAppliedMigrations(
        !dryRun || dbState === DatabaseState.MIGRATION_TRACKED
      );

      if (!dryRun && doValidate) {
        this.assertChecksumsValid(applied, allMigrations);
      }

      if (!dryRun && this.hasBaselinedAlterMigrations(applied, allMigrations)) {
        await this.repairBaselinedAlterMigrations(applied, allMigrations);
      }

      let pending = allMigrations.filter((m) => !applied.has(m.version));

      if (target) {
        pending = pending.filter((m) => m.version <= target);
      }

      for (const migration of pending) {
        if (dryRun) {
          appliedVersions.push(migration.version);
        } else {
          await this.applyMigration(migration);
          appliedVersions.push(migration.version);
        }
      }
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      if (lockId !== null) {
        try {
          await this.releaseLock(lockId);
        } catch (releaseErr) {
          if (!hasPrimaryError) {
            releaseError = releaseErr;
            hasReleaseError = true;
          }
        }
      }
    }

    if (hasReleaseError) {
      throw releaseError;
    }
    return appliedVersions;
  }

  private async applyMigration(migration: Migration): Promise<void> {
    const startTime = Date.now();

    await this.adapter.beginTransaction?.();
    try {
      await migration.up(this.adapter);
      const executionTimeMs = Date.now() - startTime;
      await this.insertMigrationRecord(migration, executionTimeMs, false);
      await this.adapter.commit();
    } catch (e) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original migration failure.
      }
      throw new MigrationError(
        `Migration ${migration.version} failed: ${e}`,
        migration.version
      );
    }
  }

  // ── Repair incorrectly baselined migrations ────────────────────────

  private async repairBaselinedAlterMigrations(
    applied: Map<string, AppliedMigration>,
    allMigrations: readonly Migration[]
  ): Promise<void> {
    const migrationsMap = new Map(allMigrations.map((m) => [m.version, m]));

    for (const [version, appliedMigration] of applied) {
      if (!appliedMigration.baselined) continue;

      const migration = migrationsMap.get(version);
      if (!migration) continue;
      if (migration.modifiesTables.length === 0) continue;

      await this.adapter.beginTransaction?.();
      try {
        await migration.up(this.adapter);

        await this.adapter.execute(
          `UPDATE ${MIGRATION_TRACKING_TABLE}
           SET baselined = 0, applied_at = ?
           WHERE version = ?`,
          [new Date().toISOString(), migration.version]
        );
        await this.adapter.commit();
      } catch (e) {
        try {
          await this.adapter.rollback();
        } catch {
          // Preserve the original repair failure.
        }
        throw new MigrationError(
          `Failed to repair baselined migration ${migration.version}: ${e}`,
          migration.version
        );
      }
    }
  }

  // ── Baselining ─────────────────────────────────────────────────────

  private async baselineMigrations(): Promise<void> {
    const allMigrations = this.discoverMigrations();

    for (const migration of allMigrations) {
      let shouldBaseline = false;

      if (migration.createsTables.length > 0) {
        let allExist = true;
        for (const table of migration.createsTables) {
          if (!(await this.adapter.tableExists(table))) {
            allExist = false;
            break;
          }
        }
        shouldBaseline = allExist;
      }

      if (shouldBaseline) {
        await this.recordMigration(migration, 0, true);
      } else {
        await this.applyMigration(migration);
      }
    }
  }

  async baseline(force = false): Promise<number> {
    const hasTracking = await this.adapter.tableExists(
      MIGRATION_TRACKING_TABLE
    );

    if (hasTracking && !force) {
      throw new BaselineError(
        "Migration tracking already exists. Use force to re-baseline."
      );
    }

    if (!hasTracking) {
      await this.createTrackingTables();
    }

    const lockId = await this.acquireLock();
    let hasPrimaryError = false;
    let releaseError: unknown;
    let hasReleaseError = false;
    let baselined = 0;

    try {
      if (force && hasTracking) {
        await this.runInTransaction(async () => {
          await this.adapter.execute(`DELETE FROM ${MIGRATION_TRACKING_TABLE}`);
        });
      }

      const allMigrations = this.discoverMigrations();

      for (const migration of allMigrations) {
        let shouldBaseline = false;

        if (migration.createsTables.length > 0) {
          let allExist = true;
          for (const table of migration.createsTables) {
            if (!(await this.adapter.tableExists(table))) {
              allExist = false;
              break;
            }
          }
          shouldBaseline = allExist;
        }

        if (shouldBaseline) {
          await this.recordMigration(migration, 0, true);
          baselined++;
        } else {
          await this.applyMigration(migration);
        }
      }
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      try {
        await this.releaseLock(lockId);
      } catch (releaseErr) {
        if (!hasPrimaryError) {
          releaseError = releaseErr;
          hasReleaseError = true;
        }
      }
    }

    if (hasReleaseError) {
      throw releaseError;
    }
    return baselined;
  }

  // ── Rollback ───────────────────────────────────────────────────────

  async rollback(steps = 1): Promise<string[]> {
    const lockId = await this.acquireLock();
    let hasPrimaryError = false;
    let releaseError: unknown;
    let hasReleaseError = false;
    const rolledBack: string[] = [];

    try {
      const applied = await this.getAppliedMigrations();
      const migrationsMap = new Map(
        this.discoverMigrations().map((m) => [m.version, m])
      );

      const versionsToRollback = [...applied.keys()]
        .sort()
        .reverse()
        .slice(0, steps);

      for (const version of versionsToRollback) {
        const appliedMigration = applied.get(version)!;

        if (appliedMigration.baselined) {
          await this.removeMigrationRecord(version);
          rolledBack.push(version);
          continue;
        }

        const migration = migrationsMap.get(version);
        if (!migration) {
          throw new RollbackError(
            `Migration ${version} not found in migrations. Cannot rollback.`,
            version
          );
        }

        await this.rollbackMigration(migration);
        rolledBack.push(version);
      }
    } catch (err) {
      hasPrimaryError = true;
      throw err;
    } finally {
      try {
        await this.releaseLock(lockId);
      } catch (releaseErr) {
        if (!hasPrimaryError) {
          releaseError = releaseErr;
          hasReleaseError = true;
        }
      }
    }

    if (hasReleaseError) {
      throw releaseError;
    }
    return rolledBack;
  }

  private async rollbackMigration(migration: Migration): Promise<void> {
    await this.adapter.beginTransaction?.();
    try {
      await migration.down(this.adapter);
      await this.adapter.execute(
        `DELETE FROM ${MIGRATION_TRACKING_TABLE} WHERE version = ?`,
        [migration.version]
      );
      await this.adapter.commit();
    } catch (e) {
      try {
        await this.adapter.rollback();
      } catch {
        // Preserve the original rollback failure.
      }
      throw new RollbackError(
        `Rollback of migration ${migration.version} failed: ${e}`,
        migration.version
      );
    }
  }

  // ── Status and info ────────────────────────────────────────────────

  async status(): Promise<MigrationStatus> {
    const dbState = await this.detectDatabaseState();

    if (dbState === DatabaseState.FRESH_INSTALL) {
      return {
        state: dbState,
        currentVersion: null,
        applied: [],
        pending: this.discoverMigrations().map((m) => ({
          version: m.version,
          name: m.name
        }))
      };
    }

    const applied = await this.getAppliedMigrations();
    const allMigrations = this.discoverMigrations();
    const pending = allMigrations.filter((m) => !applied.has(m.version));

    const versions = [...applied.keys()];
    const currentVersion = versions.length > 0 ? versions.sort().pop()! : null;

    return {
      state: dbState,
      currentVersion,
      applied: [...applied.values()].map((m) => ({
        version: m.version,
        name: m.name,
        appliedAt: m.appliedAt,
        executionTimeMs: m.executionTimeMs,
        baselined: m.baselined
      })),
      pending: pending.map((m) => ({
        version: m.version,
        name: m.name
      }))
    };
  }

  async getCurrentVersion(): Promise<string | null> {
    const applied = await this.getAppliedMigrations();
    if (applied.size === 0) return null;
    return [...applied.keys()].sort().pop()!;
  }
}
