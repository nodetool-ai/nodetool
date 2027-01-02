import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  DAEMON_SECRETS_CAPABILITY,
  DAEMON_SQL_CAPABILITY,
  DAEMON_TRIGGERS_CAPABILITY,
  evaluateBackendSelection,
  evaluateDaemonTriggerOwnership,
  extractServerMultiTenantFlags,
  hasDaemonCapability,
  isPostgresConnectionUrl,
  LOCAL_DAEMON_OWNER_ID,
  selectLocalDbBackend,
  selectLocalSecretStoreBackend,
  selectServerDatabaseBackend,
  shouldUseDaemonForLocalDb,
  shouldUseDaemonForLocalSecrets,
  type ServerDatabaseBackendInput
} from "../src/backend-selection.js";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(TESTS_DIR, "..");

function makeServerInput(
  overrides: Partial<ServerDatabaseBackendInput> = {}
): ServerDatabaseBackendInput {
  return {
    postgresDatabaseUrl: null,
    sqliteTransient: false,
    supabaseMode: false,
    oidcMode: false,
    enforceAuth: false,
    apiUserIds: [],
    daemonEnv: undefined,
    hasDaemonBinary: false,
    ...overrides
  };
}

describe("@nodetool-ai/native-services/backend-selection", () => {
  it("keeps src/backend-selection.ts and compiled dist/backend-selection.js strictly browser-safe", () => {
    const srcText = readFileSync(join(PKG_ROOT, "src/backend-selection.ts"), "utf8");
    expect(srcText).not.toMatch(/["']node:/);
    expect(srcText).not.toMatch(/\bprocess\./);

    const distPath = join(PKG_ROOT, "dist/backend-selection.js");
    expect(existsSync(distPath), `Expected compiled ${distPath} to exist`).toBe(true);
    const distText = readFileSync(distPath, "utf8");
    expect(distText).not.toMatch(/["']node:/);
    expect(distText).not.toMatch(/\brequire\s*\(/);
    expect(distText).not.toMatch(/\bprocess\./);
  });

  it("matches websocket selectServerDatabaseBackend precedence across postgres, transient, multi-tenant, and daemon env", () => {
    expect(LOCAL_DAEMON_OWNER_ID).toBe("1");
    expect(isPostgresConnectionUrl("postgres://localhost/nodetool")).toBe(true);
    expect(isPostgresConnectionUrl("  POSTGRESQL://localhost/nodetool  ")).toBe(true);
    expect(isPostgresConnectionUrl("sqlite:///tmp/a.db")).toBe(false);
    expect(isPostgresConnectionUrl("")).toBe(false);
    expect(isPostgresConnectionUrl(undefined)).toBe(false);

    // 1. Postgres wins over everything
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          postgresDatabaseUrl: "postgres://localhost/nodetool",
          sqliteTransient: true,
          supabaseMode: true,
          oidcMode: true,
          enforceAuth: true,
          apiUserIds: ["alice"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "postgres", reason: "postgres_configured" });

    // Empty / whitespace postgres URL falls through
    expect(
      selectServerDatabaseBackend(
        makeServerInput({ postgresDatabaseUrl: "  \t ", hasDaemonBinary: true })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    // 2. Transient SQLite beats multi-tenant and daemon env
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          sqliteTransient: true,
          supabaseMode: true,
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "transient_sqlite" });

    // 3. Multi-tenant precedence ladder: supabase > oidc > enforceAuth > apiUserIds
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          supabaseMode: true,
          oidcMode: true,
          enforceAuth: true,
          apiUserIds: ["alice"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_supabase" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          oidcMode: true,
          enforceAuth: true,
          apiUserIds: ["alice"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_oidc" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          enforceAuth: true,
          apiUserIds: ["alice"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_auth_enforced" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          apiUserIds: ["1", "alice"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_api_users" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          apiUserIds: ["", "1", "1"],
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    // 4. NODETOOL_DAEMON=0/1 and non-canonical values
    expect(
      selectServerDatabaseBackend(makeServerInput({ daemonEnv: "0", hasDaemonBinary: true }))
    ).toEqual({ backend: "sqlite", reason: "daemon_disabled_by_env" });
    expect(
      selectServerDatabaseBackend(makeServerInput({ daemonEnv: "1", hasDaemonBinary: false }))
    ).toEqual({ backend: "daemon", reason: "daemon_enabled_by_env" });
    expect(
      selectServerDatabaseBackend(makeServerInput({ daemonEnv: "false", hasDaemonBinary: true }))
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });
    expect(
      selectServerDatabaseBackend(makeServerInput({ daemonEnv: "true", hasDaemonBinary: false }))
    ).toEqual({ backend: "sqlite", reason: "daemon_binary_unavailable" });
  });

  it("extracts server multi-tenant flags from environment variables", () => {
    expect(extractServerMultiTenantFlags({})).toEqual({
      supabaseMode: false,
      oidcMode: false,
      enforceAuth: false
    });
    expect(
      extractServerMultiTenantFlags({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_KEY: "k" })
    ).toEqual({
      supabaseMode: true,
      oidcMode: false,
      enforceAuth: true
    });
    expect(
      extractServerMultiTenantFlags({ OIDC_ISSUER: "https://idp.example", OIDC_CLIENT_ID: "cid" })
    ).toEqual({
      supabaseMode: false,
      oidcMode: true,
      enforceAuth: true
    });
    // Partial config does not enable auth modes
    expect(extractServerMultiTenantFlags({ SUPABASE_URL: "https://x.supabase.co" })).toEqual({
      supabaseMode: false,
      oidcMode: false,
      enforceAuth: false
    });
  });

  it("matches cli-local selectLocalDbBackend with lazy daemon binary probing", () => {
    const probe = vi.fn(() => true);

    expect(
      selectLocalDbBackend({ sqliteTransient: true, daemonEnv: "1", hasDaemonBinary: probe })
    ).toEqual({ backend: "sqlite", useDaemon: false, reason: "transient_sqlite" });
    expect(
      selectLocalDbBackend({ sqliteTransient: false, daemonEnv: "0", hasDaemonBinary: probe })
    ).toEqual({ backend: "sqlite", useDaemon: false, reason: "daemon_disabled_by_env" });
    expect(
      selectLocalDbBackend({ sqliteTransient: false, daemonEnv: "1", hasDaemonBinary: probe })
    ).toEqual({ backend: "daemon", useDaemon: true, reason: "daemon_enabled_by_env" });
    expect(probe).not.toHaveBeenCalled();

    expect(
      shouldUseDaemonForLocalDb({
        sqliteTransient: false,
        daemonEnv: undefined,
        hasDaemonBinary: probe
      })
    ).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);

    expect(
      selectLocalDbBackend({
        sqliteTransient: false,
        daemonEnv: "true",
        hasDaemonBinary: false
      })
    ).toEqual({ backend: "sqlite", useDaemon: false, reason: "daemon_binary_unavailable" });
  });

  it("matches cli lean selectLocalSecretStoreBackend with lazy probing and owner/target checks", () => {
    const probe = vi.fn(() => true);

    expect(
      selectLocalSecretStoreBackend({
        daemonEnv: "0",
        userId: "1",
        sqliteTransient: false,
        hasDaemonBinary: probe
      })
    ).toEqual({ backend: "sqlite-encrypted", useDaemon: false, reason: "daemon_disabled_by_env" });
    expect(
      selectLocalSecretStoreBackend({
        daemonEnv: "1",
        userId: "alice",
        sqliteTransient: false,
        hasDaemonBinary: probe
      })
    ).toEqual({ backend: "sqlite-encrypted", useDaemon: false, reason: "non_local_user" });
    expect(
      selectLocalSecretStoreBackend({
        daemonEnv: "1",
        userId: "1",
        sqliteTransient: false,
        invalidDatabaseTarget: true,
        hasDaemonBinary: probe
      })
    ).toEqual({ backend: "sqlite-encrypted", useDaemon: false, reason: "invalid_database_target" });
    expect(
      selectLocalSecretStoreBackend({
        daemonEnv: "1",
        userId: "1",
        sqliteTransient: true,
        hasDaemonBinary: probe
      })
    ).toEqual({ backend: "sqlite-encrypted", useDaemon: false, reason: "transient_sqlite" });
    expect(
      selectLocalSecretStoreBackend({
        daemonEnv: "1",
        userId: "1",
        sqliteTransient: false,
        hasDaemonBinary: probe
      })
    ).toEqual({ backend: "daemon", useDaemon: true, reason: "daemon_enabled_by_env" });
    expect(probe).not.toHaveBeenCalled();

    expect(
      shouldUseDaemonForLocalSecrets({
        daemonEnv: undefined,
        userId: "1",
        sqliteTransient: false,
        hasDaemonBinary: probe
      })
    ).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("evaluates trigger ownership strictly from negotiated triggers.v1 capability", () => {
    expect(hasDaemonCapability(null, DAEMON_TRIGGERS_CAPABILITY)).toBe(false);
    expect(hasDaemonCapability(undefined, DAEMON_TRIGGERS_CAPABILITY)).toBe(false);
    expect(hasDaemonCapability([DAEMON_SQL_CAPABILITY], DAEMON_TRIGGERS_CAPABILITY)).toBe(false);
    expect(
      hasDaemonCapability(new Set([DAEMON_SQL_CAPABILITY, DAEMON_TRIGGERS_CAPABILITY]), DAEMON_TRIGGERS_CAPABILITY)
    ).toBe(true);

    expect(evaluateDaemonTriggerOwnership(null)).toEqual({
      daemonOwnsLocalTriggers: false,
      triggerServiceOptions: {}
    });
    expect(
      evaluateDaemonTriggerOwnership(new Set([DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY]))
    ).toEqual({
      daemonOwnsLocalTriggers: false,
      triggerServiceOptions: {}
    });
    expect(
      evaluateDaemonTriggerOwnership([DAEMON_SQL_CAPABILITY, DAEMON_TRIGGERS_CAPABILITY])
    ).toEqual({
      daemonOwnsLocalTriggers: true,
      triggerServiceOptions: { scheduler: false, fileWatch: false }
    });
  });

  it("separates installedEligibility from observedLiveOwnership when live daemon lacks triggers.v1 or auth is enforced", () => {
    // ASTRA-6 / SOL-14: Local graph-runner + guest are installed, but live daemon lacks triggers.v1
    const liveWithoutTriggers = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true,
      liveDaemon: {
        inspected: true,
        running: true,
        capabilities: [DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY]
      }
    });
    expect(liveWithoutTriggers.installedEligibility).toEqual({
      database: { backend: "daemon", reason: "daemon_binary_available" },
      secrets: { backend: "daemon", useDaemon: true, reason: "daemon_binary_available" },
      triggers: { backend: "daemon", reason: "runner_and_guest_available" }
    });
    expect(liveWithoutTriggers.observedLiveOwnership).toEqual({
      liveDaemonState: "connected",
      database: { backend: "daemon", observed: true, reason: "live_daemon_serving" },
      secrets: { backend: "daemon", observed: true, reason: "live_daemon_secrets_v1" },
      triggers: {
        backend: "node",
        observed: true,
        reason: "live_daemon_missing_triggers_capability"
      }
    });

    // Live daemon advertising triggers.v1 owns triggers
    const liveWithTriggers = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: false,
      liveDaemon: {
        inspected: true,
        running: true,
        capabilities: new Set([
          DAEMON_SQL_CAPABILITY,
          DAEMON_SECRETS_CAPABILITY,
          DAEMON_TRIGGERS_CAPABILITY
        ])
      }
    });
    expect(liveWithTriggers.installedEligibility.triggers).toEqual({
      backend: "node",
      reason: "runner_or_guest_unavailable"
    });
    expect(liveWithTriggers.observedLiveOwnership.triggers).toEqual({
      backend: "daemon",
      observed: true,
      reason: "live_daemon_triggers_v1"
    });

    // Enforced auth / Supabase / OIDC / multi-user keep server on SQLite and Node triggers even with installed daemon
    const enforcedAuth = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      enforceAuth: true,
      daemonEnv: "1",
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true,
      liveDaemon: {
        inspected: true,
        running: true,
        capabilities: [DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY, DAEMON_TRIGGERS_CAPABILITY]
      }
    });
    expect(enforcedAuth.installedEligibility).toEqual({
      database: { backend: "sqlite", reason: "multi_tenant_auth_enforced" },
      secrets: {
        backend: "sqlite-encrypted",
        useDaemon: false,
        reason: "multi_tenant_auth_enforced"
      },
      triggers: { backend: "node", reason: "daemon_database_inactive" }
    });
    expect(enforcedAuth.observedLiveOwnership.database).toEqual({
      backend: "sqlite",
      observed: true,
      reason: "multi_tenant_auth_enforced"
    });
    expect(enforcedAuth.observedLiveOwnership.triggers).toEqual({
      backend: "node",
      observed: true,
      reason: "daemon_database_inactive"
    });

    // Live daemon not running -> eligibility predicts daemon, observed stays unknown (observed: false)
    const notRunning = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true,
      liveDaemon: { inspected: true, running: false }
    });
    expect(notRunning.installedEligibility.triggers.backend).toBe("daemon");
    expect(notRunning.observedLiveOwnership).toEqual({
      liveDaemonState: "not_running",
      database: { backend: "unknown", observed: false, reason: "live_daemon_not_running" },
      secrets: { backend: "unknown", observed: false, reason: "live_daemon_not_running" },
      triggers: { backend: "unknown", observed: false, reason: "live_daemon_not_running" }
    });

    // NODETOOL_DISABLE_TRIGGERS=1 disables triggers in both eligibility and observed views
    const disabledTriggers = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      daemonEnv: undefined,
      disableTriggersEnv: "1",
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true
    });
    expect(disabledTriggers.installedEligibility.triggers).toEqual({
      backend: "disabled",
      reason: "triggers_disabled_by_env"
    });
    expect(disabledTriggers.observedLiveOwnership.triggers).toEqual({
      backend: "disabled",
      observed: true,
      reason: "triggers_disabled_by_env"
    });
  });

  it("ASTRA2-14: reports unknown instead of falsely claiming daemon mode when configuredUsersStatus is unknown", () => {
    // selectServerDatabaseBackend: unknown users prevents claiming single-user daemon mode
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "unknown", reason: "configured_users_unknown" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          daemonEnv: "1",
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "unknown", reason: "configured_users_unknown" });

    // Higher-precedence non-daemon reasons still take precedence over unknown configured users
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          postgresDatabaseUrl: "postgres://localhost/nodetool",
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "postgres", reason: "postgres_configured" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          sqliteTransient: true,
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "sqlite", reason: "transient_sqlite" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          enforceAuth: true,
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_auth_enforced" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          daemonEnv: "0",
          hasDaemonBinary: true,
          configuredUsersStatus: "unknown"
        })
      )
    ).toEqual({ backend: "sqlite", reason: "daemon_disabled_by_env" });

    // evaluateBackendSelection propagates configured_users_unknown to both eligibility and observed views
    const unknownUsersReport = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      apiUserIds: [],
      configuredUsersStatus: "unknown",
      daemonEnv: undefined,
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true,
      liveDaemon: {
        inspected: true,
        running: true,
        capabilities: [DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY, DAEMON_TRIGGERS_CAPABILITY]
      }
    });
    expect(unknownUsersReport.installedEligibility).toEqual({
      database: { backend: "unknown", reason: "configured_users_unknown" },
      secrets: { backend: "unknown", useDaemon: false, reason: "configured_users_unknown" },
      triggers: { backend: "unknown", reason: "configured_users_unknown" }
    });
    expect(unknownUsersReport.observedLiveOwnership).toEqual({
      liveDaemonState: "connected",
      database: { backend: "unknown", observed: false, reason: "configured_users_unknown" },
      secrets: { backend: "unknown", observed: false, reason: "configured_users_unknown" },
      triggers: { backend: "unknown", observed: false, reason: "configured_users_unknown" }
    });

    // NODETOOL_DISABLE_TRIGGERS=1 still marks triggers disabled even when configuredUsersStatus is unknown
    const unknownUsersDisabledTriggers = evaluateBackendSelection({
      postgresDatabaseUrl: null,
      sqliteTransient: false,
      configuredUsersStatus: "unknown",
      daemonEnv: undefined,
      disableTriggersEnv: "1",
      hasDaemonBinary: true,
      hasGraphRunnerWithGuest: true
    });
    expect(unknownUsersDisabledTriggers.installedEligibility.database).toEqual({
      backend: "unknown",
      reason: "configured_users_unknown"
    });
    expect(unknownUsersDisabledTriggers.installedEligibility.triggers).toEqual({
      backend: "disabled",
      reason: "triggers_disabled_by_env"
    });
    expect(unknownUsersDisabledTriggers.observedLiveOwnership.triggers).toEqual({
      backend: "disabled",
      observed: true,
      reason: "triggers_disabled_by_env"
    });

    // Known configured users: 0 users and sole local owner "1" allow daemon; non-"1" or 2+ users select sqlite
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          configuredUsersStatus: "known",
          apiUserIds: [],
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          configuredUsersStatus: "known",
          apiUserIds: ["1"],
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          configuredUsersStatus: "known",
          apiUserIds: ["user_alice_1a2b3c4d"],
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_api_users" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          configuredUsersStatus: "known",
          apiUserIds: ["1", "user_bob_9f8e7d6c"],
          hasDaemonBinary: true
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_api_users" });
  });

  it("selects daemon when a live daemon is already running in single-user local mode, preserving all exclusions", () => {
    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          hasDaemonBinary: false,
          hasLiveDaemon: true
        })
      )
    ).toEqual({ backend: "daemon", reason: "live_daemon_running" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          hasDaemonBinary: false,
          hasLiveDaemon: () => true
        })
      )
    ).toEqual({ backend: "daemon", reason: "live_daemon_running" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          hasDaemonBinary: false,
          hasLiveDaemon: false
        })
      )
    ).toEqual({ backend: "sqlite", reason: "daemon_binary_unavailable" });

    const mustNotProbe = (): boolean => {
      throw new Error("hasLiveDaemon must not be evaluated when another rule already decided");
    };

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          postgresDatabaseUrl: "postgresql://localhost/nodetool",
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "postgres", reason: "postgres_configured" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          sqliteTransient: true,
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "transient_sqlite" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          supabaseMode: true,
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_supabase" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          oidcMode: true,
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_oidc" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          enforceAuth: true,
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_auth_enforced" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          apiUserIds: ["1", "2"],
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_api_users" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          daemonEnv: "0",
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "sqlite", reason: "daemon_disabled_by_env" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          configuredUsersStatus: "unknown",
          hasDaemonBinary: false,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "unknown", reason: "configured_users_unknown" });

    expect(
      selectServerDatabaseBackend(
        makeServerInput({
          hasDaemonBinary: true,
          hasLiveDaemon: mustNotProbe
        })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_binary_available" });
  });
});
