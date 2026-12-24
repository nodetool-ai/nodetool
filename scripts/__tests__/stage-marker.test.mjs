import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parsePeImports,
  resolveStageMarkerMetadata,
  STAGE_MARKER_FILE,
  STAGE_MARKER_SCHEMA_VERSION,
  stageDaemon,
  verifyLinuxSymbolCeilings,
  verifyMacMinOs,
  writeStageMarker
} from "../../electron/scripts/stage-daemon.mjs";
import {
  buildAndStageNativeService,
  LINUX_SYMBOL_CEILINGS
} from "../release/stage-native-service.mjs";
import {
  NATIVE_SERVICES_CATALOG,
  NOTICES_FILE,
  serviceBundleDirName,
  servicePackageDirName,
  writeNativeServicePackages
} from "../release/native-services.mjs";
import { familyStageProtocolVersions } from "../../packages/native-services/dist/catalog.js";

const REPO = resolve(import.meta.dirname, "../..");
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function readDaemonWireVersionFromMessages() {
  const src = readFileSync(join(REPO, "packages/daemon-client/src/messages.ts"), "utf8");
  const match = /export const WIRE_VERSION\s*=\s*(\d+)/.exec(src);
  if (!match?.[1]) {
    throw new Error("Could not parse WIRE_VERSION from packages/daemon-client/src/messages.ts");
  }
  return Number(match[1]);
}

function assertNoHashFields(marker, rawText) {
  const keys = Object.keys(marker);
  for (const key of keys) {
    expect(key.toLowerCase()).not.toMatch(/sha|hash|digest|checksum|integrity/);
  }
  expect(rawText.toLowerCase()).not.toMatch(/\b(sha256|sha512|hashes|checksums|digests)\b/);
}

