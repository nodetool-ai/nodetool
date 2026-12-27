/**
 * PR1 characterization contract fixtures for `usesDaemonLocalSecretStore()` in
 * `packages/cli/src/lean/localSecrets.ts`.
 *
 * Exercises the real `@nodetool-ai/config` `getDefaultDbPath()`, real
 * `classifySqliteTarget()`, and real `daemonBinary()` precedence (with an
 * isolated virtual filesystem so host `/Applications/Nodetool.app` never
 * interferes), freezing the exact live decision matrix before PR2 migrates
 * locators onto `@nodetool-ai/native-services`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientErrorCode,
  DaemonError,
  type ResolveDaemonServiceOptions
} from "@nodetool-ai/daemon-client";

const state = vi.hoisted(() => ({
  existingPaths: new Set<string>(),
  fileContents: new Map<string, string>(),
  packageDirs: {} as Record<string, string | null>,
  daemonBinaryCalls: [] as Array<{
    readonly daemonPath: string | undefined;
    readonly env: Readonly<NodeJS.ProcessEnv> | undefined;
  }>
}));

vi.mock("@nodetool-ai/daemon-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/daemon-client")>();
  return {
    ...actual,
    hasDaemonBinaryOrThrow: (daemonPath?: string, options?: ResolveDaemonServiceOptions) => {
      state.daemonBinaryCalls.push({ daemonPath, env: options?.env });
      return actual.hasDaemonBinaryOrThrow(daemonPath, {
        platform: "linux",
        arch: "x64",
        execPath: "/nonexistent/node",
        env: options?.env ?? process.env,
        isFile: (candidate: string) => state.existingPaths.has(candidate),
        isExecutable: (candidate: string) => state.existingPaths.has(candidate),
        readFile: (candidate: string) => {
          const text = state.fileContents.get(candidate);
          if (text === undefined) {
            throw new Error(`ENOENT: ${candidate}`);
          }
          return text;
        },
        resolvePackageDir: (packageName: string) => state.packageDirs[packageName] ?? null
      });
    }
  };
});

import { usesDaemonLocalSecretStore } from "../src/lean/localSecrets.js";

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    XDG_DATA_HOME: "/fixture/xdg",
    APPDATA: "/fixture/xdg",
    PATH: "",
    ...overrides
  };
}

interface SecretStoreMatrixCase {
  readonly name: string;
  readonly envOverrides?: NodeJS.ProcessEnv;
  readonly userId?: string;
  readonly daemonPath?: string;
  readonly bundledBinaryPresent: boolean;
  readonly expected: boolean;
  readonly expectDaemonBinaryCalled?: boolean;
}

const SECRET_STORE_MATRIX_CASES: readonly SecretStoreMatrixCase[] = [
  // 1. NODETOOL_DAEMON x binary presence x overrides for local user "1".
  {
    name: "unset NODETOOL_DAEMON with no binary returns false",
    bundledBinaryPresent: false,
    expected: false,
    expectDaemonBinaryCalled: true
  },
  {
    name: "unset NODETOOL_DAEMON with bundled npm daemon package returns true",
    bundledBinaryPresent: true,
    expected: true,
    expectDaemonBinaryCalled: true
  },
  {
    name: "NODETOOL_DAEMON=0 returns false without throwing even when overrides are invalid",
    envOverrides: {
      NODETOOL_DAEMON: "0",
      NODETOOL_DAEMON_PATH: "/nonexistent/override/nodetool-daemon"
    },
    daemonPath: "/nonexistent/explicit/nodetool-daemon",
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "NODETOOL_DAEMON=1 returns true even when no binary is discoverable",
    envOverrides: { NODETOOL_DAEMON: "1" },
    bundledBinaryPresent: false,
    expected: true,
    expectDaemonBinaryCalled: false
  },
  {
    name: "NODETOOL_DAEMON=1 with binary present returns true without probing daemonBinary",
    envOverrides: { NODETOOL_DAEMON: "1" },
    bundledBinaryPresent: true,
    expected: true,
    expectDaemonBinaryCalled: false
  },
  {
    name: "non-canonical NODETOOL_DAEMON='false' falls through to binary presence (present -> true)",
    envOverrides: { NODETOOL_DAEMON: "false" },
    bundledBinaryPresent: true,
    expected: true,
    expectDaemonBinaryCalled: true
  },
  {
    name: "non-canonical NODETOOL_DAEMON='true' falls through to binary presence (absent -> false)",
    envOverrides: { NODETOOL_DAEMON: "true" },
    bundledBinaryPresent: false,
    expected: false,
    expectDaemonBinaryCalled: true
  },

  // 2. User ID boundary: only owner "1" is daemon-eligible.
  {
    name: "non-local userId 'alice' returns false even with NODETOOL_DAEMON=1 and binary present",
    envOverrides: {
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    userId: "alice",
    daemonPath: "/explicit/nodetool-daemon",
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "empty userId returns false even with NODETOOL_DAEMON=1",
    envOverrides: { NODETOOL_DAEMON: "1" },
    userId: "",
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "whitespace-padded userId ' 1 ' returns false even with NODETOOL_DAEMON=1",
    envOverrides: { NODETOOL_DAEMON: "1" },
    userId: " 1 ",
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },

  // 3. DATABASE_URL and DB_PATH matrix.
  {
    name: "DATABASE_URL=postgres:// falls back to default local SQLite path -> true when binary present",
    envOverrides: { DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool" },
    bundledBinaryPresent: true,
    expected: true,
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=postgres:// with no binary and unset NODETOOL_DAEMON returns false",
    envOverrides: { DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool" },
    bundledBinaryPresent: false,
    expected: false,
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=postgres:// with NODETOOL_DAEMON=0 returns false",
    envOverrides: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool",
      NODETOOL_DAEMON: "0"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL=postgresql:// with NODETOOL_DAEMON=1 returns true even without binary",
    envOverrides: {
      DATABASE_URL: "postgresql://localhost/nodetool",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: false,
    expected: true,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL=sqlite:///path uses persistent disk path -> true when binary present",
    envOverrides: { DATABASE_URL: "sqlite:///fixture/secrets.sqlite3" },
    bundledBinaryPresent: true,
    expected: true,
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=file:/path uses persistent disk path -> false when binary absent",
    envOverrides: { DATABASE_URL: "file:/fixture/secrets.sqlite3" },
    bundledBinaryPresent: false,
    expected: false,
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=sqlite::memory: throws in getDefaultDbPath and catches to false even with NODETOOL_DAEMON=1",
    envOverrides: {
      DATABASE_URL: "sqlite::memory:",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL=file::memory: catches to false even with NODETOOL_DAEMON=1",
    envOverrides: {
      DATABASE_URL: "file::memory:",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL with SQLite URI query string catches to false",
    envOverrides: {
      DATABASE_URL: "file:/fixture/secrets.sqlite3?mode=memory",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DB_PATH=:memory: is transient and returns false even with NODETOOL_DAEMON=1",
    envOverrides: {
      DB_PATH: ":memory:",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "DB_PATH='' is transient and returns false even with NODETOOL_DAEMON=1",
    envOverrides: {
      DB_PATH: "",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "conflicting DB_PATH and DATABASE_URL catches to false even with NODETOOL_DAEMON=1",
    envOverrides: {
      DB_PATH: "/fixture/a.sqlite3",
      DATABASE_URL: "postgres://localhost/nodetool",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  },
  {
    name: "reserved control filename DB_PATH=/fixture/writer.lock catches to false",
    envOverrides: {
      DB_PATH: "/fixture/writer.lock",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expected: false,
    expectDaemonBinaryCalled: false
  }
];

beforeEach(() => {
  state.existingPaths.clear();
  state.fileContents.clear();
  state.packageDirs = {};
  state.daemonBinaryCalls.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("usesDaemonLocalSecretStore contract matrix", () => {
  it.each(SECRET_STORE_MATRIX_CASES)(
    "$name",
    ({
      envOverrides,
      userId = "1",
      daemonPath,
      bundledBinaryPresent,
      expected,
      expectDaemonBinaryCalled
    }) => {
      if (bundledBinaryPresent) {
        state.packageDirs["@nodetool-ai/daemon-linux-x64"] = "/fixture/pkg";
        state.existingPaths.add("/fixture/pkg/package.json");
        state.existingPaths.add("/fixture/pkg/bin/nodetool-daemon");
        state.existingPaths.add("/fixture/pkg/bin/nodetool-migrate");
        state.existingPaths.add("/fixture/pkg/bin/modules/descriptors.json");
        state.existingPaths.add("/fixture/pkg/bin/modules/migrate.bin");
        state.fileContents.set(
          "/fixture/pkg/package.json",
          JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })
        );
      }

      const env = baseEnv(envOverrides);
      expect(usesDaemonLocalSecretStore(env, userId, daemonPath)).toBe(expected);

      if (expectDaemonBinaryCalled !== undefined) {
        expect(state.daemonBinaryCalls.length > 0).toBe(expectDaemonBinaryCalled);
      }
    }
  );

  it("reads only the caller-supplied env object and ignores ambient process.env overrides", () => {
    vi.stubEnv("NODETOOL_DAEMON", "0");
    vi.stubEnv("NODETOOL_DAEMON_PATH", "/ambient/nodetool-daemon");
    vi.stubEnv("DB_PATH", ":memory:");

    // Ambient NODETOOL_DAEMON=0 and DB_PATH=:memory: must not disable a clean explicit env with a binary.
    state.packageDirs["@nodetool-ai/daemon-linux-x64"] = "/fixture/pkg";
    state.existingPaths.add("/fixture/pkg/package.json");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-daemon");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-migrate");
    state.existingPaths.add("/fixture/pkg/bin/modules/descriptors.json");
    state.existingPaths.add("/fixture/pkg/bin/modules/migrate.bin");
    state.fileContents.set(
      "/fixture/pkg/package.json",
      JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })
    );
    expect(usesDaemonLocalSecretStore(baseEnv(), "1")).toBe(true);

    // Ambient NODETOOL_DAEMON_PATH must not enable daemon when explicit env omits it and no binary exists.
    state.existingPaths.clear();
    state.fileContents.clear();
    state.packageDirs = {};
    expect(usesDaemonLocalSecretStore(baseEnv(), "1")).toBe(false);
  });

  it("OPUS-3: fails closed with DaemonError on invalid NODETOOL_DAEMON_PATH, explicit daemonPath, or incomplete npm package", () => {
    expect(() =>
      usesDaemonLocalSecretStore(
        baseEnv({ NODETOOL_DAEMON_PATH: "/nonexistent/nodetool-daemon" }),
        "1"
      )
    ).toThrow(DaemonError);

    expect(() =>
      usesDaemonLocalSecretStore(baseEnv(), "1", "/explicit/missing-daemon")
    ).toThrow(DaemonError);

    // Incomplete npm daemon package throws DaemonError with missing_asset reason
    state.packageDirs["@nodetool-ai/daemon-linux-x64"] = "/fixture/pkg";
    state.existingPaths.add("/fixture/pkg/package.json");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-daemon");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-migrate");
    state.existingPaths.add("/fixture/pkg/bin/modules/descriptors.json");
    state.fileContents.set(
      "/fixture/pkg/package.json",
      JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })
    );
    let caught: unknown;
    try {
      usesDaemonLocalSecretStore(baseEnv(), "1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DaemonError);
    expect(caught).toMatchObject({
      code: ClientErrorCode.daemonNotFound,
      details: expect.objectContaining({
        subject: "invalid_daemon_installation",
        reason: "missing_asset"
      })
    });
  });
});
