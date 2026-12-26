import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildNativeDiagnosticsReport,
  collectNativeDiagnostics,
  collectSetOverrideEnvVars,
  compareCanonicalPathsReadOnly,
  DEFAULT_PROBE_TIMEOUT_MS,
  filterAllowedDaemonCapabilities,
  formatNativeDiagnosticsSummary,
  KNOWN_DAEMON_CAPABILITIES,
  MAX_PROBE_TIMEOUT_MS,
  NATIVE_DIAGNOSTICS_SCHEMA_VERSION,
  NATIVE_OVERRIDE_ENV_VARS,
  probeResolvedServices,
  probeService,
  validateLiveDaemonVersion
} from "../src/diagnostics.js";
import { SERVICE_IDS } from "../src/catalog.js";
import {
  DAEMON_SECRETS_CAPABILITY,
  DAEMON_SQL_CAPABILITY,
  DAEMON_TRIGGERS_CAPABILITY
} from "../src/backend-selection.js";
import type { OneShotProcessOptions, OneShotProcessResult } from "../src/process.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface VirtualFs {
  readonly files: ReadonlyMap<string, string>;
  readonly dirs: ReadonlySet<string>;
  readonly nonExecutables?: ReadonlySet<string>;
}

function vfsOps(vfs: VirtualFs) {
  return {
    isFile: (p: string): boolean => vfs.files.has(p),
    isDirectory: (p: string): boolean => vfs.dirs.has(p),
    isExecutable: (p: string): boolean =>
      vfs.files.has(p) && !(vfs.nonExecutables?.has(p) ?? false),
    readFile: (p: string): string => {
      const content = vfs.files.get(p);
      if (content === undefined) {
        const err: NodeJS.ErrnoException = new Error(`ENOENT: ${p}`);
        err.code = "ENOENT";
        throw err;
      }
      return content;
    }
  };
}

