/**
 * PR5 + F8/F9/F18 + ASTRA2-14/15/16 invariant tests for `nodetool info --json`
 * (`native` section) and read-only human summary in `packages/cli/src/lean/program.ts`.
 */
import fs, { existsSync } from "node:fs";
import fsPromises, { chmod, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boundsAfterWelcome,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  encodeFrame,
  endpointFor,
  FrameDecoder,
  FrameType,
  SHIPPED_DAEMON_VERSION,
  WIRE_VERSION
} from "@nodetool-ai/daemon-client";
import { encrypt } from "@nodetool-ai/security-core";
import { SERVICE_IDS } from "@nodetool-ai/native-services/catalog";
import {
  KNOWN_DAEMON_CAPABILITIES,
  type NativeDiagnosticsReport
} from "@nodetool-ai/native-services/diagnostics";
import { usesDaemonLocalSecretStore } from "../src/lean/localSecrets.js";
import { createProgram } from "../src/lean/program.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface InfoJsonOutput {
  readonly version: string;
  readonly node_version: string;
  readonly platform: string;
  readonly arch: string;
  readonly secrets_store: string;
  readonly api_keys: Record<string, string>;
  readonly providers: Array<{ readonly id: string; readonly requires: string; readonly status: string }>;
  readonly environment: Record<string, string>;
  readonly native: NativeDiagnosticsReport;
}

