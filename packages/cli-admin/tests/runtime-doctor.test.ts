/**
 * PR5 + F8/F9/F18 + ASTRA2-14/15/16 tests for `nodetool runtime doctor --json`
 * and opt-in bounded `--probe` in `packages/cli-admin/src/commands/runtime.ts`.
 */
import fs, { existsSync } from "node:fs";
import fsPromises, { chmod, mkdir, mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boundsAfterWelcome,
  DaemonCapability,
  DaemonClient,
  encodeFrame,
  endpointFor,
  FrameDecoder,
  FrameType,
  SHIPPED_DAEMON_VERSION,
  WIRE_VERSION
} from "@nodetool-ai/daemon-client";
import { SERVICE_IDS } from "@nodetool-ai/native-services/catalog";
import type { NativeDiagnosticsReport } from "@nodetool-ai/native-services/diagnostics";
import type { OneShotProcessOptions, OneShotProcessResult } from "@nodetool-ai/native-services/process";
import {
  registerRuntimeCommands,
  type RegisterRuntimeCommandOptions
} from "../src/commands/runtime.js";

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

async function runDoctor(
  args: readonly string[],
  options: RegisterRuntimeCommandOptions = {}
): Promise<string> {
  const program = new Command().exitOverride();
  program.configureOutput({ writeOut: () => undefined, writeErr: () => undefined });
  registerRuntimeCommands(program, options);
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  await program.parseAsync(["node", "nodetool", ...args]);
  return lines.join("\n");
}