function makeDaemonPkgFiles(pkgDir: string, pkgName: string, version = "0.8.21"): VirtualFs {
  const files = new Map<string, string>([
    [`${pkgDir}/package.json`, JSON.stringify({ name: pkgName, version })],
    [`${pkgDir}/bin/nodetool-daemon`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/nodetool-scheduler`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/nodetool-migrate`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/nodetool-realtime`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/nodetool-mcp-relay`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/modules/descriptors.json`, "{}"],
    [`${pkgDir}/bin/modules/migrate.bin`, "bin"]
  ]);
  const dirs = new Set<string>([pkgDir, `${pkgDir}/bin`, `${pkgDir}/bin/modules`]);
  return { files, dirs };
}

function makeNativeRuntimePkgFiles(
  pkgDir: string,
  pkgName: string,
  hostDir: string,
  version = "0.8.21",
  hostVersion = version
): VirtualFs {
  const files = new Map<string, string>([
    [`${pkgDir}/package.json`, JSON.stringify({ name: pkgName, version, protocolVersion: 2 })],
    [`${pkgDir}/bin/nodetool-graph-runner`, "#!/bin/sh\n"],
    [`${pkgDir}/bin/timeline-document-service`, "#!/bin/sh\n"],
    [`${hostDir}/package.json`, JSON.stringify({ name: "@nodetool-ai/native-runtime", version: hostVersion })],
    [`${hostDir}/modules/guest.js`, "export {};\n"]
  ]);
  const dirs = new Set<string>([
    pkgDir,
    `${pkgDir}/bin`,
    hostDir,
    `${hostDir}/modules`,
    `${hostDir}/modules/guest.assets`
  ]);
  return { files, dirs };
}

function mergeVfs(...parts: readonly VirtualFs[]): VirtualFs {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const nonExecutables = new Set<string>();
  for (const part of parts) {
    for (const [k, v] of part.files) {
      files.set(k, v);
    }
    for (const d of part.dirs) {
      dirs.add(d);
    }
    for (const ne of part.nonExecutables ?? []) {
      nonExecutables.add(ne);
    }
  }
  return { files, dirs, nonExecutables };
}

function makeProcessResult(overrides: Partial<OneShotProcessResult> = {}): OneShotProcessResult {
  return {
    spawned: true,
    exitCode: 0,
    signal: null,
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    terminationReason: "none",
    timedOut: false,
    aborted: false,
    cancelled: false,
    pipeCloseTimedOut: false,
    ...overrides
  };
}

describe("@nodetool-ai/native-services/diagnostics", () => {
  it("produces a stable schemaVersion 1 report across all catalog services on linux-arm64", () => {
    const daemonPkgDir = "/opt/nm/@nodetool-ai/daemon-linux-arm64";
    const daemonHostDir = "/opt/nm/@nodetool-ai/daemon-client";
    const vfs = mergeVfs(makeDaemonPkgFiles(daemonPkgDir, "@nodetool-ai/daemon-linux-arm64"), {
      files: new Map<string, string>([
        [`${daemonHostDir}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" })],
        ["/usr/bin/node", "#!/bin/sh\n"]
      ]),
      dirs: new Set<string>([daemonHostDir, "/usr/bin"])
    });

    const report = buildNativeDiagnosticsReport({
      host: "cli",
      distribution: "npm-global",
      platform: "linux",
      arch: "arm64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      env: { HOME: "/home/tester" },
      versions: { node: "22.14.0" },
      expectedDaemonProtocol: 2,
      expectedDaemonVersion: "0.2.1",
      liveDaemon: { state: "not-running" },
      resolvePackageDir: (pkg) => {
        if (pkg === "@nodetool-ai/daemon-linux-arm64") return daemonPkgDir;
        if (pkg === "@nodetool-ai/daemon-client") return daemonHostDir;
        return null;
      },
      ...vfsOps(vfs)
    });

    expect(report.schemaVersion).toBe(NATIVE_DIAGNOSTICS_SCHEMA_VERSION);
    expect(report.host).toBe("cli");
    expect(report.distribution).toBe("npm-global");
    expect(report.target).toEqual({
      platform: "linux",
      arch: "arm64",
      key: "linux-arm64",
      libc: "glibc"
    });
    expect(Object.keys(report.services)).toEqual([...SERVICE_IDS]);
    expect(report.services["nodetool-daemon"]).toMatchObject({
      status: "found",
      source: "npm-package",
      executable: `${daemonPkgDir}/bin/nodetool-daemon`,
      version: "0.8.21"
    });
    expect(report.services["nodetool-realtime"].status).toBe("found");
    expect(report.services["nodetool-graph-runner"]).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
    expect(report.services["timeline-document-service"]).toMatchObject({
      status: "unavailable",
      reason: "unsupported_target"
    });
    expect(report.sidecarNode).toEqual({
      status: "found",
      source: "process",
      executable: "/usr/bin/node",
      requiresRunAsNode: false
    });
    expect(report.backend.database).toEqual({
      mode: "daemon",
      reason: "daemon_binary_available"
    });
    expect(report.backend.secrets).toEqual({
      mode: "daemon",
      reason: "daemon_binary_available"
    });
    expect(report.backend.triggers).toEqual({
      mode: "node",
      reason: "runner_or_guest_unavailable"
    });
    expect(report.backend.localDb).toEqual({
      backend: "daemon",
      useDaemon: true,
      reason: "daemon_binary_available"
    });
    expect(report.backend.installedEligibility.triggers).toEqual({
      backend: "node",
      reason: "runner_or_guest_unavailable"
    });
    expect(report.backend.observedLiveOwnership.liveDaemonState).toBe("not_running");
    expect(report.daemon).toMatchObject({
      state: "not-running",
      errorCode: "not_running",
      expectedProtocol: 2,
      expectedVersion: "0.2.1",
      selectedExecutable: `${daemonPkgDir}/bin/nodetool-daemon`,
      running: null,
      mismatch: false,
      mismatches: []
    });
    expect(report.overridesSet).toEqual([]);
    expect(report.probes).toBeUndefined();

    const graphRem = report.remediation.find((r) => r.subject === "nodetool-graph-runner");
    const docRem = report.remediation.find((r) => r.subject === "timeline-document-service");
    expect(graphRem).toMatchObject({
      family: "native-runtime",
      reason: "unsupported_target",
      managed: null,
      fallback: expect.stringContaining("Node")
    });
    expect(graphRem?.bringYourOwn).toContain("NODETOOL_GRAPH_RUNNER_PATH");
    expect(docRem).toMatchObject({
      family: "native-runtime",
      reason: "unsupported_target",
      managed: null,
      fallback: expect.stringContaining("host-managed")
    });
  });

  it("F8/SOL-6: redacts ALL env-derived paths across found, not_executable, missing_asset, invalid_override, and sidecarNode while preserving private --probe execution", async () => {
    const secretFoundRoot = "/canary-found-secret-dir-9911";
    const secretDaemonBin = `${secretFoundRoot}/nodetool-daemon`;
    const secretRunnerBin = `${secretFoundRoot}/nodetool-graph-runner`;
    const secretGuestDir = "/canary-guest-secret-dir-7733";
    const secretGuestFile = `${secretGuestDir}/guest.js`;
    const secretNodeBin = "/canary-node-secret-dir-4455/node";

    const foundVfs: VirtualFs = {
      files: new Map<string, string>([
        [secretDaemonBin, "#!/bin/sh\n"],
        [`${secretFoundRoot}/nodetool-migrate`, "#!/bin/sh\n"],
        [`${secretFoundRoot}/modules/descriptors.json`, "{}"],
        [`${secretFoundRoot}/modules/migrate.bin`, "bin"],
        [secretRunnerBin, "#!/bin/sh\n"],
        [secretGuestFile, "export {};\n"],
        [secretNodeBin, "#!/bin/sh\n"]
      ]),
      dirs: new Set<string>([
        secretFoundRoot,
        `${secretFoundRoot}/modules`,
        secretGuestDir,
        `${secretGuestDir}/guest.assets`,
        "/canary-node-secret-dir-4455"
      ])
    };

    const probedBinaries: string[] = [];
    const foundReport = await collectNativeDiagnostics({
      host: "cli",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      env: {
        HOME: "/home/tester",
        NODETOOL_DAEMON_PATH: secretDaemonBin,
        NODETOOL_GRAPH_RUNNER_PATH: secretRunnerBin,
        NODETOOL_GUEST_BUNDLE: secretGuestFile,
        NODETOOL_NODE: secretNodeBin,
        SECRETS_MASTER_KEY: "CANARY_MASTER_KEY_0123456789abcdef0123456789",
        OPENAI_API_KEY: "sk-CANARY_OPENAI_KEY_99999",
        ANTHROPIC_API_KEY: "sk-ant-CANARY_ANTHROPIC_KEY_88888",
        NODETOOL_SIDECAR_TOKEN: "CANARY_SIDECAR_TOKEN_0123456789abcdef",
        NODETOOL_TOKENS: JSON.stringify({ CANARY_BEARER_TOKEN_XYZ: "1" })
      },
      resolvePackageDir: () => null,
      ...vfsOps(foundVfs),
      probe: true,
      probeRunner: async (opts: OneShotProcessOptions) => {
        probedBinaries.push(opts.binary);
        return makeProcessResult({
          stdout: opts.binary === secretNodeBin ? "v22.14.0\n" : "nodetool-daemon 0.2.1\n"
        });
      }
    });

    expect(foundReport.services["nodetool-daemon"]).toEqual({
      status: "found",
      service: "nodetool-daemon",
      source: "env",
      overrideVar: "NODETOOL_DAEMON_PATH",
      executable: "<env:NODETOOL_DAEMON_PATH>",
      installationRoot: "<env:NODETOOL_DAEMON_PATH>",
      assets: {
        descriptors: "<env:NODETOOL_DAEMON_PATH>",
        migrateBundle: "<env:NODETOOL_DAEMON_PATH>",
        migrateBinary: "<env:NODETOOL_DAEMON_PATH>"
      }
    });
    expect(foundReport.daemon.selectedExecutable).toBe("<env:NODETOOL_DAEMON_PATH>");
    expect(foundReport.services["nodetool-graph-runner"]).toEqual({
      status: "found",
      service: "nodetool-graph-runner",
      source: "env",
      overrideVar: "NODETOOL_GRAPH_RUNNER_PATH",
      executable: "<env:NODETOOL_GRAPH_RUNNER_PATH>",
      installationRoot: "<env:NODETOOL_GRAPH_RUNNER_PATH>",
      assets: {
        guestBundle: "<env:NODETOOL_GUEST_BUNDLE>",
        guestAssets: "<env:NODETOOL_GUEST_BUNDLE>"
      }
    });
    expect(foundReport.sidecarNode).toEqual({
      status: "found",
      source: "env",
      overrideVar: "NODETOOL_NODE",
      executable: "<env:NODETOOL_NODE>",
      requiresRunAsNode: false
    });

    expect(probedBinaries).toContain(secretDaemonBin);
    expect(probedBinaries).toContain(secretRunnerBin);
    expect(probedBinaries).toContain(secretNodeBin);
    expect(foundReport.probes?.["sidecar-node"]).toMatchObject({
      service: "sidecar-node",
      ok: true,
      exitCode: 0,
      parsedVersion: "22.14.0",
      errorCode: null
    });

    const probedViaHelper = await probeResolvedServices(foundReport, {
      services: ["sidecar-node"],
      runner: async (opts) => {
        expect(opts.binary).toBe(secretNodeBin);
        return makeProcessResult({ stdout: "v22.14.0\n" });
      }
    });
    expect(probedViaHelper["sidecar-node"]?.ok).toBe(true);

    const foundJson = JSON.stringify(foundReport);
    const foundSummary = formatNativeDiagnosticsSummary(foundReport);
    for (const canary of [
      secretFoundRoot,
      secretGuestDir,
      "canary-node-secret-dir-4455",
      "CANARY_MASTER_KEY",
      "CANARY_OPENAI_KEY",
      "CANARY_ANTHROPIC_KEY",
      "CANARY_SIDECAR_TOKEN",
      "CANARY_BEARER_TOKEN_XYZ"
    ]) {
      expect(foundJson).not.toContain(canary);
      expect(foundSummary).not.toContain(canary);
    }

    const nonExecNode = "/canary-nonexec-node-6611/node";
    const nonExecDaemon = "/canary-nonexec-daemon-6622/nodetool-daemon";
    const missingCompanionRunner = "/canary-missing-comp-runner-6633/nodetool-graph-runner";
    const missingAssetsGuest = "/canary-missing-assets-guest-6644/guest.js";
    const bundledEnvDir = "/canary-bundled-backend-6655";
    const runtimePkgDir = "/opt/nm/@nodetool-ai/native-runtime-linux-x64";
    const runtimeHostDir = "/opt/nm/@nodetool-ai/native-runtime";

    const invalidEnvVfs = mergeVfs(
      makeNativeRuntimePkgFiles(runtimePkgDir, "@nodetool-ai/native-runtime-linux-x64", runtimeHostDir),
      {
        files: new Map<string, string>([
          [nonExecNode, "not-exec"],
          [nonExecDaemon, "not-exec"],
          [missingCompanionRunner, "#!/bin/sh\n"],
          [missingAssetsGuest, "export {};\n"],
          [`${bundledEnvDir}/runtime/node`, "not-exec"]
        ]),
        dirs: new Set<string>([
          "/canary-nonexec-node-6611",
          "/canary-nonexec-daemon-6622",
          "/canary-missing-comp-runner-6633",
          "/canary-missing-assets-guest-6644",
          bundledEnvDir,
          `${bundledEnvDir}/runtime`
        ]),
        nonExecutables: new Set<string>([
          nonExecNode,
          nonExecDaemon,
          `${bundledEnvDir}/runtime/node`
        ])
      }
    );

    const nonExecReport = buildNativeDiagnosticsReport({
      host: "cli",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      env: {
        NODETOOL_NODE: nonExecNode,
        NODETOOL_DAEMON_PATH: nonExecDaemon,
        NODETOOL_GRAPH_RUNNER_PATH: missingCompanionRunner
      },
      resolvePackageDir: () => null,
      ...vfsOps(invalidEnvVfs)
    });

    expect(nonExecReport.sidecarNode).toMatchObject({
      status: "invalid",
      source: "env",
      overrideVar: "NODETOOL_NODE",
      reason: "not_executable"
    });
    expect(nonExecReport.services["nodetool-daemon"]).toMatchObject({
      status: "invalid",
      source: "env",
      overrideVar: "NODETOOL_DAEMON_PATH",
      reason: "not_executable"
    });
    expect(nonExecReport.services["nodetool-graph-runner"]).toMatchObject({
      status: "invalid",
      source: "env",
      overrideVar: "NODETOOL_GRAPH_RUNNER_PATH",
      reason: "missing_asset"
    });

    const guestMissingReport = buildNativeDiagnosticsReport({
      host: "cli",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      env: {
        NODETOOL_GUEST_BUNDLE: missingAssetsGuest,
        NT_BUNDLED_BACKEND_DIR: bundledEnvDir
      },
      resolvePackageDir: (pkg) => {
        if (pkg === "@nodetool-ai/native-runtime-linux-x64") return runtimePkgDir;
        if (pkg === "@nodetool-ai/native-runtime") return runtimeHostDir;
        return null;
      },
      ...vfsOps(invalidEnvVfs)
    });
    expect(guestMissingReport.services["nodetool-graph-runner"]).toMatchObject({
      status: "invalid",
      source: "npm-package",
      overrideVar: "NODETOOL_GUEST_BUNDLE",
      reason: "missing_asset",
      assets: { guestBundle: "<env:NODETOOL_GUEST_BUNDLE>" }
    });
    expect(guestMissingReport.sidecarNode).toMatchObject({
      status: "invalid",
      source: "managed-host",
      overrideVar: "NT_BUNDLED_BACKEND_DIR",
      reason: "not_executable"
    });

    const combinedInvalidText =
      JSON.stringify(nonExecReport) +
      formatNativeDiagnosticsSummary(nonExecReport) +
      JSON.stringify(guestMissingReport) +
      formatNativeDiagnosticsSummary(guestMissingReport);
    for (const canary of [
      "canary-nonexec-node-6611",
      "canary-nonexec-daemon-6622",
      "canary-missing-comp-runner-6633",
      "canary-missing-assets-guest-6644",
      "canary-bundled-backend-6655"
    ]) {
      expect(combinedInvalidText).not.toContain(canary);
    }

    const setOverrides = collectSetOverrideEnvVars({
      NODETOOL_DAEMON_PATH: "/x",
      SECRETS_MASTER_KEY: "secret",
      OPENAI_API_KEY: "secret",
      ANTHROPIC_API_KEY: "secret",
      NODETOOL_SIDECAR_TOKEN: "secret",
      NODETOOL_SIDECAR_URL: "http://127.0.0.1:9999",
      DATABASE_URL: "postgres://u:p@h/db"
    });
    expect(setOverrides).toEqual(["NODETOOL_DAEMON_PATH"]);
    for (const forbidden of [
      "SECRETS_MASTER_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "NODETOOL_SIDECAR_TOKEN",
      "NODETOOL_SIDECAR_URL",
      "DATABASE_URL"
    ]) {
      expect(NATIVE_OVERRIDE_ENV_VARS).not.toContain(forbidden);
    }
  });

  it("F8/ASTRA-5: drops arbitrary probe stdout/stderr and raw Error.message across all secret canary formats", async () => {
    const canaries = [
      {
        label: "ANTHROPIC_API_KEY assignment",
        stdout: "ANTHROPIC_API_KEY=sk-ant-api03-CANARY_ANTHROPIC_123456\n",
        stderr: "",
        needle: "CANARY_ANTHROPIC_123456"
      },
      {
        label: "ANTHROPIC_API_KEY containing semver-like substring",
        stdout: "ANTHROPIC_API_KEY=sk-ant-1.2.3-CANARY_SEMVER_LEAK\n",
        stderr: "",
        needle: "CANARY_SEMVER_LEAK"
      },
      {
        label: "Authorization: Basic header",
        stdout: "Authorization: Basic Q0FOQVJZX0JBU0lDX0FVVEhfU0VDUkVU\n",
        stderr: "",
        needle: "Q0FOQVJZX0JBU0lDX0FVVEhfU0VDUkVU"
      },
      {
        label: "JSON access_token and endpoint token",
        stdout: '{"port":45123,"token":"CANARY_DOC_TOKEN","access_token":"CANARY_ACCESS_TOKEN_789"}\n',
        stderr: "",
        needle: "CANARY_ACCESS_TOKEN_789"
      },
      {
        label: "URL with credentials and ?token query param",
        stdout: "https://svc:CANARY_URL_PASS@api.internal/v1.2.3?token=CANARY_QUERY_TOKEN_456\n",
        stderr: "",
        needle: "CANARY_QUERY_TOKEN_456"
      },
      {
        label: "truncated credential tail and crafted semver suffix",
        stdout: "...TAIL_SECRET_FRAGMENT_ABCDEF012345\nv1.2.3-CANARY_CRAFTED_SUFFIX\n",
        stderr: "Bearer CANARY_STDERR_BEARER_999\n",
        needle: "CANARY_CRAFTED_SUFFIX"
      }
    ];

    for (const item of canaries) {
      const res = await probeService("timeline-document-service", "/opt/bin/timeline-document-service", {
        timeoutMs: 999_999,
        env: {
          PATH: "/usr/bin",
          SECRETS_MASTER_KEY: "CANARY_ENV_MASTER",
          ANTHROPIC_API_KEY: "CANARY_ENV_ANTHROPIC",
          NODETOOL_SIDECAR_TOKEN: "CANARY_ENV_SIDECAR"
        },
        runner: async (opts) => {
          expect(opts.timeoutMs).toBe(MAX_PROBE_TIMEOUT_MS);
          expect(opts.env).toEqual({ PATH: "/usr/bin" });
          return makeProcessResult({ stdout: item.stdout, stderr: item.stderr });
        }
      });

      const serialized = JSON.stringify(res);
      expect(serialized, item.label).not.toContain(item.needle);
      expect(serialized, item.label).not.toContain("CANARY_");
      expect(Object.keys(res).sort()).toEqual([
        "durationMs",
        "errorCode",
        "exitCode",
        "ok",
        "parsedVersion",
        "service",
        "signal",
        "timedOut"
      ]);
      expect(res.ok).toBe(true);
      expect(res.parsedVersion).toBeNull();
      expect(res.errorCode).toBeNull();
    }

    const spawnErrProbe = await probeService("nodetool-daemon", "/opt/bin/nodetool-daemon", {
      runner: async () => {
        throw new Error("spawn failed for token=CANARY_SPAWN_EXCEPTION_SECRET");
      }
    });
    expect(spawnErrProbe).toMatchObject({
      service: "nodetool-daemon",
      ok: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      parsedVersion: null,
      errorCode: "spawn_error"
    });
    expect(JSON.stringify(spawnErrProbe)).not.toContain("CANARY_SPAWN_EXCEPTION_SECRET");

    const enoentProbe = await probeService("nodetool-daemon", "/opt/bin/nodetool-daemon", {
      runner: async () => {
        const err = Object.assign(new Error("ENOENT /CANARY_ENOENT_PATH/nodetool-daemon"), {
          code: "ENOENT"
        });
        throw err;
      }
    });
    expect(enoentProbe.errorCode).toBe("not_found");
    expect(JSON.stringify(enoentProbe)).not.toContain("CANARY_ENOENT_PATH");

    const nonzeroProbe = await probeService("timeline-document-service", "/opt/bin/timeline-document-service", {
      runner: async () => makeProcessResult({ exitCode: 2, stderr: "v0.8.21 CANARY_ERR" })
    });
    expect(nonzeroProbe).toMatchObject({
      ok: false,
      exitCode: 2,
      parsedVersion: null,
      errorCode: "nonzero_exit"
    });
    expect(JSON.stringify(nonzeroProbe)).not.toContain("CANARY_ERR");

    let spawnedPlaceholder = false;
    const placeholderProbe = await probeService("sidecar-node", "<env:NODETOOL_NODE>", {
      runner: async () => {
        spawnedPlaceholder = true;
        return makeProcessResult();
      }
    });
    expect(spawnedPlaceholder).toBe(false);
    expect(placeholderProbe.errorCode).toBe("invalid_service");

    const inspectErrReport = await collectNativeDiagnostics({
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      env: {},
      versions: { node: "22.14.0" },
      resolvePackageDir: () => null,
      ...vfsOps({ files: new Map([["/usr/bin/node", "#!/bin/sh\n"]]), dirs: new Set(["/usr/bin"]) }),
      inspectDaemon: async () => {
        throw new Error("socket connect failed: Authorization: Basic CANARY_DAEMON_ERR_SECRET");
      }
    });
    expect(inspectErrReport.daemon.state).toBe("unreachable");
    expect(inspectErrReport.daemon.errorCode).toBe("inspection_error");
    expect(JSON.stringify(inspectErrReport)).not.toContain("CANARY_DAEMON_ERR_SECRET");

    const realNodeProbe = await probeService("sidecar-node", process.execPath, {
      timeoutMs: DEFAULT_PROBE_TIMEOUT_MS
    });
    expect(realNodeProbe).toMatchObject({
      service: "sidecar-node",
      ok: true,
      exitCode: 0,
      timedOut: false,
      errorCode: null
    });
    expect(realNodeProbe.parsedVersion).toMatch(/^\d+\.\d+\.\d+/);

    const bannerProbe = await probeService("nodetool-daemon", "/opt/bin/nodetool-daemon", {
      runner: async () =>
        makeProcessResult({ exitCode: 2, stderr: "nodetool-daemon 0.2.1\nusage: nodetool-daemon <cmd>\n" })
    });
    expect(bannerProbe).toMatchObject({
      ok: true,
      exitCode: 2,
      parsedVersion: "0.2.1",
      errorCode: null
    });
  });

  it("ASTRA2-15: keeps live dbPath and dataDir private, validates strict SemVer version, filters capabilities to allowlist, and emits zero canaries", () => {
    expect(validateLiveDaemonVersion("0.2.1")).toBe("0.2.1");
    expect(validateLiveDaemonVersion("1.2.3-rc.10")).toBe("1.2.3-rc.10");
    expect(validateLiveDaemonVersion("0.2.1-CANARY_SECRET")).toBeNull();
    expect(validateLiveDaemonVersion("0.2.1+CANARY_BUILD")).toBeNull();
    expect(validateLiveDaemonVersion("nodetool-daemon 0.2.1")).toBeNull();
    expect(validateLiveDaemonVersion("v0.2.1")).toBeNull();
    expect(validateLiveDaemonVersion("")).toBeNull();

    expect(
      filterAllowedDaemonCapabilities([
        "sql.v1",
        "secrets.v1",
        "documents.draft-assets.v1",
        "custom.CANARY_CAPABILITY_5555.v1",
        "sql.v1"
      ])
    ).toEqual(["documents.draft-assets.v1", "secrets.v1", "sql.v1"]);
    expect(KNOWN_DAEMON_CAPABILITIES).toContain("sql.v1");
    expect(KNOWN_DAEMON_CAPABILITIES).toContain("documents.draft-assets.v1");

    expect(
      compareCanonicalPathsReadOnly("/tmp/a/nodetool.sqlite3", "/tmp/a/nodetool.sqlite3", "linux")
    ).toBe(true);
    expect(
      compareCanonicalPathsReadOnly("/tmp/a/", "/tmp/a", "linux")
    ).toBe(true);
    expect(
      compareCanonicalPathsReadOnly("/tmp/a/nodetool.sqlite3", "/tmp/b/nodetool.sqlite3", "linux")
    ).toBe(false);
    expect(compareCanonicalPathsReadOnly(null, "/tmp/a", "linux")).toBeNull();

    const daemonPkgDir = "/opt/nm/@nodetool-ai/daemon-linux-x64";
    const daemonHostDir = "/opt/nm/@nodetool-ai/daemon-client";
    const vfs = mergeVfs(makeDaemonPkgFiles(daemonPkgDir, "@nodetool-ai/daemon-linux-x64"), {
      files: new Map<string, string>([
        [`${daemonHostDir}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" })],
        ["/usr/bin/node", "#!/bin/sh\n"]
      ]),
      dirs: new Set<string>([daemonHostDir, "/usr/bin"])
    });

    const canaryDbDir = "/srv/CANARY_LIVE_DATA_DIR_8822";
    const canaryDbPath = `${canaryDbDir}/CANARY_LIVE_DB_PATH_9911.sqlite3`;
    const canaryVersion = "0.2.1-CANARY_LIVE_VERSION_7733";
    const canaryCap = "custom.CANARY_CAPABILITY_5555.v1";

    const report = buildNativeDiagnosticsReport({
      host: "cli",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      env: {
        HOME: "/home/tester",
        DB_PATH: canaryDbPath,
        NODETOOL_DATA_DIR: canaryDbDir
      },
      expectedDaemonProtocol: 2,
      expectedDaemonVersion: "0.2.1",
      resolvePackageDir: (pkg) => {
        if (pkg === "@nodetool-ai/daemon-linux-x64") return daemonPkgDir;
        if (pkg === "@nodetool-ai/daemon-client") return daemonHostDir;
        return null;
      },
      ...vfsOps(vfs),
      liveDaemon: {
        state: "running",
        identity: {
          pid: 4242,
          protocolVersion: 2,
          version: canaryVersion,
          database: canaryDbPath,
          dataDir: canaryDbDir,
          capabilities: [DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY, canaryCap]
        }
      }
    });

    expect(report.daemon.state).toBe("running");
    expect(report.daemon.running).toEqual({
      pid: 4242,
      protocolVersion: 2,
      version: null,
      capabilities: [DAEMON_SECRETS_CAPABILITY, DAEMON_SQL_CAPABILITY],
      databaseMatchesTarget: true,
      dataDirMatchesTarget: true
    });
    expect(Object.keys(report.daemon.running ?? {}).sort()).toEqual([
      "capabilities",
      "dataDirMatchesTarget",
      "databaseMatchesTarget",
      "pid",
      "protocolVersion",
      "version"
    ]);
    expect(report.daemon.mismatch).toBe(true);
    expect(report.daemon.mismatches.map((m) => m.kind)).toEqual(["version_skew"]);

    const serialized = JSON.stringify(report);
    const summary = formatNativeDiagnosticsSummary(report);
    for (const canary of [
      "CANARY_LIVE_DATA_DIR_8822",
      "CANARY_LIVE_DB_PATH_9911",
      "CANARY_LIVE_VERSION_7733",
      "CANARY_CAPABILITY_5555"
    ]) {
      expect(serialized).not.toContain(canary);
      expect(summary).not.toContain(canary);
    }

    // Mismatched live paths produce false booleans while still omitting raw paths.
    const mismatchedPathsReport = buildNativeDiagnosticsReport({
      host: "cli",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      env: { HOME: "/home/tester" },
      targetDatabasePath: "/srv/target/nodetool.sqlite3",
      targetDataDir: "/srv/target",
      expectedDaemonProtocol: 2,
      expectedDaemonVersion: "0.2.1",
      resolvePackageDir: () => null,
      ...vfsOps(vfs),
      liveDaemon: {
        state: "running",
        identity: {
          pid: Number.NaN,
          protocolVersion: Number.POSITIVE_INFINITY,
          version: "0.2.1",
          database: "/srv/CANARY_OTHER_DB/nodetool.sqlite3",
          dataDir: "/srv/CANARY_OTHER_DIR",
          capabilities: [DAEMON_SQL_CAPABILITY]
        }
      }
    });
    expect(mismatchedPathsReport.daemon.running).toEqual({
      pid: null,
      protocolVersion: null,
      version: "0.2.1",
      capabilities: [DAEMON_SQL_CAPABILITY],
      databaseMatchesTarget: false,
      dataDirMatchesTarget: false
    });
    expect(JSON.stringify(mismatchedPathsReport)).not.toContain("CANARY_OTHER_");
  });

  it("ASTRA2-14: reads file-backed users.json read-only (2 users without NODETOOL_TOKENS -> sqlite; corrupt users.json -> unknown) without creating files or directories", async () => {
    const root = await makeTempDir("diag-astra2-14-users-");
    const platform = process.platform;
    const arch = process.arch;
    const isWin = platform === "win32";
    const exe = (name: string): string => (isWin ? `${name}.exe` : name);

    // Real temp daemon binary via explicit env override so zero VFS mocking is needed.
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

    // 1. Missing config dir -> known [] -> daemon eligible AND directory is never created.
    const missingHome = join(root, "missing-home");
    const missingReport = buildNativeDiagnosticsReport({
      platform,
      arch,
      execPath: process.execPath,
      env: { HOME: missingHome, USERPROFILE: missingHome, NODETOOL_DAEMON_PATH: daemonBin },
      liveDaemon: { state: "not-running" }
    });
    expect(existsSync(missingHome)).toBe(false);
    expect(missingReport.backend.database).toEqual({
      mode: "daemon",
      reason: "daemon_binary_available"
    });

    // 2. File-backed users.json with 2 users and NO NODETOOL_TOKENS -> direct sqlite (multi_tenant_api_users).
    const multiUsersFile = join(root, "multi-users", "users.json");
    await mkdir(join(root, "multi-users"), { recursive: true });
    await writeFile(
      multiUsersFile,
      JSON.stringify(
        {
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
        },
        null,
        2
      ),
      "utf8"
    );
    const multiReport = buildNativeDiagnosticsReport({
      platform,
      arch,
      execPath: process.execPath,
      env: {
        HOME: missingHome,
        USERS_FILE: multiUsersFile,
        NODETOOL_DAEMON_PATH: daemonBin,
        NODETOOL_DAEMON: "1"
      },
      liveDaemon: { state: "not-running" }
    });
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
    expect(JSON.stringify(multiReport)).not.toContain("user_alice_11111111");
    expect(JSON.stringify(multiReport)).not.toContain("user_bob_22222222");

    // 3. Corrupt users.json -> backend reports "unknown" (configured_users_unknown), never falsely claims daemon.
    const corruptUsersFile = join(root, "corrupt-users", "users.json");
    await mkdir(join(root, "corrupt-users"), { recursive: true });
    await writeFile(corruptUsersFile, "{not-valid-json", "utf8");
    const corruptReport = buildNativeDiagnosticsReport({
      platform,
      arch,
      execPath: process.execPath,
      env: {
        HOME: missingHome,
        USERS_FILE: corruptUsersFile,
        NODETOOL_DAEMON_PATH: daemonBin
      },
      liveDaemon: { state: "not-running" }
    });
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
    expect(corruptReport.backend.installedEligibility.database).toEqual({
      backend: "unknown",
      reason: "configured_users_unknown"
    });
  });

  it("F9/ASTRA-6/SOL-14: delegates to shared backend-selection for Supabase, OIDC, enforced auth, multi-user, and separates installedEligibility from live triggers.v1 ownership", () => {
    const daemonPkgDir = "/opt/nm/@nodetool-ai/daemon-linux-x64";
    const daemonHostDir = "/opt/nm/@nodetool-ai/daemon-client";
    const runtimePkgDir = "/opt/nm/@nodetool-ai/native-runtime-linux-x64";
    const runtimeHostDir = "/opt/nm/@nodetool-ai/native-runtime";
    const vfs = mergeVfs(
      makeDaemonPkgFiles(daemonPkgDir, "@nodetool-ai/daemon-linux-x64"),
      makeNativeRuntimePkgFiles(runtimePkgDir, "@nodetool-ai/native-runtime-linux-x64", runtimeHostDir),
      {
        files: new Map<string, string>([
          [`${daemonHostDir}/package.json`, JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "0.8.21" })],
          ["/usr/bin/node", "#!/bin/sh\n"]
        ]),
        dirs: new Set<string>([daemonHostDir, "/usr/bin"])
      }
    );

    const resolvePkg = (pkg: string): string | null => {
      if (pkg === "@nodetool-ai/daemon-linux-x64") return daemonPkgDir;
      if (pkg === "@nodetool-ai/daemon-client") return daemonHostDir;
      if (pkg === "@nodetool-ai/native-runtime-linux-x64") return runtimePkgDir;
      if (pkg === "@nodetool-ai/native-runtime") return runtimeHostDir;
      return null;
    };

    const baseOpts = {
      host: "cli" as const,
      platform: "linux" as const,
      arch: "x64",
      libc: "glibc" as const,
      execPath: "/usr/bin/node",
      versions: { node: "22.14.0" },
      expectedDaemonProtocol: 2,
      expectedDaemonVersion: "0.2.1",
      resolvePackageDir: resolvePkg,
      ...vfsOps(vfs)
    };

    const noTriggersLive = buildNativeDiagnosticsReport({
      ...baseOpts,
      env: { HOME: "/home/tester" },
      liveDaemon: {
        state: "running",
        identity: {
          version: "0.2.1",
          pid: 4242,
          protocolVersion: 2,
          databaseMatchesTarget: true,
          dataDirMatchesTarget: true,
          capabilities: [DAEMON_SQL_CAPABILITY, DAEMON_SECRETS_CAPABILITY]
        }
      }
    });
    expect(noTriggersLive.backend.installedEligibility.triggers).toEqual({
      backend: "daemon",
      reason: "runner_and_guest_available"
    });
    expect(noTriggersLive.backend.observedLiveOwnership.triggers).toEqual({
      backend: "node",
      observed: true,
      reason: "live_daemon_missing_triggers_capability"
    });
    expect(noTriggersLive.backend.triggers).toEqual({
      mode: "node",
      reason: "live_daemon_missing_triggers_capability"
    });
    expect(noTriggersLive.daemon.mismatch).toBe(true);
    expect(noTriggersLive.daemon.mismatches.map((m) => m.kind)).toEqual(["missing_capability"]);

    const withTriggersLive = buildNativeDiagnosticsReport({
      ...baseOpts,
      env: { HOME: "/home/tester" },
      liveDaemon: {
        state: "running",
        identity: {
          version: "0.2.1",
          pid: 4242,
          protocolVersion: 2,
          databaseMatchesTarget: true,
          dataDirMatchesTarget: true,
          capabilities: [
            DAEMON_SQL_CAPABILITY,
            DAEMON_SECRETS_CAPABILITY,
            DAEMON_TRIGGERS_CAPABILITY
          ]
        }
      }
    });
    expect(withTriggersLive.backend.triggers).toEqual({
      mode: "daemon",
      reason: "live_daemon_triggers_v1"
    });
    expect(withTriggersLive.backend.observedLiveOwnership.triggers).toEqual({
      backend: "daemon",
      observed: true,
      reason: "live_daemon_triggers_v1"
    });
    expect(withTriggersLive.daemon.mismatch).toBe(false);

    const matrix = [
      {
        name: "Supabase env vars exclude daemon even with NODETOOL_DAEMON=1",
        env: {
          SUPABASE_URL: "https://proj.supabase.co",
          SUPABASE_KEY: "CANARY_SUPABASE_KEY",
          NODETOOL_DAEMON: "1"
        },
        extra: {},
        db: { mode: "sqlite", reason: "multi_tenant_supabase" },
        secrets: { mode: "sqlite-encrypted", reason: "multi_tenant_supabase" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "OIDC env vars exclude daemon even with NODETOOL_DAEMON=1",
        env: {
          OIDC_ISSUER: "https://idp.example.com",
          OIDC_CLIENT_ID: "nodetool-client",
          NODETOOL_DAEMON: "1"
        },
        extra: {},
        db: { mode: "sqlite", reason: "multi_tenant_oidc" },
        secrets: { mode: "sqlite-encrypted", reason: "multi_tenant_oidc" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "explicit enforceAuth excludes daemon even with NODETOOL_DAEMON=1",
        env: { NODETOOL_DAEMON: "1" },
        extra: { enforceAuth: true },
        db: { mode: "sqlite", reason: "multi_tenant_auth_enforced" },
        secrets: { mode: "sqlite-encrypted", reason: "multi_tenant_auth_enforced" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "multi-user apiUserIds excludes daemon",
        env: { NODETOOL_DAEMON: "1" },
        extra: { apiUserIds: ["1", "alice"] },
        db: { mode: "sqlite", reason: "multi_tenant_api_users" },
        secrets: { mode: "sqlite-encrypted", reason: "multi_tenant_api_users" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "multi-user NODETOOL_TOKENS excludes daemon without leaking token",
        env: {
          NODETOOL_DAEMON: "1",
          NODETOOL_TOKENS: JSON.stringify({ CANARY_TOKEN_1: "1", CANARY_TOKEN_2: "alice" })
        },
        extra: {},
        db: { mode: "sqlite", reason: "multi_tenant_api_users" },
        secrets: { mode: "sqlite-encrypted", reason: "multi_tenant_api_users" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "DATABASE_URL=postgres:// selects postgres and Node triggers",
        env: {
          DATABASE_URL: "postgres://admin:CANARY_PG_PASS@db.internal:5432/nodetool",
          NODETOOL_DAEMON: "1"
        },
        extra: {},
        db: { mode: "postgres", reason: "postgres_configured" },
        secrets: { mode: "daemon", reason: "daemon_enabled_by_env" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      },
      {
        name: "NODETOOL_DAEMON=0 disables daemon database, secrets, and daemon triggers",
        env: { NODETOOL_DAEMON: "0" },
        extra: {},
        db: { mode: "sqlite", reason: "daemon_disabled_by_env" },
        secrets: { mode: "sqlite-encrypted", reason: "daemon_disabled_by_env" },
        triggers: { mode: "node", reason: "daemon_database_inactive" }
      }
    ] as const;

    for (const row of matrix) {
      const rep = buildNativeDiagnosticsReport({
        ...baseOpts,
        env: row.env,
        ...row.extra
      });
      expect(rep.backend.database, row.name).toEqual(row.db);
      expect(rep.backend.secrets, row.name).toEqual(row.secrets);
      expect(rep.backend.triggers, row.name).toEqual(row.triggers);
      const text = JSON.stringify(rep);
      expect(text, row.name).not.toContain("CANARY_");
    }
  });

  it("F18/ASTRA-11/SOL-15: resolves nested host installs and reports version_mismatch for BOTH daemon and native-runtime families", async () => {
    const platform = process.platform;
    const arch = process.arch;
    const isWin = platform === "win32";
    const exe = (name: string): string => (isWin ? `${name}.exe` : name);
    const targetKey = `${platform}-${arch}`;

    const root = await makeTempDir("diag-nested-f18-");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "app-consumer", private: true }));

    const daemonHostDir = join(root, "node_modules", "@nodetool-ai", "daemon-client");
    const daemonPlatName = `@nodetool-ai/daemon-${targetKey}`;
    const daemonPlatDir = join(daemonHostDir, "node_modules", "@nodetool-ai", `daemon-${targetKey}`);
    await mkdir(join(daemonPlatDir, "bin", "modules"), { recursive: true });
    await writeFile(
      join(daemonHostDir, "package.json"),
      JSON.stringify({ name: "@nodetool-ai/daemon-client", version: "2.4.0" })
    );
    await writeFile(
      join(daemonPlatDir, "package.json"),
      JSON.stringify({ name: daemonPlatName, version: "2.4.0" })
    );
    for (const bin of [
      "nodetool-daemon",
      "nodetool-scheduler",
      "nodetool-migrate",
      "nodetool-realtime",
      "nodetool-mcp-relay"
    ]) {
      const binPath = join(daemonPlatDir, "bin", exe(bin));
      await writeFile(binPath, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(binPath, 0o755);
    }
    await writeFile(join(daemonPlatDir, "bin", "modules", "descriptors.json"), "{}");
    await writeFile(join(daemonPlatDir, "bin", "modules", "migrate.bin"), "bin");

    const featureDir = join(root, "packs", "node_modules", "@nodetool-ai", "cli-timeline");
    const runtimeHostDir = join(featureDir, "node_modules", "@nodetool-ai", "native-runtime");
    const runtimePlatName = `@nodetool-ai/native-runtime-${targetKey}`;
    const runtimePlatDir = join(
      runtimeHostDir,
      "node_modules",
      "@nodetool-ai",
      `native-runtime-${targetKey}`
    );
    await mkdir(join(runtimeHostDir, "modules", "guest.assets"), { recursive: true });
    await mkdir(join(runtimePlatDir, "bin"), { recursive: true });
    await writeFile(join(featureDir, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli-timeline", version: "2.4.0" }));
    await writeFile(
      join(runtimeHostDir, "package.json"),
      JSON.stringify({ name: "@nodetool-ai/native-runtime", version: "2.4.0" })
    );
    await writeFile(join(runtimeHostDir, "modules", "guest.js"), "export {};\n");
    await writeFile(
      join(runtimePlatDir, "package.json"),
      JSON.stringify({ name: runtimePlatName, version: "2.4.0", protocolVersion: 2 })
    );
    for (const bin of ["nodetool-graph-runner", "timeline-document-service"]) {
      const binPath = join(runtimePlatDir, "bin", exe(bin));
      await writeFile(binPath, "#!/bin/sh\n", { mode: 0o755 });
      if (!isWin) await chmod(binPath, 0o755);
    }

    const commonOpts = {
      platform,
      arch,
      execPath: process.execPath,
      env: { HOME: root },
      resolveFrom: join(root, "package.json"),
      additionalResolveFrom: [join(featureDir, "package.json")],
      liveDaemon: { state: "not-running" as const }
    };

    const matched = buildNativeDiagnosticsReport(commonOpts);
    expect(matched.services["nodetool-daemon"]).toMatchObject({
      status: "found",
      source: "npm-package",
      version: "2.4.0"
    });
    expect(matched.services["nodetool-realtime"]).toMatchObject({
      status: "found",
      source: "npm-package",
      version: "2.4.0"
    });

    const nativeRuntimeSupported = !(platform === "linux" && arch === "arm64");
    if (nativeRuntimeSupported) {
      expect(matched.services["nodetool-graph-runner"]).toMatchObject({
        status: "found",
        source: "npm-package",
        version: "2.4.0"
      });
      expect(matched.services["timeline-document-service"]).toMatchObject({
        status: "found",
        source: "npm-package",
        version: "2.4.0",
        protocolVersion: 2
      });
    }

    await writeFile(
      join(daemonPlatDir, "package.json"),
      JSON.stringify({ name: daemonPlatName, version: "2.3.9" })
    );
    await writeFile(
      join(runtimePlatDir, "package.json"),
      JSON.stringify({ name: runtimePlatName, version: "2.3.9", protocolVersion: 2 })
    );

    const mismatched = buildNativeDiagnosticsReport(commonOpts);
    expect(mismatched.services["nodetool-daemon"]).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
    expect(mismatched.services["nodetool-realtime"]).toMatchObject({
      status: "invalid",
      source: "npm-package",
      reason: "version_mismatch"
    });
    if (nativeRuntimeSupported) {
      expect(mismatched.services["nodetool-graph-runner"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
      expect(mismatched.services["timeline-document-service"]).toMatchObject({
        status: "invalid",
        source: "npm-package",
        reason: "version_mismatch"
      });
    }
  });

  it("reports host-specific remediation for musl, ephemeral npx caches, and hanging probe timeouts", async () => {
    const muslReport = buildNativeDiagnosticsReport({
      host: "docker",
      platform: "linux",
      arch: "x64",
      libc: "musl",
      execPath: "/usr/bin/node",
      env: { NODETOOL_HOST: "docker" },
      versions: { node: "22.14.0" },
      resolvePackageDir: () => null,
      ...vfsOps({ files: new Map([["/usr/bin/node", "#!/bin/sh\n"]]), dirs: new Set(["/usr/bin"]) })
    });
    expect(muslReport.distribution).toBe("docker");
    expect(muslReport.services["nodetool-daemon"]).toMatchObject({
      status: "unavailable",
      reason: "incompatible_platform"
    });

    const npxDaemonDir = "/home/user/.npm/_npx/12345/node_modules/@nodetool-ai/daemon-linux-x64";
    const npxVfs = mergeVfs(makeDaemonPkgFiles(npxDaemonDir, "@nodetool-ai/daemon-linux-x64"), {
      files: new Map<string, string>([["/usr/bin/node", "#!/bin/sh\n"]]),
      dirs: new Set<string>(["/usr/bin"])
    });
    const npxReport = buildNativeDiagnosticsReport({
      host: "npx",
      platform: "linux",
      arch: "x64",
      libc: "glibc",
      execPath: "/usr/bin/node",
      env: { HOME: "/home/user" },
      versions: { node: "22.14.0" },
      resolvePackageDir: (pkg) => (pkg === "@nodetool-ai/daemon-linux-x64" ? npxDaemonDir : null),
      ...vfsOps(npxVfs)
    });
    expect(npxReport.services["nodetool-mcp-relay"]).toMatchObject({
      status: "unavailable",
      reason: "ephemeral_cache_excluded"
    });

    const hanging = await probeService("sidecar-node", process.execPath, {
      timeoutMs: 120,
      runner: (opts) =>
        import("../src/process.js").then(({ runOneShotProcess }) =>
          runOneShotProcess({
            ...opts,
            args: ["-e", "setTimeout(() => {}, 30000)"]
          })
        )
    });
    expect(hanging).toMatchObject({
      service: "sidecar-node",
      ok: false,
      timedOut: true,
      parsedVersion: null,
      errorCode: "timeout"
    });
  });
});