describe("extended .nodetool-staged metadata (F19, D3, ASTRA-12)", () => {
  it("keeps daemon wire protocol 2 consistent across messages.ts, catalog.json, familyStageProtocolVersions, and stage marker metadata", () => {
    const wireVersion = readDaemonWireVersionFromMessages();
    expect(wireVersion).toBe(2);
    expect(NATIVE_SERVICES_CATALOG.services["nodetool-daemon"].wireProtocolVersion).toBe(wireVersion);
    expect(familyStageProtocolVersions("daemon")).toEqual({ "nodetool-daemon": wireVersion });
    expect(familyStageProtocolVersions("native-runtime")).toEqual({ "timeline-document-service": 2 });

    const daemonMeta = resolveStageMarkerMetadata("daemon", { repoRoot: REPO });
    expect(daemonMeta.protocolVersions).toEqual({ "nodetool-daemon": wireVersion });
    expect(daemonMeta.protocolVersions).toEqual(familyStageProtocolVersions("daemon"));

    const runtimeMeta = resolveStageMarkerMetadata("native-runtime", { repoRoot: REPO });
    expect(runtimeMeta.protocolVersions).toEqual({ "timeline-document-service": 2 });
    expect(runtimeMeta.protocolVersions).toEqual(familyStageProtocolVersions("native-runtime"));
  });

  it("writes structured metadata with schemaVersion, family, version, target, protocolVersions, noticesFile and zero hash fields", () => {
    const dir = makeRoot("stage-marker-unit-");
    const written = writeStageMarker(dir, {
      family: "native-runtime",
      version: "0.8.21",
      target: "linux-x64",
      protocolVersions: { "timeline-document-service": 2 },
      noticesFile: NOTICES_FILE,
      // Even if a caller attempts to attach hashes, writeStageMarker omits them.
      sha256: "deadbeef",
      hashes: { "nodetool-graph-runner": "cafebabe" }
    });

    const rawText = readFileSync(join(dir, STAGE_MARKER_FILE), "utf8");
    const parsed = JSON.parse(rawText);
    expect(parsed).toEqual({
      schemaVersion: STAGE_MARKER_SCHEMA_VERSION,
      stagedBy: "nodetool",
      family: "native-runtime",
      version: "0.8.21",
      target: "linux-x64",
      protocolVersions: { "timeline-document-service": 2 },
      noticesFile: NOTICES_FILE
    });
    expect(written).toEqual(parsed);
    assertNoHashFields(parsed, rawText);
  });

  it("maps legacy { service } callers onto family while retaining full structured schema", () => {
    const dir = makeRoot("stage-marker-legacy-");
    writeStageMarker(dir, { service: "daemon" });
    const rawText = readFileSync(join(dir, STAGE_MARKER_FILE), "utf8");
    const parsed = JSON.parse(rawText);
    expect(parsed).toEqual({
      schemaVersion: 1,
      stagedBy: "nodetool",
      family: "daemon",
      version: null,
      target: null,
      protocolVersions: {},
      noticesFile: NOTICES_FILE
    });
    assertNoHashFields(parsed, rawText);
  });

  it("records structured daemon metadata with protocolVersions['nodetool-daemon'] === 2 from stageDaemon() and zero hashes", () => {
    const root = makeRoot("stage-daemon-meta-");
    const src = join(root, "daemon-src");
    const stageDir = join(root, "daemon-stage");
    mkdirSync(join(src, "modules"), { recursive: true });
    writeFileSync(join(src, "nodetool-daemon"), "#!/bin/sh\n");
    writeFileSync(join(src, "modules", "descriptors.json"), "{}");
    writeFileSync(join(src, "modules", "migrate.bin"), "bin");

    const daemonHostVersion = JSON.parse(
      readFileSync(join(REPO, "packages/daemon-client/package.json"), "utf8")
    ).version;
    const wireVersion = readDaemonWireVersionFromMessages();

    stageDaemon({
      sourceDir: src,
      stageDir,
      repoRoot: root,
      platform: "darwin",
      expectedArch: "x86_64",
      bundleLibs: false
    });

    const rawText = readFileSync(join(stageDir, STAGE_MARKER_FILE), "utf8");
    const parsed = JSON.parse(rawText);
    expect(parsed).toEqual({
      schemaVersion: 1,
      stagedBy: "nodetool",
      family: "daemon",
      version: daemonHostVersion,
      target: "darwin-x64",
      protocolVersions: { "nodetool-daemon": wireVersion },
      noticesFile: NOTICES_FILE
    });
    expect(parsed.protocolVersions["nodetool-daemon"]).toBe(2);
    assertNoHashFields(parsed, rawText);
  });

  it("records extended metadata including protocolVersions for both daemon and native-runtime in buildAndStageNativeService()", () => {
    const root = makeRoot("stage-native-service-meta-");
    const wireVersion = readDaemonWireVersionFromMessages();
    const prebuiltDaemon = join(root, "prebuilt-daemon");
    mkdirSync(join(prebuiltDaemon, "modules"), { recursive: true });
    for (const exe of NATIVE_SERVICES_CATALOG.families.daemon.executables) {
      writeFileSync(join(prebuiltDaemon, exe), "#!/bin/sh\n");
    }
    writeFileSync(join(prebuiltDaemon, "modules", "descriptors.json"), "{}");
    writeFileSync(join(prebuiltDaemon, "modules", "migrate.bin"), "bin");

    const daemonStage = join(root, "out-daemon");
    buildAndStageNativeService({
      service: "daemon",
      stageDir: daemonStage,
      prebuiltDir: prebuiltDaemon,
      repoRoot: root,
      platform: "linux",
      arch: "aarch64",
      version: "1.2.3",
      bundleLibs: false,
      strip: false
    });
    const daemonRaw = readFileSync(join(daemonStage, STAGE_MARKER_FILE), "utf8");
    const daemonMarker = JSON.parse(daemonRaw);
    expect(daemonMarker).toEqual({
      schemaVersion: 1,
      stagedBy: "nodetool",
      family: "daemon",
      version: "1.2.3",
      target: "linux-arm64",
      protocolVersions: { "nodetool-daemon": wireVersion },
      noticesFile: NOTICES_FILE
    });
    expect(daemonMarker.protocolVersions["nodetool-daemon"]).toBe(2);
    assertNoHashFields(daemonMarker, daemonRaw);

    const prebuiltRuntime = join(root, "prebuilt-runtime");
    mkdirSync(prebuiltRuntime, { recursive: true });
    for (const exe of NATIVE_SERVICES_CATALOG.families["native-runtime"].executables) {
      writeFileSync(join(prebuiltRuntime, exe), "#!/bin/sh\n");
    }

    const runtimeStage = join(root, "out-runtime");
    buildAndStageNativeService({
      service: "native-runtime",
      stageDir: runtimeStage,
      prebuiltDir: prebuiltRuntime,
      repoRoot: root,
      platform: "linux",
      arch: "x64",
      version: "1.2.3",
      bundleLibs: false,
      strip: false
    });
    const runtimeRaw = readFileSync(join(runtimeStage, STAGE_MARKER_FILE), "utf8");
    const runtimeMarker = JSON.parse(runtimeRaw);
    expect(runtimeMarker).toEqual({
      schemaVersion: 1,
      stagedBy: "nodetool",
      family: "native-runtime",
      version: "1.2.3",
      target: "linux-x64",
      protocolVersions: { "timeline-document-service": 2 },
      noticesFile: NOTICES_FILE
    });
    assertNoHashFields(runtimeMarker, runtimeRaw);
  });

  it("keeps .nodetool-staged excluded from published npm platform packages and keeps portable validators intact", () => {
    const root = makeRoot("stage-marker-npm-exclude-");
    writeFileSync(join(root, "LICENSE.txt"), readFileSync(join(REPO, "LICENSE.txt")));
    mkdirSync(join(root, "packages/native-runtime"), { recursive: true });
    writeFileSync(
      join(root, "packages/native-runtime/package.json"),
      readFileSync(join(REPO, "packages/native-runtime/package.json"))
    );
    writeFileSync(
      join(root, "packages/native-runtime/platforms.json"),
      readFileSync(join(REPO, "packages/native-runtime/platforms.json"))
    );
    const bundles = join(root, "bundles");
    const bundleDir = join(bundles, serviceBundleDirName("native-runtime", "linux-x64"));
    mkdirSync(bundleDir, { recursive: true });
    writeFileSync(join(bundleDir, "nodetool-graph-runner"), "bin");
    writeFileSync(join(bundleDir, "timeline-document-service"), "bin");
    writeFileSync(join(bundleDir, NOTICES_FILE), "notices");
    writeStageMarker(bundleDir, {
      ...resolveStageMarkerMetadata("native-runtime", { repoRoot: REPO }),
      target: "linux-x64"
    });

    writeNativeServicePackages({ service: "native-runtime", bundles, root, only: "linux-x64" });
    const pkgBin = join(root, "packages", servicePackageDirName("native-runtime", "linux-x64"), "bin");
    expect(existsSync(join(pkgBin, "nodetool-graph-runner"))).toBe(true);
    expect(existsSync(join(pkgBin, STAGE_MARKER_FILE))).toBe(false);

    // Portable validators and family ceilings remain intact.
    expect(LINUX_SYMBOL_CEILINGS).toEqual({
      daemon: { maxGlibc: "2.28", maxGlibcxx: "3.4.25" },
      "native-runtime": { maxGlibc: "2.34", maxGlibcxx: "3.4.29" }
    });
    expect(typeof verifyMacMinOs).toBe("function");
    expect(typeof verifyLinuxSymbolCeilings).toBe("function");
    expect(parsePeImports(Buffer.alloc(16))).toEqual([]);
  });
});
