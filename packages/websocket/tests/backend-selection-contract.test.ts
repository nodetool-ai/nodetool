/**
 * PR1 characterization contract fixtures for `packages/websocket` backend
 * selection (`selectServerDatabaseBackend`), server startup env/locator
 * composition (`DATABASE_URL`, `DB_PATH`, `NODETOOL_DAEMON`,
 * `NODETOOL_DAEMON_PATH`, `daemonBinary`), and trigger ownership
 * (`resolveDaemonTriggerOwnership`).
 *
 * Freezes current live behavior before PR2 migrates binary locators onto
 * `@nodetool-ai/native-services`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { getDefaultDbPath, getPostgresDatabaseUrl } from "@nodetool-ai/config";
import { classifySqliteTarget } from "@nodetool-ai/config/writer-lock";
import {
  DaemonCapability,
  DaemonError,
  hasDaemonBinaryOrThrow
} from "@nodetool-ai/daemon-client";
import {
  getDaemonTriggersClient,
  resolveDaemonTriggerOwnership,
  selectServerDatabaseBackend,
  setDaemonTriggersClient,
  type ServerDatabaseBackendDecision,
  type ServerDatabaseBackendInput
} from "../src/lib/local-daemon-mode.js";

function makeInput(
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

interface BackendMatrixCase {
  readonly name: string;
  readonly overrides: Partial<ServerDatabaseBackendInput>;
  readonly expected: ServerDatabaseBackendDecision;
}

const BACKEND_MATRIX_CASES: readonly BackendMatrixCase[] = [
  // 1. PostgreSQL takes absolute precedence over every other flag.
  {
    name: "postgres URL selects postgres over transient, multi-tenant, NODETOOL_DAEMON=1, and binary",
    overrides: {
      postgresDatabaseUrl: "postgres://user:pass@localhost:5432/nodetool",
      sqliteTransient: true,
      supabaseMode: true,
      oidcMode: true,
      enforceAuth: true,
      apiUserIds: ["alice", "bob"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "postgres", reason: "postgres_configured" }
  },
  {
    name: "postgresql:// scheme selects postgres even with NODETOOL_DAEMON=0",
    overrides: {
      postgresDatabaseUrl: "postgresql://localhost/nodetool",
      daemonEnv: "0",
      hasDaemonBinary: false
    },
    expected: { backend: "postgres", reason: "postgres_configured" }
  },
  {
    name: "whitespace-padded postgres URL still triggers postgres_configured",
    overrides: {
      postgresDatabaseUrl: "  postgres://localhost/nodetool  ",
      hasDaemonBinary: true
    },
    expected: { backend: "postgres", reason: "postgres_configured" }
  },
  {
    name: "empty postgres URL falls through to daemon binary availability",
    overrides: {
      postgresDatabaseUrl: "",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "whitespace-only postgres URL falls through to daemon binary availability",
    overrides: {
      postgresDatabaseUrl: "   \t  ",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "undefined postgres URL falls through to sqlite when binary absent",
    overrides: {
      postgresDatabaseUrl: undefined,
      hasDaemonBinary: false
    },
    expected: { backend: "sqlite", reason: "daemon_binary_unavailable" }
  },

  // 2. Transient SQLite precedence (below postgres, above multi-tenant and daemon env).
  {
    name: "transient SQLite overrides supabase, oidc, auth, api users, NODETOOL_DAEMON=1, and binary",
    overrides: {
      sqliteTransient: true,
      supabaseMode: true,
      oidcMode: true,
      enforceAuth: true,
      apiUserIds: ["alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "transient_sqlite" }
  },

  // 3. Multi-tenant mode precedence ladder: supabase > oidc > enforceAuth > apiUserIds.
  {
    name: "supabaseMode beats oidcMode, enforceAuth, apiUserIds, and NODETOOL_DAEMON=1",
    overrides: {
      supabaseMode: true,
      oidcMode: true,
      enforceAuth: true,
      apiUserIds: ["alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_supabase" }
  },
  {
    name: "oidcMode beats enforceAuth, apiUserIds, and NODETOOL_DAEMON=1",
    overrides: {
      oidcMode: true,
      enforceAuth: true,
      apiUserIds: ["alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_oidc" }
  },
  {
    name: "enforceAuth beats apiUserIds and NODETOOL_DAEMON=1",
    overrides: {
      enforceAuth: true,
      apiUserIds: ["alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_auth_enforced" }
  },
  {
    name: "single non-local API user disables daemon even with NODETOOL_DAEMON=1",
    overrides: {
      apiUserIds: ["alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_api_users" }
  },
  {
    name: "local owner plus another API user disables daemon",
    overrides: {
      apiUserIds: ["1", "alice"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_api_users" }
  },
  {
    name: "multiple non-local API users disable daemon",
    overrides: {
      apiUserIds: ["alice", "bob"],
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "multi_tenant_api_users" }
  },
  {
    name: "duplicate owner 1 API user IDs remain single-user and allow daemon",
    overrides: {
      apiUserIds: ["1", "1"],
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "empty strings in apiUserIds are ignored and remain single-user",
    overrides: {
      apiUserIds: ["", "1", ""],
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },

  // 4. Single-user NODETOOL_DAEMON env x binary availability matrix.
  {
    name: "NODETOOL_DAEMON=0 disables daemon even when binary is available",
    overrides: {
      daemonEnv: "0",
      hasDaemonBinary: true
    },
    expected: { backend: "sqlite", reason: "daemon_disabled_by_env" }
  },
  {
    name: "NODETOOL_DAEMON=0 disables daemon when binary is unavailable",
    overrides: {
      daemonEnv: "0",
      hasDaemonBinary: false
    },
    expected: { backend: "sqlite", reason: "daemon_disabled_by_env" }
  },
  {
    name: "NODETOOL_DAEMON=1 selects daemon_enabled_by_env when binary is unavailable",
    overrides: {
      daemonEnv: "1",
      hasDaemonBinary: false
    },
    expected: { backend: "daemon", reason: "daemon_enabled_by_env" }
  },
  {
    name: "NODETOOL_DAEMON=1 selects daemon_enabled_by_env ahead of daemon_binary_available",
    overrides: {
      daemonEnv: "1",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_enabled_by_env" }
  },
  {
    name: "unset NODETOOL_DAEMON with binary available selects daemon_binary_available",
    overrides: {
      daemonEnv: undefined,
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "unset NODETOOL_DAEMON without binary selects daemon_binary_unavailable",
    overrides: {
      daemonEnv: undefined,
      hasDaemonBinary: false
    },
    expected: { backend: "sqlite", reason: "daemon_binary_unavailable" }
  },

  // 5. Non-canonical NODETOOL_DAEMON values fall through to binary availability.
  {
    name: "empty string NODETOOL_DAEMON falls through to binary present",
    overrides: {
      daemonEnv: "",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "NODETOOL_DAEMON=false is not treated as 0 and falls through to binary present",
    overrides: {
      daemonEnv: "false",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "NODETOOL_DAEMON=true is not treated as 1 and falls through to binary absent",
    overrides: {
      daemonEnv: "true",
      hasDaemonBinary: false
    },
    expected: { backend: "sqlite", reason: "daemon_binary_unavailable" }
  },
  {
    name: "whitespace-padded NODETOOL_DAEMON=' 0 ' is not treated as 0",
    overrides: {
      daemonEnv: " 0 ",
      hasDaemonBinary: true
    },
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "whitespace-padded NODETOOL_DAEMON=' 1 ' is not treated as 1",
    overrides: {
      daemonEnv: " 1 ",
      hasDaemonBinary: false
    },
    expected: { backend: "sqlite", reason: "daemon_binary_unavailable" }
  }
];

describe("selectServerDatabaseBackend contract matrix", () => {
  it.each(BACKEND_MATRIX_CASES)("$name", ({ overrides, expected }) => {
    expect(selectServerDatabaseBackend(makeInput(overrides))).toEqual(expected);
  });
});

interface ServerCompositionCase {
  readonly name: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly bundledBinaryInstalled: boolean;
  readonly supabaseMode?: boolean;
  readonly oidcMode?: boolean;
  readonly enforceAuth?: boolean;
  readonly apiUserIds?: readonly string[];
  readonly expected: ServerDatabaseBackendDecision;
}

const SERVER_COMPOSITION_CASES: readonly ServerCompositionCase[] = [
  {
    name: "DATABASE_URL postgres:// wins over NODETOOL_DAEMON=1 and NODETOOL_DAEMON_PATH",
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool",
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "postgres", reason: "postgres_configured" }
  },
  {
    name: "DATABASE_URL postgresql:// wins over installed daemon binary",
    env: {
      DATABASE_URL: "postgresql://localhost:5432/nodetool"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "postgres", reason: "postgres_configured" }
  },
  {
    name: "DATABASE_URL sqlite:///path selects daemon when bundled binary is present",
    env: {
      DATABASE_URL: "sqlite:///tmp/nodetool-contract.sqlite3"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "DATABASE_URL sqlite:///path respects NODETOOL_DAEMON=0 even with NODETOOL_DAEMON_PATH",
    env: {
      DATABASE_URL: "sqlite:///tmp/nodetool-contract.sqlite3",
      NODETOOL_DAEMON: "0",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "sqlite", reason: "daemon_disabled_by_env" }
  },
  {
    name: "DATABASE_URL file:/path selects daemon_enabled_by_env when NODETOOL_DAEMON=1 and binary absent",
    env: {
      DATABASE_URL: "file:/tmp/nodetool-contract.sqlite3",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryInstalled: false,
    expected: { backend: "daemon", reason: "daemon_enabled_by_env" }
  },
  {
    name: "DB_PATH=:memory: forces transient_sqlite despite NODETOOL_DAEMON=1 and NODETOOL_DAEMON_PATH",
    env: {
      DB_PATH: ":memory:",
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "sqlite", reason: "transient_sqlite" }
  },
  {
    name: "DB_PATH='' forces transient_sqlite despite NODETOOL_DAEMON=1",
    env: {
      DB_PATH: "",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "sqlite", reason: "transient_sqlite" }
  },
  {
    name: "NODETOOL_DAEMON=0 beats invalid NODETOOL_DAEMON_PATH and bundled binary without throwing",
    env: {
      NODETOOL_DAEMON: "0",
      NODETOOL_DAEMON_PATH: "/nonexistent/override/nodetool-daemon"
    },
    bundledBinaryInstalled: true,
    expected: { backend: "sqlite", reason: "daemon_disabled_by_env" }
  },
  {
    name: "unset env with bundled npm daemon package selects daemon_binary_available",
    env: {},
    bundledBinaryInstalled: true,
    expected: { backend: "daemon", reason: "daemon_binary_available" }
  },
  {
    name: "unset env without bundled binary or override selects daemon_binary_unavailable",
    env: {},
    bundledBinaryInstalled: false,
    expected: { backend: "sqlite", reason: "daemon_binary_unavailable" }
  },
  {
    name: "NODETOOL_DAEMON=1 without bundled binary selects daemon_enabled_by_env",
    env: {
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryInstalled: false,
    expected: { backend: "daemon", reason: "daemon_enabled_by_env" }
  },
  {
    name: "multi-tenant flag overrides NODETOOL_DAEMON=1 and NODETOOL_DAEMON_PATH",
    env: {
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    bundledBinaryInstalled: true,
    oidcMode: true,
    expected: { backend: "sqlite", reason: "multi_tenant_oidc" }
  }
];

const TRACKED_ENV_KEYS = [
  "DATABASE_URL",
  "DB_PATH",
  "NODETOOL_DAEMON",
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_DATA_DIR",
  "XDG_DATA_HOME",
  "APPDATA"
] as const;

describe("server startup composition contract (config + daemonBinary + selectServerDatabaseBackend)", () => {
  const savedEnv = new Map<string, string | undefined>();

  afterEach(() => {
    for (const key of TRACKED_ENV_KEYS) {
      const prev = savedEnv.get(key);
      if (prev === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prev;
      }
    }
    savedEnv.clear();
  });

  it.each(SERVER_COMPOSITION_CASES)(
    "$name",
    ({ env, bundledBinaryInstalled, supabaseMode, oidcMode, enforceAuth, apiUserIds, expected }) => {
      for (const key of TRACKED_ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      process.env["XDG_DATA_HOME"] = "/fixture/xdg";
      process.env["APPDATA"] = "/fixture/xdg";
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) {
          process.env[key] = value;
        }
      }

      // Mirrors packages/websocket/src/server.ts initializeDatabaseAndServices().
      const postgresDatabaseUrl = getPostgresDatabaseUrl();
      const rawDbPath = postgresDatabaseUrl ? "" : getDefaultDbPath();
      const targetSpec = postgresDatabaseUrl ? null : classifySqliteTarget(rawDbPath);
      const pkgFiles = new Set<string>(
        bundledBinaryInstalled
          ? [
              "/fixture/pkg/package.json",
              "/fixture/pkg/bin/nodetool-daemon",
              "/fixture/pkg/bin/nodetool-migrate",
              "/fixture/pkg/bin/modules/descriptors.json",
              "/fixture/pkg/bin/modules/migrate.bin"
            ]
          : []
      );

      const decision = selectServerDatabaseBackend({
        postgresDatabaseUrl,
        sqliteTransient: targetSpec?.transient ?? false,
        supabaseMode: supabaseMode ?? false,
        oidcMode: oidcMode ?? false,
        enforceAuth: enforceAuth ?? false,
        apiUserIds: apiUserIds ?? [],
        daemonEnv: process.env["NODETOOL_DAEMON"],
        hasDaemonBinary: () =>
          hasDaemonBinaryOrThrow(undefined, {
            platform: "linux",
            arch: "x64",
            execPath: "/nonexistent/node",
            env: process.env,
            isFile: (candidate) => pkgFiles.has(candidate),
            isExecutable: (candidate) => pkgFiles.has(candidate),
            readFile: (candidate) => {
              if (candidate === "/fixture/pkg/package.json") {
                return JSON.stringify({
                  name: "@nodetool-ai/daemon-linux-x64",
                  version: "0.8.21"
                });
              }
              throw new Error(`ENOENT: ${candidate}`);
            },
            resolvePackageDir: (pkgName) =>
              bundledBinaryInstalled && pkgName === "@nodetool-ai/daemon-linux-x64"
                ? "/fixture/pkg"
                : null
          })
      });

      expect(decision).toEqual(expected);
    }
  );

  it("OPUS-3: fails closed with DaemonError on invalid NODETOOL_DAEMON_PATH when single-user persistent SQLite probes daemon", () => {
    for (const key of TRACKED_ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    process.env["XDG_DATA_HOME"] = "/fixture/xdg";
    process.env["APPDATA"] = "/fixture/xdg";
    process.env["NODETOOL_DAEMON_PATH"] = "/nonexistent/custom/nodetool-daemon";

    expect(() =>
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: [],
        daemonEnv: process.env["NODETOOL_DAEMON"],
        hasDaemonBinary: () =>
          hasDaemonBinaryOrThrow(undefined, {
            platform: "linux",
            arch: "x64",
            execPath: "/nonexistent/node",
            env: process.env,
            isFile: () => false,
            isExecutable: () => false,
            resolvePackageDir: () => null
          })
      })
    ).toThrow(DaemonError);
  });

  it("selects daemon when a live daemon is already running even if binary discovery returned false", () => {
    expect(
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: [],
        daemonEnv: undefined,
        hasDaemonBinary: false,
        hasLiveDaemon: true
      })
    ).toEqual({ backend: "daemon", reason: "live_daemon_running" });

    expect(
      selectServerDatabaseBackend({
        postgresDatabaseUrl: null,
        sqliteTransient: false,
        supabaseMode: false,
        oidcMode: false,
        enforceAuth: false,
        apiUserIds: [],
        daemonEnv: "0",
        hasDaemonBinary: false,
        hasLiveDaemon: true
      })
    ).toEqual({ backend: "sqlite", reason: "daemon_disabled_by_env" });
  });
});

describe("resolveDaemonTriggerOwnership contract", () => {
  afterEach(() => {
    setDaemonTriggersClient(null);
  });

  const makeClient = (capabilities: readonly string[]) => ({
    capabilities: new Set<string>(capabilities),
    call: async () => ({ result: {} })
  });

  const cases = [
    {
      name: "null daemon client keeps local Node triggers active",
      client: null,
      expectedOwns: false,
      expectedOptions: {}
    },
    {
      name: "daemon without triggers.v1 keeps local Node triggers active",
      client: makeClient([
        DaemonCapability.sql,
        DaemonCapability.rowsRead,
        DaemonCapability.secrets,
        DaemonCapability.changes
      ]),
      expectedOwns: false,
      expectedOptions: {}
    },
    {
      name: "daemon advertising triggers.v1 takes ownership and disables Node scheduler and fileWatch",
      client: makeClient([DaemonCapability.sql, DaemonCapability.triggers]),
      expectedOwns: true,
      expectedOptions: { scheduler: false, fileWatch: false }
    }
  ] as const;

  it.each(cases)("$name", ({ client, expectedOwns, expectedOptions }) => {
    const outcome = resolveDaemonTriggerOwnership(client);
    expect(outcome).toEqual({
      daemonOwnsLocalTriggers: expectedOwns,
      triggerServiceOptions: expectedOptions
    });
    expect(getDaemonTriggersClient()).toBe(expectedOwns ? client : null);
  });
});