describe("nodetool runtime doctor", () => {
  it("prints the shared versioned diagnostics JSON without running probes by default and leaks zero secrets or override paths", async () => {
    let probeCalled = false;
    const secretNodePath = "/canary-doctor-nonexec-node/node";
    const raw = await runDoctor(["runtime", "doctor", "--json"], {
      env: {
        HOME: "/home/tester",
        NODETOOL_HOST: "cli",
        SECRETS_MASTER_KEY: "DOCTOR_SECRET_MASTER_0123456789abcdef0123456789",
        OPENAI_API_KEY: "sk-DOCTOR_SECRET_OPENAI_KEY",
        ANTHROPIC_API_KEY: "sk-ant-DOCTOR_SECRET_ANTHROPIC_KEY",
        NODETOOL_SIDECAR_TOKEN: "DOCTOR_SIDECAR_SECRET_TOKEN_0123456789abcdef",
        NODETOOL_DAEMON_PATH: "/nonexistent/DOCTOR_SECRET_DAEMON_OVERRIDE",
        NODETOOL_NODE: secretNodePath
      },
      doctorDiagnostics: {
        platform: "linux",
        arch: "arm64",
        libc: "glibc",
        execPath: "/usr/bin/node",
        versions: { node: "22.14.0" },
        liveDaemon: { state: "not-running" },
        resolvePackageDir: () => null,
        isFile: (p) => p === "/usr/bin/node" || p === secretNodePath,
        isDirectory: (p) => p === "/usr/bin" || p === "/canary-doctor-nonexec-node",
        isExecutable: (p) => p === "/usr/bin/node",
        probeRunner: async () => {
          probeCalled = true;
          throw new Error("default doctor must never invoke probeRunner");
        }
      }
    });

    expect(probeCalled).toBe(false);
    for (const secret of [
      "DOCTOR_SECRET_MASTER_0123456789abcdef0123456789",
      "sk-DOCTOR_SECRET_OPENAI_KEY",
      "sk-ant-DOCTOR_SECRET_ANTHROPIC_KEY",
      "DOCTOR_SIDECAR_SECRET_TOKEN_0123456789abcdef",
      "DOCTOR_SECRET_DAEMON_OVERRIDE",
      "canary-doctor-nonexec-node"
    ]) {
      expect(raw).not.toContain(secret);
    }

    const report = JSON.parse(raw) as NativeDiagnosticsReport;
    expect(report.schemaVersion).toBe(1);
    expect(report.target).toEqual({
      platform: "linux",
      arch: "arm64",
      key: "linux-arm64",
      libc: "glibc"
    });
    expect(Object.keys(report.services)).toEqual([...SERVICE_IDS]);
    expect(report.overridesSet).toEqual(["NODETOOL_DAEMON_PATH", "NODETOOL_NODE"]);
    expect(report.services["nodetool-daemon"]).toMatchObject({
      status: "invalid",
      source: "env",
      overrideVar: "NODETOOL_DAEMON_PATH",
      reason: "invalid_override"
    });
    expect(report.sidecarNode).toMatchObject({
      status: "invalid",
      source: "env",
      overrideVar: "NODETOOL_NODE",
      reason: "not_executable"
    });
    expect(report.services["nodetool-graph-runner"]).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
    expect(report.probes).toBeUndefined();
  });

  it("F8: runs opt-in bounded --probe against private paths with clean env and drops all secret-bearing stdout/stderr and Error.message", async () => {
    const calls: OneShotProcessOptions[] = [];
    const secretEnvNode = "/canary-secret-doctor-node-dir/node";
    const fakeRunner = async (opts: OneShotProcessOptions): Promise<OneShotProcessResult> => {
      calls.push(opts);
      return {
        spawned: true,
        exitCode: 0,
        signal: null,
        stdout:
          opts.binary === secretEnvNode
            ? "v22.14.0\nANTHROPIC_API_KEY=sk-ant-CANARY_PROBE_STDOUT_SECRET\nAuthorization: Basic CANARY_BASIC_PROBE\n"
            : '{"port":55555,"token":"CANARY_DOC_TOKEN","access_token":"CANARY_ACCESS_TOKEN"}\n',
        stderr: "https://u:p@host/api?token=CANARY_STDERR_QUERY_TOKEN\n",
        stdoutTruncated: false,
        stderrTruncated: false,
        terminationReason: "none",
        timedOut: false,
        aborted: false,
        cancelled: false,
        pipeCloseTimedOut: false
      };
    };

    const raw = await runDoctor(["runtime", "doctor", "--json", "--probe", "--probe-timeout", "1500"], {
      env: {
        HOME: "/home/tester",
        PATH: "/usr/bin",
        NODETOOL_NODE: secretEnvNode,
        SECRETS_MASTER_KEY: "must-not-enter-probe-env",
        OPENAI_API_KEY: "sk-must-not-enter-probe-env",
        NODETOOL_SIDECAR_TOKEN: "sidecar-must-not-enter-probe-env"
      },
      doctorDiagnostics: {
        platform: "linux",
        arch: "x64",
        libc: "glibc",
        execPath: "/usr/bin/node",
        versions: { node: "22.14.0" },
        liveDaemon: { state: "not-running" },
        resolvePackageDir: () => null,
        isFile: (p) => p === secretEnvNode || p === "/usr/bin/node",
        isDirectory: () => false,
        isExecutable: (p) => p === secretEnvNode || p === "/usr/bin/node",
        probeRunner: fakeRunner
      }
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.binary).toBe(secretEnvNode);
    expect(calls[0]?.args).toEqual(["--version"]);
    expect(calls[0]?.timeoutMs).toBe(1500);
    expect(calls[0]?.env).toEqual({ HOME: "/home/tester", PATH: "/usr/bin" });

    for (const canary of [
      "canary-secret-doctor-node-dir",
      "CANARY_PROBE_STDOUT_SECRET",
      "CANARY_BASIC_PROBE",
      "CANARY_DOC_TOKEN",
      "CANARY_ACCESS_TOKEN",
      "CANARY_STDERR_QUERY_TOKEN"
    ]) {
      expect(raw).not.toContain(canary);
    }

    const report = JSON.parse(raw) as NativeDiagnosticsReport;
    expect(report.sidecarNode).toMatchObject({
      status: "found",
      source: "env",
      overrideVar: "NODETOOL_NODE",
      executable: "<env:NODETOOL_NODE>"
    });
    expect(report.probes?.["sidecar-node"]).toMatchObject({
      service: "sidecar-node",
      ok: true,
      exitCode: 0,
      timedOut: false,
      parsedVersion: "22.14.0",
      errorCode: null
    });

    const text = await runDoctor(["runtime", "doctor", "--probe"], {
      env: { HOME: "/home/tester", PATH: "/usr/bin", NODETOOL_NODE: secretEnvNode },
      doctorDiagnostics: {
        platform: "linux",
        arch: "x64",
        libc: "glibc",
        execPath: "/usr/bin/node",
        versions: { node: "22.14.0" },
        liveDaemon: { state: "not-running" },
        resolvePackageDir: () => null,
        isFile: (p) => p === secretEnvNode,
        isDirectory: () => false,
        isExecutable: (p) => p === secretEnvNode,
        probeRunner: fakeRunner
      }
    });
    expect(text).toContain("Native Services");
    expect(text).toContain("<env:NODETOOL_NODE>");
    expect(text).toContain("Probes:");
    expect(text).toContain("v22.14.0");
    expect(text).not.toContain("canary-secret-doctor-node-dir");
    expect(text).not.toContain("CANARY_");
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
        env: { NODETOOL_DAEMON: "1" },
        diag: { apiUserIds: ["1", "alice"] },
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
              pid: 5678,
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
      const raw = await runDoctor(["runtime", "doctor", "--json"], {
        env: { HOME: "/home/tester", PATH: "", ...testCase.env },
        doctorDiagnostics: { ...baseDiag, ...testCase.diag }
      });
      expect(raw, testCase.name).not.toContain("CANARY_");
      const report = JSON.parse(raw) as NativeDiagnosticsReport;
      expect(report.backend.database, testCase.name).toEqual(testCase.expectedDb);
      expect(report.backend.triggers, testCase.name).toEqual(testCase.expectedTriggers);
      if (testCase.name === "live daemon without triggers.v1") {
        expect(report.backend.installedEligibility.triggers.backend).toBe("daemon");
        expect(report.backend.observedLiveOwnership.triggers.backend).toBe("node");
      }
    }
  });

  it("ASTRA2-14: reads file-backed users.json (2 users without NODETOOL_TOKENS -> sqlite; corrupt users.json -> unknown) through nodetool runtime doctor --json", async () => {
    const root = await makeTempDir("doctor-astra2-14-users-");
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

    // 1. 2 users in users.json, NO NODETOOL_TOKENS -> sqlite (multi_tenant_api_users).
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

    const multiRaw = await runDoctor(["runtime", "doctor", "--json"], {
      env: {
        HOME: multiHome,
        USERPROFILE: multiHome,
        ...(isWin ? { APPDATA: join(multiHome, "AppData", "Roaming") } : undefined),
        DB_PATH: join(root, "absent-db", "nodetool.sqlite3"),
        NODETOOL_DAEMON_PATH: daemonBin,
        PATH: ""
      }
    });
    const multiReport = JSON.parse(multiRaw) as NativeDiagnosticsReport;
    expect(multiReport.backend.database).toEqual({
      mode: "sqlite",
      reason: "multi_tenant_api_users"
    });
    expect(multiReport.backend.secrets).toEqual({
      mode: "sqlite-encrypted",
      reason: "multi_tenant_api_users"
    });
    expect(multiReport.backend.triggers).toEqual({
      mode: "node",
      reason: "daemon_database_inactive"
    });

    // 2. Corrupt users.json -> backend reports "unknown" (configured_users_unknown).
    const corruptUsersFile = join(root, "corrupt-users.json");
    await writeFile(corruptUsersFile, "{corrupt json", "utf8");
    const corruptRaw = await runDoctor(["runtime", "doctor", "--json"], {
      env: {
        HOME: join(root, "unused-home"),
        USERS_FILE: corruptUsersFile,
        DB_PATH: join(root, "absent-db", "nodetool.sqlite3"),
        NODETOOL_DAEMON_PATH: daemonBin,
        PATH: ""
      }
    });
    const corruptReport = JSON.parse(corruptRaw) as NativeDiagnosticsReport;
    expect(corruptReport.backend.database).toEqual({
      mode: "unknown",
      reason: "configured_users_unknown"
    });
    expect(corruptReport.backend.secrets).toEqual({
      mode: "unknown",
      reason: "configured_users_unknown"
    });
    expect(corruptReport.backend.triggers).toEqual({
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

    const root = await makeTempDir("doctor-f18-nested-");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "admin-consumer", private: true }));

    const daemonHost = join(root, "node_modules", "@nodetool-ai", "daemon-client");
    const daemonPlat = join(daemonHost, "node_modules", "@nodetool-ai", `daemon-${targetKey}`);
    await mkdir(join(daemonPlat, "bin", "modules"), { recursive: true });
    await writeFile(join(daemonHost, "package.json"), JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "4.0.0" }));
    await writeFile(join(daemonPlat, "package.json"), JSON.stringify({ name: `@nodetool-ai/daemon-${targetKey}`, version: "3.9.9" }));
    for (const bin of ["nodetool-daemon", "nodetool-scheduler", "nodetool-migrate", "nodetool-realtime", "nodetool-mcp-relay"]) {
      const p = join(daemonPlat, "bin", exe(bin));
      await writeFile(p, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(p, 0o755);
    }
    await writeFile(join(daemonPlat, "bin", "modules", "descriptors.json"), "{}");
    await writeFile(join(daemonPlat, "bin", "modules", "migrate.bin"), "bin");

    const featureDir = join(root, "packs", "node_modules", "@nodetool-ai", "cli-server");
    const runtimeHost = join(featureDir, "node_modules", "@nodetool-ai", "native-runtime");
    const runtimePlat = join(runtimeHost, "node_modules", "@nodetool-ai", `native-runtime-${targetKey}`);
    await mkdir(join(runtimeHost, "modules", "guest.assets"), { recursive: true });
    await mkdir(join(runtimePlat, "bin"), { recursive: true });
    await writeFile(join(featureDir, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli-server", version: "4.0.0" }));
    await writeFile(join(runtimeHost, "package.json"), JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "4.0.0" }));
    await writeFile(join(runtimeHost, "modules", "guest.js"), "export {};\n");
    await writeFile(
      join(runtimePlat, "package.json"),
      JSON.stringify({ name: `@nodetool-ai/native-runtime-${targetKey}`, version: "3.9.9", protocolVersion: 2 })
    );
    for (const bin of ["nodetool-graph-runner", "timeline-document-service"]) {
      const p = join(runtimePlat, "bin", exe(bin));
      await writeFile(p, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(p, 0o755);
    }

    const raw = await runDoctor(["runtime", "doctor", "--json"], {
      env: { HOME: root, PATH: "" },
      doctorDiagnostics: {
        resolveFrom: join(root, "package.json"),
        additionalResolveFrom: [join(featureDir, "package.json")],
        liveDaemon: { state: "not-running" }
      }
    });

    const report = JSON.parse(raw) as NativeDiagnosticsReport;
    expect(report.services["nodetool-daemon"]).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
    if (!(platform === "linux" && arch === "arm64")) {
      expect(report.services["timeline-document-service"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
      expect(report.services["nodetool-graph-runner"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
    }
  });

  it("executes a real bounded --probe against Node and rejects invalid --probe-timeout values", async () => {
    const raw = await runDoctor(["runtime", "doctor", "--json", "--probe", "--probe-timeout", "3000"], {
      env: { PATH: process.env["PATH"] ?? "", NODETOOL_DAEMON: "0" },
      doctorDiagnostics: {
        execPath: process.execPath,
        liveDaemon: { state: "skipped", errorCode: "disabled_by_env" },
        resolvePackageDir: () => null,
        isFile: (p) => p === process.execPath,
        isDirectory: () => false,
        isExecutable: (p) => p === process.execPath
      }
    });
    const report = JSON.parse(raw) as NativeDiagnosticsReport;
    expect(report.probes?.["sidecar-node"]).toMatchObject({
      service: "sidecar-node",
      ok: true,
      exitCode: 0,
      timedOut: false,
      errorCode: null
    });
    expect(report.probes?.["sidecar-node"]?.parsedVersion).toMatch(/^\d+\.\d+\.\d+/);

    for (const bad of ["0", "-5", "999999", "abc"]) {
      await expect(
        runDoctor(["runtime", "doctor", "--probe", "--probe-timeout", bad])
      ).rejects.toThrow(/milliseconds/i);
    }
  });

  it("ASTRA2-16: never invokes mkdir/mkdirSync for missing or vanishing data dirs via non-creating DaemonClient.connect({ start: false })", async () => {
    const root = await makeTempDir("nodetool-doctor-astra2-16-");
    const absentDir = join(root, "absent-db-dir", "nested");
    const mkdirSyncSpy = vi.spyOn(fs, "mkdirSync");
    const mkdirCallbackSpy = vi.spyOn(fs, "mkdir");
    const mkdirPromiseSpy = vi.spyOn(fsPromises, "mkdir");
    const origConnect = DaemonClient.connect.bind(DaemonClient);
    const connectSpy = vi.spyOn(DaemonClient, "connect");

    const raw1 = await runDoctor(["runtime", "doctor", "--json"], {
      env: {
        HOME: root,
        DB_PATH: join(absentDir, "nodetool.sqlite3"),
        NODETOOL_DAEMON: "1",
        PATH: ""
      }
    });

    expect(connectSpy).toHaveBeenCalledWith(expect.objectContaining({ start: false }));
    expect(mkdirSyncSpy).not.toHaveBeenCalled();
    expect(mkdirCallbackSpy).not.toHaveBeenCalled();
    expect(mkdirPromiseSpy).not.toHaveBeenCalled();
    expect(existsSync(join(root, "absent-db-dir"))).toBe(false);
    expect(await readdir(root)).toEqual([]);
    const parsed1 = JSON.parse(raw1) as NativeDiagnosticsReport;
    expect(parsed1.daemon.state).toBe("not-running");

    // TOCTOU vanishing directory race: directory exists initially, then disappears right as connect({ start: false }) runs.
    const vanishingDir = join(root, "vanishing-doctor-dir");
    await mkdir(vanishingDir, { recursive: true });
    mkdirSyncSpy.mockClear();
    mkdirCallbackSpy.mockClear();
    mkdirPromiseSpy.mockClear();
    connectSpy.mockImplementationOnce(async (opts) => {
      expect(opts.start).toBe(false);
      await rm(vanishingDir, { recursive: true, force: true });
      return origConnect(opts);
    });

    const raw2 = await runDoctor(["runtime", "doctor", "--json"], {
      env: {
        HOME: root,
        DB_PATH: join(vanishingDir, "nodetool.sqlite3"),
        NODETOOL_DAEMON: "1",
        PATH: ""
      }
    });

    expect(mkdirSyncSpy).not.toHaveBeenCalled();
    expect(mkdirCallbackSpy).not.toHaveBeenCalled();
    expect(mkdirPromiseSpy).not.toHaveBeenCalled();
    expect(existsSync(vanishingDir)).toBe(false);
    expect(await readdir(root)).toEqual([]);
    const parsed2 = JSON.parse(raw2) as NativeDiagnosticsReport;
    expect(parsed2.daemon.state).toBe("not-running");

    // Kernel-enforced non-creating check on POSIX (non-root): inside a 0o555 read-only parent,
    // any mkdir attempt would fail with EACCES -> "unreachable", while createDir: false returns "not-running".
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      const readOnlyParent = join(root, "readonly-parent");
      await mkdir(readOnlyParent, { recursive: true });
      await chmod(readOnlyParent, 0o555);
      try {
        const raw3 = await runDoctor(["runtime", "doctor", "--json"], {
          env: {
            HOME: root,
            DB_PATH: join(readOnlyParent, "cannot-create", "nodetool.sqlite3"),
            NODETOOL_DAEMON: "1",
            PATH: ""
          }
        });
        const parsed3 = JSON.parse(raw3) as NativeDiagnosticsReport;
        expect(parsed3.daemon.state).toBe("not-running");
        expect(existsSync(join(readOnlyParent, "cannot-create"))).toBe(false);
      } finally {
        await chmod(readOnlyParent, 0o755);
      }
    }
  });

  it("ASTRA2-15: live daemon never leaks DB_PATH, NODETOOL_DATA_DIR, unvalidated live version, unknown capabilities, or incompatible goodbye Error.message", async () => {
    if (process.platform === "win32") {
      return;
    }

    const root = await makeTempDir("nodetool-doctor-live-canary-");
    const canaryDbDir = join(root, "CANARY_DOCTOR_DB_DIR_9911");
    const canaryDataDir = join(root, "CANARY_DOCTOR_DATA_DIR_8822");
    const dbPath = join(canaryDbDir, "CANARY_DOCTOR_DB_FILE_7733.sqlite3");
    await mkdir(canaryDbDir, { recursive: true });
    await writeFile(dbPath, "", "utf8");

    const endpoint = await endpointFor(canaryDbDir, "CANARY_DOCTOR_DB_FILE_7733.sqlite3");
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
    let liveVersionToSend = "0.0.1";
    const extraCaps = ["custom.CANARY_DOCTOR_CAP_5555.v1"];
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
                daemon: { version: liveVersionToSend, pid: process.pid, instanceId: "d".repeat(32) },
                database: endpoint.database,
                dataDir: endpoint.dbDir,
                session: 1,
                schemaVersion: "CANARY_DOCTOR_SCHEMA_DO_NOT_LEAK",
                capabilities: [DaemonCapability.sql, DaemonCapability.secrets, ...extraCaps],
                grants: { trusted: true },
                limits,
                idleTimeoutMs: 30_000
              })
            );
            continue;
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
      const env: NodeJS.ProcessEnv = {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DATA_DIR: canaryDataDir,
        NODETOOL_DAEMON: "1",
        PATH: ""
      };
      const raw1 = await runDoctor(["runtime", "doctor", "--json"], { env });
      expect(sawRetire).toBe(false);
      for (const canary of [
        "CANARY_DOCTOR_DB_DIR_9911",
        "CANARY_DOCTOR_DATA_DIR_8822",
        "CANARY_DOCTOR_DB_FILE_7733",
        "CANARY_DOCTOR_CAP_5555",
        "CANARY_DOCTOR_SCHEMA_DO_NOT_LEAK"
      ]) {
        expect(raw1).not.toContain(canary);
      }

      const parsed1 = JSON.parse(raw1) as NativeDiagnosticsReport;
      expect(parsed1.daemon).toMatchObject({
        state: "running",
        expectedProtocol: WIRE_VERSION,
        expectedVersion: SHIPPED_DAEMON_VERSION,
        mismatch: true
      });
      expect(parsed1.daemon.running).toEqual({
        pid: process.pid,
        protocolVersion: WIRE_VERSION,
        version: "0.0.1",
        capabilities: [DaemonCapability.secrets, DaemonCapability.sql],
        databaseMatchesTarget: true,
        dataDirMatchesTarget: true
      });
      expect(Object.keys(parsed1.daemon.running ?? {}).sort()).toEqual([
        "capabilities",
        "dataDirMatchesTarget",
        "databaseMatchesTarget",
        "pid",
        "protocolVersion",
        "version"
      ]);
      expect(parsed1.daemon.mismatches.map((m) => m.kind)).toContain("version_skew");
      expect(parsed1.backend.observedLiveOwnership.triggers).toEqual({
        backend: "node",
        observed: true,
        reason: "live_daemon_missing_triggers_capability"
      });
      expect(parsed1.backend.triggers.mode).toBe("node");

      // Unvalidated raw live version string with canary -> emitted as version: null, zero canary in JSON or text output.
      liveVersionToSend = "0.2.1-CANARY_DOCTOR_RAW_VERSION_6644";
      const raw2 = await runDoctor(["runtime", "doctor", "--json"], { env });
      const parsed2 = JSON.parse(raw2) as NativeDiagnosticsReport;
      expect(parsed2.daemon.running?.version).toBeNull();

      const textOut = await runDoctor(["runtime", "doctor"], { env });
      expect(textOut).toContain("Native Services");
      expect(textOut).toContain("version unknown");

      for (const output of [raw2, textOut]) {
        for (const canary of [
          "CANARY_DOCTOR_DB_DIR_9911",
          "CANARY_DOCTOR_DATA_DIR_8822",
          "CANARY_DOCTOR_DB_FILE_7733",
          "CANARY_DOCTOR_RAW_VERSION_6644",
          "CANARY_DOCTOR_CAP_5555",
          "CANARY_DOCTOR_SCHEMA_DO_NOT_LEAK"
        ]) {
          expect(output).not.toContain(canary);
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await unlink(endpoint.socket).catch(() => undefined);
    }

    // Incompatible wire protocol goodbye message must NOT leak raw error.message text and must never send retire.
    let sawIncompatibleRetire = false;
    const incompatibleServer: Server = createServer((socket) => {
      const decoder = new FrameDecoder();
      const encode = (type: FrameType, header: Record<string, unknown>) =>
        encodeFrame({ type, header, payload: new Uint8Array() }, boundsAfterWelcome(limits.maxPayloadBytes));
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.feed(chunk)) {
          if (frame.type === FrameType.retire) {
            sawIncompatibleRetire = true;
            socket.end();
            return;
          }
          if (frame.type === FrameType.hello) {
            socket.write(
              encode(FrameType.goodbye, {
                reason: "incompatible",
                code: "incompatible",
                message: "CANARY_GOODBYE_MESSAGE_MUST_NOT_LEAK"
              })
            );
            socket.end();
          }
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      incompatibleServer.once("error", reject);
      incompatibleServer.listen(endpoint.socket, () => resolve());
    });

    try {
      const raw3 = await runDoctor(["runtime", "doctor", "--json"], {
        env: {
          HOME: root,
          DB_PATH: dbPath,
          NODETOOL_DAEMON: "1",
          PATH: ""
        }
      });
      expect(sawIncompatibleRetire).toBe(false);
      expect(raw3).not.toContain("CANARY_GOODBYE_MESSAGE_MUST_NOT_LEAK");
      const parsed3 = JSON.parse(raw3) as NativeDiagnosticsReport;
      expect(parsed3.daemon.state).toBe("incompatible");
      expect(parsed3.daemon.errorCode).toBe("incompatible");
      expect(parsed3.daemon.mismatch).toBe(true);
      expect(parsed3.daemon.mismatches.map((m) => m.kind)).toEqual(["protocol_mismatch"]);
    } finally {
      await new Promise<void>((resolve) => incompatibleServer.close(() => resolve()));
      await unlink(endpoint.socket).catch(() => undefined);
    }
  });

  it("OPUS-3: stays non-throwing and reports invalid NODETOOL_DAEMON_PATH diagnostics in nodetool runtime doctor --json", async () => {
    const root = await makeTempDir("nodetool-doctor-opus3-invalid-");
    const dbPath = join(root, "absent-data", "nodetool.sqlite3");
    const nonexistentOverride = join(root, "CANARY_OPUS3_DOCTOR_NONEXISTENT_DIR", "nodetool-daemon");
    const nonExecOverride = join(root, "CANARY_OPUS3_DOCTOR_NONEXEC_DIR", "nodetool-daemon");
    await mkdir(join(root, "CANARY_OPUS3_DOCTOR_NONEXEC_DIR"), { recursive: true });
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
        canary: "CANARY_OPUS3_DOCTOR_NONEXISTENT_DIR"
      },
      {
        label: "relative override",
        overridePath: "./CANARY_OPUS3_DOCTOR_REL_DAEMON",
        expectedReason: "invalid_override",
        canary: "CANARY_OPUS3_DOCTOR_REL_DAEMON"
      }
    ];
    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      cases.push({
        label: "non-executable file override",
        overridePath: nonExecOverride,
        expectedReason: "not_executable",
        canary: "CANARY_OPUS3_DOCTOR_NONEXEC_DIR"
      });
    }

    for (const testCase of cases) {
      const env: NodeJS.ProcessEnv = {
        HOME: root,
        DB_PATH: dbPath,
        NODETOOL_DAEMON_PATH: testCase.overridePath,
        PATH: ""
      };
      const raw = await runDoctor(["runtime", "doctor", "--json"], { env });
      expect(raw, testCase.label).not.toContain(testCase.canary);
      const report = JSON.parse(raw) as NativeDiagnosticsReport;
      expect(report.overridesSet, testCase.label).toContain("NODETOOL_DAEMON_PATH");
      expect(report.services["nodetool-daemon"], testCase.label).toMatchObject({
        status: "invalid",
        source: "env",
        overrideVar: "NODETOOL_DAEMON_PATH",
        reason: testCase.expectedReason
      });
      expect(
        report.remediation.find((item) => item.subject === "nodetool-daemon"),
        testCase.label
      ).toMatchObject({
        subject: "nodetool-daemon",
        reason: testCase.expectedReason
      });
      expect(report.daemon.selectedExecutable, testCase.label).toBeNull();
    }
  });
});