describe("nodetool info --json native diagnostics", () => {
  it("keeps KNOWN_DAEMON_CAPABILITIES in sync with every DaemonCapability enum member", () => {
    for (const cap of Object.values(DaemonCapability)) {
      expect(KNOWN_DAEMON_CAPABILITIES).toContain(cap);
    }
  });

  it("emits a stable versioned native schema with accurate linux-arm64 and missing-package remediation", async () => {
    const daemonPkg = "/opt/nm/@nodetool-ai/daemon-linux-arm64";
    const daemonHost = "/opt/nm/@nodetool-ai/daemon-client";
    const files = new Map<string, string>([
      [`${daemonHost}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" })],
      [`${daemonPkg}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-linux-arm64", version: "0.8.21" })],
      [`${daemonPkg}/bin/nodetool-daemon`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-scheduler`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-migrate`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-realtime`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-mcp-relay`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/modules/descriptors.json`, "{}"],
      [`${daemonPkg}/bin/modules/migrate.bin`, "bin"],
      ["/usr/bin/node", "#!/bin/sh\n"]
    ]);
    const dirs = new Set<string>([
      daemonHost,
      daemonPkg,
      `${daemonPkg}/bin`,
      `${daemonPkg}/bin/modules`,
      "/usr/bin"
    ]);

    const stdout: string[] = [];
    await createProgram({
      env: { HOME: "/home/tester", NODETOOL_HOST: "cli", PATH: "" },
      stdout: (chunk) => stdout.push(chunk),
      nativeDiagnostics: {
        platform: "linux",
        arch: "arm64",
        libc: "glibc",
        execPath: "/usr/bin/node",
        versions: { node: "22.14.0" },
        liveDaemon: { state: "not-running" },
        resolvePackageDir: (pkg) => {
          if (pkg === "@nodetool-ai/daemon-linux-arm64") return daemonPkg;
          if (pkg === "@nodetool-ai/daemon-client") return daemonHost;
          return null;
        },
        isFile: (p) => files.has(p),
        isDirectory: (p) => dirs.has(p),
        isExecutable: (p) => files.has(p),
        readFile: (p) => {
          const content = files.get(p);
          if (content === undefined) {
            const err: NodeJS.ErrnoException = new Error(`ENOENT: ${p}`);
            err.code = "ENOENT";
            throw err;
          }
          return content;
        }
      }
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const parsed = JSON.parse(stdout.join("")) as InfoJsonOutput;
    expect(parsed.native.schemaVersion).toBe(1);
    expect(parsed.native.host).toBe("cli");
    expect(parsed.native.distribution).toBe("npm-global");
    expect(parsed.native.target).toEqual({
      platform: "linux",
      arch: "arm64",
      key: "linux-arm64",
      libc: "glibc"
    });
    expect(parsed.native.backend).toEqual({
      database: { mode: "daemon", reason: "daemon_binary_available" },
      secrets: { mode: "daemon", reason: "daemon_binary_available" },
      triggers: { mode: "node", reason: "runner_or_guest_unavailable" },
      localDb: { backend: "daemon", useDaemon: true, reason: "daemon_binary_available" },
      installedEligibility: {
        database: { backend: "daemon", reason: "daemon_binary_available" },
        secrets: { backend: "daemon", useDaemon: true, reason: "daemon_binary_available" },
        triggers: { backend: "node", reason: "runner_or_guest_unavailable" }
      },
      observedLiveOwnership: {
        liveDaemonState: "not_running",
        database: { backend: "unknown", observed: false, reason: "live_daemon_not_running" },
        secrets: { backend: "unknown", observed: false, reason: "live_daemon_not_running" },
        triggers: { backend: "unknown", observed: false, reason: "live_daemon_not_running" }
      }
    });
    expect(Object.keys(parsed.native.services)).toEqual([...SERVICE_IDS]);
    expect(parsed.native.services["nodetool-daemon"]).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${daemonPkg}/bin/nodetool-daemon`,
      version: "0.8.21"
    });
    expect(parsed.native.services["nodetool-graph-runner"]).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
    expect(parsed.native.daemon).toMatchObject({
      state: "not-running",
      errorCode: "not_running",
      expectedProtocol: WIRE_VERSION,
      expectedVersion: SHIPPED_DAEMON_VERSION,
      selectedExecutable: `${daemonPkg}/bin/nodetool-daemon`,
      mismatch: false
    });
    expect(parsed.native.probes).toBeUndefined();

    const missingOut: string[] = [];
    await createProgram({
      env: { HOME: "/home/tester", NODETOOL_HOST: "cli", PATH: "" },
      stdout: (chunk) => missingOut.push(chunk),
      nativeDiagnostics: {
        platform: "linux",
        arch: "x64",
        libc: "glibc",
        execPath: "/usr/bin/node",
        versions: { node: "22.14.0" },
        liveDaemon: { state: "not-running" },
        resolvePackageDir: () => null,
        isFile: (p) => p === "/usr/bin/node",
        isDirectory: (p) => p === "/usr/bin",
        isExecutable: (p) => p === "/usr/bin/node"
      }
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const missingParsed = JSON.parse(missingOut.join("")) as InfoJsonOutput;
    expect(missingParsed.native.backend.database.mode).toBe("sqlite");
    expect(missingParsed.native.backend.secrets.mode).toBe("sqlite-encrypted");
    expect(missingParsed.native.remediation.find((r) => r.subject === "nodetool-daemon")).toMatchObject({
      reason: "not_installed",
      managed: expect.stringContaining("@nodetool-ai/daemon-linux-x64")
    });
  });

  it("F9: agrees with PR1 backend-selection exclusion matrix (Supabase, OIDC, enforced auth, multi-user, DATABASE_URL, NODETOOL_DAEMON=0, live daemon without triggers.v1)", async () => {
    const daemonPkg = "/opt/nm/@nodetool-ai/daemon-linux-x64";
    const daemonHost = "/opt/nm/@nodetool-ai/daemon-client";
    const runtimePkg = "/opt/nm/@nodetool-ai/native-runtime-linux-x64";
    const runtimeHost = "/opt/nm/@nodetool-ai/native-runtime";
    const files = new Map<string, string>([
      [`${daemonHost}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" })],
      [`${daemonPkg}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })],
      [`${daemonPkg}/bin/nodetool-daemon`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-scheduler`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-migrate`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-realtime`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/nodetool-mcp-relay`, "#!/bin/sh\n"],
      [`${daemonPkg}/bin/modules/descriptors.json`, "{}"],
      [`${daemonPkg}/bin/modules/migrate.bin`, "bin"],
      [`${runtimeHost}/package.json`, JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "0.8.21" })],
      [`${runtimeHost}/modules/guest.js`, "export {};\n"],
      [`${runtimePkg}/package.json`, JSON.stringify({ name: "@nodetool-ai/native-runtime-linux-x64", version: "0.8.21", protocolVersion: 2 })],
      [`${runtimePkg}/bin/nodetool-graph-runner`, "#!/bin/sh\n"],
      [`${runtimePkg}/bin/timeline-document-service`, "#!/bin/sh\n"],
      ["/usr/bin/node", "#!/bin/sh\n"]
    ]);
    const dirs = new Set<string>([
      daemonHost,
      daemonPkg,
      `${daemonPkg}/bin`,
      `${daemonPkg}/bin/modules`,
      runtimeHost,
      `${runtimeHost}/modules`,
      `${runtimeHost}/modules/guest.assets`,
      runtimePkg,
      `${runtimePkg}/bin`,
      "/usr/bin"
    ]);
    const baseDiag = {
      platform: "linux" as const,
      arch: "x64",
      libc: "glibc" as const,
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      resolvePackageDir: (pkg: string): string | null => {
        if (pkg === "@nodetool-ai/daemon-linux-x64") return daemonPkg;
        if (pkg === "@nodetool-ai/daemon-client") return daemonHost;
        if (pkg === "@nodetool-ai/native-runtime-linux-x64") return runtimePkg;
        if (pkg === "@nodetool-ai/native-runtime") return runtimeHost;
        return null;
      },
      isFile: (p: string) => files.has(p),
      isDirectory: (p: string) => dirs.has(p),
      isExecutable: (p: string) => files.has(p),
      readFile: (p: string) => {
        const content = files.get(p);
        if (content === undefined) {
          const err: NodeJS.ErrnoException = new Error(`ENOENT: ${p}`);
          err.code = "ENOENT";
          throw err;
        }
        return content;
      }
    };

    const cases = [
      {
        name: "Supabase",
        env: { SUPABASE_URL: "https://x.supabase.co", SUPABASE_KEY: "CANARY_SB", NODETOOL_DAEMON: "1" },
        diag: {},
        expectedDb: { mode: "sqlite", reason: "multi_tenant_supabase" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "OIDC",
        env: { OIDC_ISSUER: "https://idp.example", OIDC_CLIENT_ID: "cid", NODETOOL_DAEMON: "1" },
        diag: {},
        expectedDb: { mode: "sqlite", reason: "multi_tenant_oidc" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "enforced auth",
        env: { NODETOOL_DAEMON: "1" },
        diag: { enforceAuth: true },
        expectedDb: { mode: "sqlite", reason: "multi_tenant_auth_enforced" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "multi-user",
        env: { NODETOOL_DAEMON: "1", NODETOOL_TOKENS: '{"CANARY_TOK":"alice"}' },
        diag: {},
        expectedDb: { mode: "sqlite", reason: "multi_tenant_api_users" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "DATABASE_URL postgres",
        env: { DATABASE_URL: "postgres://u:CANARY_PG@localhost/db", NODETOOL_DAEMON: "1" },
        diag: {},
        expectedDb: { mode: "postgres", reason: "postgres_configured" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "NODETOOL_DAEMON=0",
        env: { NODETOOL_DAEMON: "0" },
        diag: {},
        expectedDb: { mode: "sqlite", reason: "daemon_disabled_by_env" },
        expectedTriggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "live daemon without triggers.v1",
        env: {},
        diag: {
          liveDaemon: {
            state: "running" as const,
            identity: {
              version: SHIPPED_DAEMON_VERSION,
              pid: 1234,
              protocolVersion: WIRE_VERSION,
              databaseMatchesTarget: true,
              dataDirMatchesTarget: true,
              capabilities: [DaemonCapability.sql, DaemonCapability.secrets]
            }
          }
        },
        expectedDb: { mode: "daemon", reason: "live_daemon_serving" },
        expectedTriggers: { mode: "node", reason: "live_daemon_missing_triggers_capability" }
      }
    ];

    for (const testCase of cases) {
      const out: string[] = [];
      await createProgram({
        env: { HOME: "/home/tester", PATH: "", ...testCase.env },
        stdout: (chunk) => out.push(chunk),
        nativeDiagnostics: { ...baseDiag, ...testCase.diag }
      }).parseAsync(["node", "nodetool", "info", "--json"]);

      const raw = out.join("");
      expect(raw, testCase.name).not.toContain("CANARY_");
      const parsed = JSON.parse(raw) as InfoJsonOutput;
      expect(parsed.native.backend.database, testCase.name).toEqual(testCase.expectedDb);
      expect(parsed.native.backend.triggers, testCase.name).toEqual(testCase.expectedTriggers);
      if (testCase.name === "live daemon without triggers.v1") {
        expect(parsed.native.backend.installedEligibility.triggers.backend).toBe("daemon");
        expect(parsed.native.backend.observedLiveOwnership.triggers.backend).toBe("node");
      }
    }
  });

  it("ASTRA2-14: reads file-backed users.json (2 users without NODETOOL_TOKENS -> sqlite; corrupt users.json -> unknown) through nodetool info --json", async () => {
    const root = await makeTempDir("info-astra2-14-users-");
    const isWin = process.platform === "win32";
    const exe = (name: string): string => (isWin ? `${name}.exe` : name);

    const daemonDir = join(root, "daemon-bin");
    await mkdir(join(daemonDir, "modules"), { recursive: true });
    const daemonBin = join(daemonDir, exe("nodetool-daemon"));
    const migrateBin = join(daemonDir, exe("nodetool-migrate"));
    await writeFile(daemonBin, "#!/bin/sh\n", { mode: 0o755 });
    await writeFile(migrateBin, "#!/bin/sh\n", { mode: 0o755 });
    if (!isWin) {
      await chmod(daemonBin, 0o755);
      await chmod(migrateBin, 0o755);
    }
    await writeFile(join(daemonDir, "modules", "descriptors.json"), "{}");
    await writeFile(join(daemonDir, "modules", "migrate.bin"), "bin");

    // 1. 2 users in users.json under HOME/.config/nodetool/users.json (or APPDATA on win32), NO NODETOOL_TOKENS -> sqlite.
    const multiHome = join(root, "multi-home");
    const multiConfigDir = isWin
      ? join(multiHome, "AppData", "Roaming", "nodetool")
      : join(multiHome, ".config", "nodetool");
    await mkdir(multiConfigDir, { recursive: true });
    await writeFile(
      join(multiConfigDir, "users.json"),
      JSON.stringify({
        version: "1.0",
        users: {
          alice: {
            id: "user_alice_11111111",
            username: "alice",
            role: "admin",
            tokenHash: "a".repeat(64),
            createdAt: "2026-01-01T00:00:00.000Z"
          },
          bob: {
            id: "user_bob_22222222",
            username: "bob",
            role: "user",
            tokenHash: "b".repeat(64),
            createdAt: "2026-01-02T00:00:00.000Z"
          }
        }
      }),
      "utf8"
    );

    const multiOut: string[] = [];
    await createProgram({
      env: {
        HOME: multiHome,
        USERPROFILE: multiHome,
        ...(isWin ? { APPDATA: join(multiHome, "AppData", "Roaming") } : undefined),
        DB_PATH: join(root, "absent-db", "nodetool.sqlite3"),
        NODETOOL_DAEMON_PATH: daemonBin,
        PATH: ""
      },
      stdout: (chunk) => multiOut.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const multiParsed = JSON.parse(multiOut.join("")) as InfoJsonOutput;
    expect(multiParsed.native.backend.database).toEqual({
      mode: "sqlite",
      reason: "multi_tenant_api_users"
    });
    expect(multiParsed.native.backend.secrets).toEqual({
      mode: "sqlite-encrypted",
      reason: "multi_tenant_api_users"
    });
    expect(multiParsed.native.backend.triggers).toEqual({
      mode: "node",
      reason: "daemon_database_inactive"
    });

    // 2. Corrupt users.json -> backend reports "unknown" (configured_users_unknown).
    const corruptUsersFile = join(root, "corrupt-users.json");
    await writeFile(corruptUsersFile, "{corrupt json", "utf8");
    const corruptOut: string[] = [];
    await createProgram({
      env: {
        HOME: join(root, "unused-home"),
        USERS_FILE: corruptUsersFile,
        DB_PATH: join(root, "absent-db", "nodetool.sqlite3"),
        NODETOOL_DAEMON_PATH: daemonBin,
        PATH: ""
      },
      stdout: (chunk) => corruptOut.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const corruptParsed = JSON.parse(corruptOut.join("")) as InfoJsonOutput;
    expect(corruptParsed.native.backend.database).toEqual({
      mode: "unknown",
      reason: "configured_users_unknown"
    });
    expect(corruptParsed.native.backend.secrets).toEqual({
      mode: "unknown",
      reason: "configured_users_unknown"
    });
    expect(corruptParsed.native.backend.triggers).toEqual({
      mode: "unknown",
      reason: "configured_users_unknown"
    });
  });

  it("F18: resolves nested installs and catches mismatched host-vs-platform package versions for both families", async () => {
    const platform = process.platform;
    const arch = process.arch;
    const isWin = platform === "win32";
    const exe = (name: string): string => (isWin ? `${name}.exe` : name);
    const targetKey = `${platform}-${arch}`;

    const root = await makeTempDir("info-f18-nested-");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "cli-consumer", private: true }));

    const daemonHost = join(root, "node_modules", "@nodetool-ai", "daemon-client");
    const daemonPlat = join(daemonHost, "node_modules", "@nodetool-ai", `daemon-${targetKey}`);
    await mkdir(join(daemonPlat, "bin", "modules"), { recursive: true });
    await writeFile(join(daemonHost, "package.json"), JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "3.1.0" }));
    await writeFile(join(daemonPlat, "package.json"), JSON.stringify({ name: `@nodetool-ai/daemon-${targetKey}`, version: "3.0.9" }));
    for (const bin of ["nodetool-daemon", "nodetool-scheduler", "nodetool-migrate", "nodetool-realtime", "nodetool-mcp-relay"]) {
      const p = join(daemonPlat, "bin", exe(bin));
      await writeFile(p, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(p, 0o755);
    }
    await writeFile(join(daemonPlat, "bin", "modules", "descriptors.json"), "{}");
    await writeFile(join(daemonPlat, "bin", "modules", "migrate.bin"), "bin");

    const featureDir = join(root, "packs", "node_modules", "@nodetool-ai", "cli-timeline");
    const runtimeHost = join(featureDir, "node_modules", "@nodetool-ai", "native-runtime");
    const runtimePlat = join(runtimeHost, "node_modules", "@nodetool-ai", `native-runtime-${targetKey}`);
    await mkdir(join(runtimeHost, "modules", "guest.assets"), { recursive: true });
    await mkdir(join(runtimePlat, "bin"), { recursive: true });
    await writeFile(join(featureDir, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli-timeline", version: "3.1.0" }));
    await writeFile(join(runtimeHost, "package.json"), JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "3.1.0" }));
    await writeFile(join(runtimeHost, "modules", "guest.js"), "export {};\n");
    await writeFile(
      join(runtimePlat, "package.json"),
      JSON.stringify({ name: `@nodetool-ai/native-runtime-${targetKey}`, version: "3.0.9", protocolVersion: 2 })
    );
    for (const bin of ["nodetool-graph-runner", "timeline-document-service"]) {
      const p = join(runtimePlat, "bin", exe(bin));
      await writeFile(p, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(p, 0o755);
    }

    const out: string[] = [];
    await createProgram({
      env: { HOME: root, PATH: "" },
      stdout: (chunk) => out.push(chunk),
      nativeDiagnostics: {
        resolveFrom: join(root, "package.json"),
        additionalResolveFrom: [join(featureDir, "package.json")],
        liveDaemon: { state: "not-running" }
      }
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const parsed = JSON.parse(out.join("")) as InfoJsonOutput;
    expect(parsed.native.services["nodetool-daemon"]).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
    if (!(platform === "linux" && arch === "arm64")) {
      expect(parsed.native.services["timeline-document-service"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
      expect(parsed.native.services["nodetool-graph-runner"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
    }
  });

  it("F8: never leaks secrets, found/not_executable/invalid env override paths, or inspectDaemon Error.message", async () => {
    const root = await makeTempDir("nodetool-info-redact-");
    const secretNodeDir = join(root, "SECRET_FOUND_NODE_DIR");
    await mkdir(secretNodeDir, { recursive: true });
    const secretFoundNode = join(secretNodeDir, process.platform === "win32" ? "node.exe" : "node");
    await writeFile(secretFoundNode, "#!/bin/sh\n", { mode: 0o755 });
    if (process.platform !== "win32") await chmod(secretFoundNode, 0o755);

    const secretMaster = "MASTER_SECRET_0123456789abcdef0123456789abcdef";
    const secretOpenAi = "sk-proj-OPENAI_SECRET_DO_NOT_LEAK_99999";
    const secretAnthropic = "sk-ant-ANTHROPIC_SECRET_DO_NOT_LEAK_88888";
    const secretSidecar = "SIDECAR_TOKEN_DO_NOT_LEAK_0123456789abcdef";
    const secretDaemonPath = "/nonexistent/SECRET_DAEMON_OVERRIDE_PATH/nodetool-daemon";
    const secretPgPassword = "PG_PASSWORD_DO_NOT_LEAK_77777";
    const env: NodeJS.ProcessEnv = {
      HOME: root,
      XDG_DATA_HOME: join(root, "xdg"),
      APPDATA: join(root, "xdg"),
      PATH: "",
      SECRETS_MASTER_KEY: secretMaster,
      OPENAI_API_KEY: secretOpenAi,
      ANTHROPIC_API_KEY: secretAnthropic,
      NODETOOL_SIDECAR_TOKEN: secretSidecar,
      NODETOOL_DAEMON_PATH: secretDaemonPath,
      NODETOOL_NODE: secretFoundNode,
      DATABASE_URL: `postgres://admin:${secretPgPassword}@db.internal:5432/nodetool`
    };

    const jsonOut: string[] = [];
    await createProgram({
      env,
      stdout: (chunk) => jsonOut.push(chunk),
      nativeDiagnostics: {
        inspectDaemon: async () => {
          throw new Error("CANARY_INSPECT_EXCEPTION_SECRET_DO_NOT_LEAK");
        }
      }
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const rawJson = jsonOut.join("");
    for (const secret of [
      secretMaster,
      secretOpenAi,
      secretAnthropic,
      secretSidecar,
      secretDaemonPath,
      "SECRET_FOUND_NODE_DIR",
      secretPgPassword,
      "CANARY_INSPECT_EXCEPTION_SECRET_DO_NOT_LEAK"
    ]) {
      expect(rawJson).not.toContain(secret);
    }

    const parsed = JSON.parse(rawJson) as InfoJsonOutput;
    expect(parsed.native.overridesSet).toEqual(["NODETOOL_DAEMON_PATH", "NODETOOL_NODE"]);
    expect(parsed.native.sidecarNode).toMatchObject({
      status: "found",
      source: "env",
      overrideVar: "NODETOOL_NODE",
      executable: "<env:NODETOOL_NODE>"
    });
    expect(parsed.native.backend.database).toEqual({
      mode: "postgres",
      reason: "postgres_configured"
    });
    expect(parsed.native.daemon.state).toBe("unreachable");
    expect(parsed.native.daemon.errorCode).toBe("inspection_error");
    expect(parsed.native.probes).toBeUndefined();

    const textOut: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await createProgram({
        env,
        stdout: (chunk) => textOut.push(chunk)
      }).parseAsync(["node", "nodetool", "info"]);
    } finally {
      logSpy.mockRestore();
    }
    const rawText = textOut.join("");
    expect(rawText).toContain("Native Services");
    expect(rawText).toContain("Overrides set: NODETOOL_DAEMON_PATH, NODETOOL_NODE");
    expect(rawText).toContain("<env:NODETOOL_NODE>");
    for (const secret of [
      secretMaster,
      secretOpenAi,
      secretAnthropic,
      secretSidecar,
      secretDaemonPath,
      "SECRET_FOUND_NODE_DIR"
    ]) {
      expect(rawText).not.toContain(secret);
    }
  });

  it("ASTRA2-16: never invokes mkdir/mkdirSync for missing or vanishing data dirs via non-creating DaemonClient.connect({ start: false })", async () => {
    const root = await makeTempDir("nodetool-info-astra2-16-");
    const absentDataDir = join(root, "never-create-this-dir", "nested");
    const mkdirSyncSpy = vi.spyOn(fs, "mkdirSync");
    const mkdirCallbackSpy = vi.spyOn(fs, "mkdir");
    const mkdirPromiseSpy = vi.spyOn(fsPromises, "mkdir");
    const origConnect = DaemonClient.connect.bind(DaemonClient);
    const connectSpy = vi.spyOn(DaemonClient, "connect");

    const out1: string[] = [];
    await createProgram({
      env: {
        HOME: root,
        DB_PATH: join(absentDataDir, "nodetool.sqlite3"),
        NODETOOL_DAEMON: "1",
        PATH: ""
      },
      stdout: (chunk) => out1.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ start: false }));
    expect(mkdirSyncSpy).not.toHaveBeenCalled();
    expect(mkdirCallbackSpy).not.toHaveBeenCalled();
    expect(mkdirPromiseSpy).not.toHaveBeenCalled();
    expect(existsSync(join(root, "never-create-this-dir"))).toBe(false);
    expect(await readdir(root)).toEqual([]);
    const parsed1 = JSON.parse(out1.join("")) as InfoJsonOutput;
    expect(parsed1.native.daemon.state).toBe("not-running");
    expect(parsed1.native.daemon.mismatch).toBe(false);

    // TOCTOU vanishing directory race: directory exists initially, then is removed right as connect({ start: false }) runs.
    const vanishingDir = join(root, "vanishing-data-dir");
    await mkdir(vanishingDir, { recursive: true });
    mkdirSyncSpy.mockClear();
    mkdirCallbackSpy.mockClear();
    mkdirPromiseSpy.mockClear();
    connectSpy.mockImplementationOnce(async (opts) => {
      expect(opts.start).toBe(false);
      await rm(vanishingDir, { recursive: true, force: true });
      return origConnect(opts);
    });

    const out2: string[] = [];
    await createProgram({
      env: {
        HOME: root,
        DB_PATH: join(vanishingDir, "nodetool.sqlite3"),
        NODETOOL_DAEMON: "1",
        PATH: ""
      },
      stdout: (chunk) => out2.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    expect(mkdirSyncSpy).not.toHaveBeenCalled();
    expect(mkdirCallbackSpy).not.toHaveBeenCalled();
    expect(mkdirPromiseSpy).not.toHaveBeenCalled();
    expect(existsSync(vanishingDir)).toBe(false);
    expect(await readdir(root)).toEqual([]);
    const parsed2 = JSON.parse(out2.join("")) as InfoJsonOutput;
    expect(parsed2.native.daemon.state).toBe("not-running");

    // Kernel-enforced non-creating check on POSIX (non-root): inside a 0o555 read-only parent,
    // any mkdir attempt would fail with EACCES -> "unreachable", while createDir: false returns "not-running".
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      const readOnlyParent = join(root, "readonly-parent");
      await mkdir(readOnlyParent, { recursive: true });
      await chmod(readOnlyParent, 0o555);
      try {
        const out3: string[] = [];
        await createProgram({
          env: {
            HOME: root,
            DB_PATH: join(readOnlyParent, "cannot-create", "nodetool.sqlite3"),
            NODETOOL_DAEMON: "1",
            PATH: ""
          },
          stdout: (chunk) => out3.push(chunk)
        }).parseAsync(["node", "nodetool", "info", "--json"]);
        const parsed3 = JSON.parse(out3.join("")) as InfoJsonOutput;
        expect(parsed3.native.daemon.state).toBe("not-running");
        expect(existsSync(join(readOnlyParent, "cannot-create"))).toBe(false);
      } finally {
        await chmod(readOnlyParent, 0o755);
      }
    }
  });

  it("ASTRA2-15: live daemon never leaks DB_PATH, NODETOOL_DATA_DIR, unvalidated live version, or unknown capabilities in JSON or text output, and never retires an older daemon", async () => {
    if (process.platform === "win32") {
      return;
    }
    const root = await makeTempDir("nodetool-info-live-canary-");
    const canaryDbDir = join(root, "CANARY_INFO_DB_DIR_9911");
    const canaryDataDir = join(root, "CANARY_INFO_DATA_DIR_8822");
    const dbPath = join(canaryDbDir, "CANARY_INFO_DB_FILE_7733.sqlite3");
    await mkdir(canaryDbDir, { recursive: true });
    await writeFile(dbPath, "", "utf8");

    const endpoint = await endpointFor(canaryDbDir, "CANARY_INFO_DB_FILE_7733.sqlite3");
    await mkdir(endpoint.socketDir, { recursive: true, mode: 0o700 });
    await unlink(endpoint.socket).catch(() => undefined);

    const limits = {
      maxPayloadBytes: 1024 * 1024,
      maxRequests: 16,
      maxInboundBytes: 2 * 1024 * 1024,
      maxOutboundBytes: 2 * 1024 * 1024,
      eventQueue: 64
    };
    let sawRetire = false;
    let sawWriteRequest = false;
    let liveVersionToSend = "0.0.1";
    let extraCaps: string[] = [];

    const server: Server = createServer((socket) => {
      const decoder = new FrameDecoder();
      let welcomed = false;
      const encode = (type: FrameType, header: Record<string, unknown>) =>
        encodeFrame({ type, header, payload: new Uint8Array() }, boundsAfterWelcome(limits.maxPayloadBytes));
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.feed(chunk)) {
          if (frame.type === FrameType.retire) {
            sawRetire = true;
            socket.end();
            return;
          }
          if (!welcomed && frame.type === FrameType.hello) {
            welcomed = true;
            decoder.setBounds(boundsAfterWelcome(limits.maxPayloadBytes));
            socket.write(
              encode(FrameType.welcome, {
                protocol: WIRE_VERSION,
                daemon: { version: liveVersionToSend, pid: process.pid, instanceId: "c".repeat(32) },
                database: endpoint.database,
                dataDir: endpoint.dbDir,
                session: 1,
                schemaVersion: "CANARY_SCHEMA_VERSION_DO_NOT_LEAK",
                capabilities: [DaemonCapability.sql, ...extraCaps],
                grants: { trusted: true },
                limits,
                idleTimeoutMs: 30_000
              })
            );
            continue;
          }
          if (frame.type === FrameType.request) {
            const method = String(frame.header.method ?? "");
            if (method !== "secrets.list") {
              sawWriteRequest = true;
            }
          }
          if (frame.type === FrameType.goodbye) {
            socket.end();
          }
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint.socket, () => resolve());
    });

    try {
      // 1. Valid strict SemVer live daemon ("0.0.1") with canaries in DB_PATH, NODETOOL_DATA_DIR, and unknown capability.
      extraCaps = ["custom.CANARY_INFO_CAP_5555.v1"];
      const env: NodeJS.ProcessEnv = {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DATA_DIR: canaryDataDir,
        NODETOOL_DAEMON: "1",
        PATH: ""
      };
      const outJson1: string[] = [];
      await createProgram({
        env,
        stdout: (chunk) => outJson1.push(chunk)
      }).parseAsync(["node", "nodetool", "info", "--json"]);

      expect(sawRetire).toBe(false);
      expect(sawWriteRequest).toBe(false);
      const rawJson1 = outJson1.join("");
      for (const canary of [
        "CANARY_INFO_DB_DIR_9911",
        "CANARY_INFO_DATA_DIR_8822",
        "CANARY_INFO_DB_FILE_7733",
        "CANARY_INFO_CAP_5555",
        "CANARY_SCHEMA_VERSION_DO_NOT_LEAK"
      ]) {
        expect(rawJson1).not.toContain(canary);
      }

      const parsed1 = JSON.parse(rawJson1) as InfoJsonOutput;
      expect(parsed1.secrets_store).toBe("<env:DB_PATH>");
      expect(parsed1.native.daemon.state).toBe("running");
      expect(parsed1.native.daemon.running).toEqual({
        pid: process.pid,
        protocolVersion: WIRE_VERSION,
        version: "0.0.1",
        capabilities: [DaemonCapability.sql],
        databaseMatchesTarget: true,
        dataDirMatchesTarget: true
      });
      expect(Object.keys(parsed1.native.daemon.running ?? {}).sort()).toEqual([
        "capabilities",
        "dataDirMatchesTarget",
        "databaseMatchesTarget",
        "pid",
        "protocolVersion",
        "version"
      ]);
      expect(parsed1.native.backend.observedLiveOwnership.triggers).toEqual({
        backend: "node",
        observed: true,
        reason: "live_daemon_missing_triggers_capability"
      });
      expect(parsed1.native.backend.triggers.mode).toBe("node");
      expect(parsed1.native.daemon.mismatch).toBe(true);
      expect(parsed1.native.daemon.mismatches.map((m) => m.kind)).toEqual(
        expect.arrayContaining(["version_skew", "missing_capability"])
      );

      // 2. Unvalidated raw live version string with canary -> emitted as version: null, zero canary in JSON or text output.
      liveVersionToSend = "0.2.1-CANARY_INFO_RAW_VERSION_6644";
      const outJson2: string[] = [];
      await createProgram({
        env,
        stdout: (chunk) => outJson2.push(chunk)
      }).parseAsync(["node", "nodetool", "info", "--json"]);
      const rawJson2 = outJson2.join("");
      const parsed2 = JSON.parse(rawJson2) as InfoJsonOutput;
      expect(parsed2.native.daemon.running?.version).toBeNull();

      const outText: string[] = [];
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        await createProgram({
          env,
          stdout: (chunk) => outText.push(chunk)
        }).parseAsync(["node", "nodetool", "info"]);
      } finally {
        logSpy.mockRestore();
      }
      const rawText = outText.join("");
      expect(rawText).toContain("Native Services");
      expect(rawText).toContain("version unknown");

      for (const output of [rawJson2, rawText]) {
        for (const canary of [
          "CANARY_INFO_DB_DIR_9911",
          "CANARY_INFO_DATA_DIR_8822",
          "CANARY_INFO_DB_FILE_7733",
          "CANARY_INFO_RAW_VERSION_6644",
          "CANARY_INFO_CAP_5555",
          "CANARY_SCHEMA_VERSION_DO_NOT_LEAK"
        ]) {
          expect(output).not.toContain(canary);
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await unlink(endpoint.socket).catch(() => undefined);
    }
  });

  it("OPUS-5: falls back to read-only SQLite stored keys when daemon is not-running and leaks zero secret values", async () => {
    const root = await makeTempDir("nodetool-info-opus5-");
    const dbDir = join(root, "data");
    await mkdir(dbDir, { recursive: true });
    const dbPath = join(dbDir, "nodetool.sqlite3");

    const masterKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const openAiSecret = "sk-proj-CANARY_OPUS5_OPENAI_SECRET_VALUE_9911";
    const anthropicSecret = "sk-ant-CANARY_OPUS5_ANTHROPIC_SECRET_VALUE_8822";
    const encryptedOpenAi = encrypt(masterKey, "1", openAiSecret);
    const encryptedAnthropic = encrypt(masterKey, "1", anthropicSecret);

    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE nodetool_secrets (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          key TEXT NOT NULL,
          encrypted_value TEXT NOT NULL
        );
      `);
      const insert = db.prepare(
        "INSERT INTO nodetool_secrets (id, user_id, key, encrypted_value) VALUES (?, ?, ?, ?)"
      );
      insert.run("s1", "1", "OPENAI_API_KEY", encryptedOpenAi);
      insert.run("s2", "1", "ANTHROPIC_API_KEY", encryptedAnthropic);
    } finally {
      db.close();
    }

    // 1. Daemon mode enabled (NODETOOL_DAEMON=1), idle / not-running, WITH SECRETS_MASTER_KEY:
    //    must fall back to read-only SQLite and report stored providers as set without leaking values.
    const outWithKey: string[] = [];
    await createProgram({
      env: {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DAEMON: "1",
        SECRETS_MASTER_KEY: masterKey,
        PATH: ""
      },
      stdout: (chunk) => outWithKey.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const rawWithKey = outWithKey.join("");
    for (const secret of [masterKey, openAiSecret, anthropicSecret, encryptedOpenAi, encryptedAnthropic]) {
      expect(rawWithKey).not.toContain(secret);
    }
    const parsedWithKey = JSON.parse(rawWithKey) as InfoJsonOutput;
    expect(parsedWithKey.native.daemon.state).toBe("not-running");
    expect(parsedWithKey.providers.find((p) => p.id === "openai")?.status).toBe("set (stored)");
    expect(parsedWithKey.providers.find((p) => p.id === "anthropic")?.status).toBe("set (stored)");
    expect(parsedWithKey.providers.find((p) => p.id === "groq")?.status).toBe("not set");

    // 2. Daemon mode enabled, idle / not-running, WITHOUT SECRETS_MASTER_KEY in shell env:
    //    key names in nodetool_secrets are still reported as set without leaking ciphertext.
    const outWithoutKey: string[] = [];
    await createProgram({
      env: {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DAEMON: "1",
        PATH: ""
      },
      stdout: (chunk) => outWithoutKey.push(chunk)
    }).parseAsync(["node", "nodetool", "info", "--json"]);

    const rawWithoutKey = outWithoutKey.join("");
    for (const secret of [openAiSecret, anthropicSecret, encryptedOpenAi, encryptedAnthropic]) {
      expect(rawWithoutKey).not.toContain(secret);
    }
    const parsedWithoutKey = JSON.parse(rawWithoutKey) as InfoJsonOutput;
    expect(parsedWithoutKey.native.daemon.state).toBe("not-running");
    expect(parsedWithoutKey.providers.find((p) => p.id === "openai")?.status).toBe("set (stored)");
    expect(parsedWithoutKey.providers.find((p) => p.id === "anthropic")?.status).toBe("set (stored)");
  });

  it("OPUS-3: stays non-throwing and reports invalid NODETOOL_DAEMON_PATH diagnostics in nodetool info --json", async () => {
    const root = await makeTempDir("nodetool-info-opus3-invalid-");
    const dbPath = join(root, "absent-data", "nodetool.sqlite3");
    const nonexistentOverride = join(root, "CANARY_OPUS3_INFO_NONEXISTENT_DIR", "nodetool-daemon");
    const nonExecOverride = join(root, "CANARY_OPUS3_INFO_NONEXEC_DIR", "nodetool-daemon");
    await mkdir(join(root, "CANARY_OPUS3_INFO_NONEXEC_DIR"), { recursive: true });
    await writeFile(nonExecOverride, "#!/bin/sh\n", { mode: 0o644 });
    if (process.platform !== "win32") {
      await chmod(nonExecOverride, 0o644);
    }

    const cases: Array<{
      readonly label: string;
      readonly overridePath: string;
      readonly expectedReason: "invalid_override" | "not_executable";
      readonly canary: string;
    }> = [
      {
        label: "nonexistent absolute override",
        overridePath: nonexistentOverride,
        expectedReason: "invalid_override",
        canary: "CANARY_OPUS3_INFO_NONEXISTENT_DIR"
      },
      {
        label: "relative override",
        overridePath: "./CANARY_OPUS3_INFO_REL_DAEMON",
        expectedReason: "invalid_override",
        canary: "CANARY_OPUS3_INFO_REL_DAEMON"
      }
    ];
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      cases.push({
        label: "non-executable file override",
        overridePath: nonExecOverride,
        expectedReason: "not_executable",
        canary: "CANARY_OPUS3_INFO_NONEXEC_DIR"
      });
    }

    for (const testCase of cases) {
      const env: NodeJS.ProcessEnv = {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DAEMON_PATH: testCase.overridePath,
        PATH: ""
      };
      // Confirm OPUS-3 fail-closed is active on runtime backend selection for this exact env.
      expect(() => usesDaemonLocalSecretStore(env, "1"), testCase.label).toThrow(DaemonError);

      // `nodetool info --json` must NOT throw and must report the invalid status, reason, and remediation.
      const stdout: string[] = [];
      await createProgram({
        env,
        stdout: (chunk) => stdout.push(chunk)
      }).parseAsync(["node", "nodetool", "info", "--json"]);

      const raw = stdout.join("");
      expect(raw, testCase.label).not.toContain(testCase.canary);
      const parsed = JSON.parse(raw) as InfoJsonOutput;
      expect(parsed.native.overridesSet, testCase.label).toContain("NODETOOL_DAEMON_PATH");
      expect(parsed.native.services["nodetool-daemon"], testCase.label).toMatchObject({
        status: "invalid",
        source: "env",
        overrideVar: "NODETOOL_DAEMON_PATH",
        reason: testCase.expectedReason
      });
      expect(
        parsed.native.remediation.find((item) => item.subject === "nodetool-daemon"),
        testCase.label
      ).toMatchObject({
        subject: "nodetool-daemon",
        reason: testCase.expectedReason
      });
    }
  });
});
