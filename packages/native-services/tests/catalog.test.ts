import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  binaryFilename,
  bundleDirName,
  FAMILY_IDS,
  familyDescription,
  familyExecutablesForTarget,
  familyStageProtocolVersions,
  getFamilySpec,
  getServiceSpec,
  isFamilyId,
  isServiceId,
  isSupportedTargetForFamily,
  isSupportedTargetForService,
  listFamilies,
  listServices,
  NATIVE_SERVICES_CATALOG,
  NOTICES_FILE,
  platformKey,
  platformPackageDirName,
  platformPackageName,
  SERVICE_IDS,
  serviceStageProtocolVersion
} from "../src/catalog.js";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(TESTS_DIR, "..");
const REPO_ROOT = resolve(PKG_ROOT, "..", "..");

interface ReleaseNativeServiceEntry {
  readonly id: string;
  readonly packagePrefix: string;
  readonly bundlePrefix: string;
  readonly hostPackage: string;
  readonly hostDir: string;
  readonly platformsFile: string;
  readonly repoDirectory: string;
  readonly executables: readonly string[];
  readonly dataFiles: readonly string[];
  readonly description: (target: string) => string;
  readonly readmeBody: string;
  readonly manifestExtras: Readonly<Record<string, number | string | boolean>>;
}

interface ReleaseNativeServicesModule {
  readonly NATIVE_SERVICES: readonly ReleaseNativeServiceEntry[];
  readonly serviceManifest: (
    serviceOrId: string,
    target: string,
    hostManifest: { readonly version: string; readonly repository: { readonly url: string } }
  ) => Readonly<Record<string, unknown>>;
  readonly servicePackageName: (serviceOrId: string, target: string) => string;
  readonly servicePackageDirName: (serviceOrId: string, target: string) => string;
  readonly serviceBundleDirName: (serviceOrId: string, target: string) => string;
  readonly executablesForTarget: (serviceOrId: string, target: string) => readonly string[];
  readonly supportedTargets: (serviceOrId: string, root?: string) => readonly string[];
}

interface StageNativeServiceModule {
  readonly LINUX_SYMBOL_CEILINGS: Readonly<
    Record<string, { readonly maxGlibc: string; readonly maxGlibcxx: string }>
  >;
}

interface DaemonNoticesModule {
  readonly NOTICES_FILE: string;
}

describe("@nodetool-ai/native-services catalog", () => {
  it("matches scripts/release/native-services.mjs, stage-native-service.mjs, and platforms.json", async () => {
    const releaseMod = (await import(
      pathToFileURL(join(REPO_ROOT, "scripts/release/native-services.mjs")).href
    )) as ReleaseNativeServicesModule;
    const stageMod = (await import(
      pathToFileURL(join(REPO_ROOT, "scripts/release/stage-native-service.mjs")).href
    )) as StageNativeServiceModule;
    const noticesMod = (await import(
      pathToFileURL(join(REPO_ROOT, "scripts/release/daemon-notices.mjs")).href
    )) as DaemonNoticesModule;

    expect(NOTICES_FILE).toBe(noticesMod.NOTICES_FILE);
    expect(FAMILY_IDS).toEqual(releaseMod.NATIVE_SERVICES.map((s) => s.id));

    for (const releaseFamily of releaseMod.NATIVE_SERVICES) {
      expect(isFamilyId(releaseFamily.id)).toBe(true);
      if (!isFamilyId(releaseFamily.id)) {
        continue;
      }
      const catalogFamily = getFamilySpec(releaseFamily.id);
      const releaseTargets = releaseMod.supportedTargets(releaseFamily.id, REPO_ROOT);

      expect(catalogFamily.packagePrefix).toBe(releaseFamily.packagePrefix);
      expect(catalogFamily.bundlePrefix).toBe(releaseFamily.bundlePrefix);
      expect(catalogFamily.hostPackage).toBe(releaseFamily.hostPackage);
      expect(catalogFamily.hostDir).toBe(releaseFamily.hostDir);
      expect(catalogFamily.platformsFile).toBe(releaseFamily.platformsFile);
      expect(catalogFamily.repoDirectory).toBe(releaseFamily.repoDirectory);
      expect(catalogFamily.executables).toEqual(releaseFamily.executables);
      expect(catalogFamily.dataFiles).toEqual(releaseFamily.dataFiles);
      expect(catalogFamily.readmeBody).toBe(releaseFamily.readmeBody);
      expect(catalogFamily.manifestExtras).toEqual(releaseFamily.manifestExtras);
      expect(catalogFamily.targets).toEqual(releaseTargets);
      expect(catalogFamily.linuxSymbolCeilings).toEqual(
        stageMod.LINUX_SYMBOL_CEILINGS[releaseFamily.id]
      );

      for (const target of releaseTargets) {
        const [platform, arch] = target.split("-");
        expect(platform).toBeTruthy();
        expect(arch).toBeTruthy();
        expect(platformPackageName(releaseFamily.id, platform ?? "", arch ?? "")).toBe(
          releaseMod.servicePackageName(releaseFamily.id, target)
        );
        expect(platformPackageDirName(releaseFamily.id, target)).toBe(
          releaseMod.servicePackageDirName(releaseFamily.id, target)
        );
        expect(bundleDirName(releaseFamily.id, target)).toBe(
          releaseMod.serviceBundleDirName(releaseFamily.id, target)
        );
        expect(familyDescription(releaseFamily.id, target)).toBe(
          releaseFamily.description(target)
        );
        expect(familyExecutablesForTarget(releaseFamily.id, target)).toEqual(
          releaseMod.executablesForTarget(releaseFamily.id, target)
        );
      }
    }
  });

  it("declares all 7 services, linux-arm64 family split, protocolVersion, companion assets, and sidecar metadata", () => {
    expect(SERVICE_IDS).toEqual([
      "nodetool-daemon",
      "nodetool-scheduler",
      "nodetool-migrate",
      "nodetool-realtime",
      "nodetool-mcp-relay",
      "nodetool-graph-runner",
      "timeline-document-service"
    ]);
    expect(listFamilies().map((f) => f.id)).toEqual(["daemon", "native-runtime"]);
    expect(listServices().map((s) => s.id)).toEqual(SERVICE_IDS);
    expect(listServices("daemon").map((s) => s.id)).toEqual([
      "nodetool-daemon",
      "nodetool-scheduler",
      "nodetool-migrate",
      "nodetool-realtime",
      "nodetool-mcp-relay"
    ]);
    expect(listServices("native-runtime").map((s) => s.id)).toEqual([
      "nodetool-graph-runner",
      "timeline-document-service"
    ]);

    expect(platformKey("darwin", "arm64")).toBe("darwin-arm64");
    expect(binaryFilename("nodetool-daemon", "win32")).toBe("nodetool-daemon.exe");
    expect(binaryFilename("nodetool-daemon.exe", "win32")).toBe("nodetool-daemon.exe");
    expect(binaryFilename("nodetool-daemon", "linux")).toBe("nodetool-daemon");

    // linux-arm64 split: daemon supported, native-runtime unsupported
    expect(isSupportedTargetForFamily("daemon", "linux", "arm64")).toBe(true);
    expect(isSupportedTargetForFamily("native-runtime", "linux", "arm64")).toBe(false);
    expect(isSupportedTargetForService("nodetool-daemon", "linux", "arm64")).toBe(true);
    expect(isSupportedTargetForService("nodetool-realtime", "linux", "arm64")).toBe(true);
    expect(isSupportedTargetForService("nodetool-graph-runner", "linux", "arm64")).toBe(false);
    expect(isSupportedTargetForService("timeline-document-service", "linux", "arm64")).toBe(false);

    // platformPackageName accepts both family IDs and service IDs
    expect(platformPackageName("nodetool-realtime", "linux", "arm64")).toBe(
      "@nodetool-ai/daemon-linux-arm64"
    );
    expect(platformPackageName("timeline-document-service", "win32", "x64")).toBe(
      "@nodetool-ai/native-runtime-win32-x64"
    );

    // Protocol version and ceilings
    expect(getFamilySpec("daemon").linuxSymbolCeilings).toEqual({
      maxGlibc: "2.28",
      maxGlibcxx: "3.4.25"
    });
    expect(getFamilySpec("native-runtime").linuxSymbolCeilings).toEqual({
      maxGlibc: "2.34",
      maxGlibcxx: "3.4.29"
    });
    expect(getFamilySpec("native-runtime").protocolVersion).toBe(2);
    expect(getServiceSpec("timeline-document-service").protocolVersion).toBe(2);
    expect(getServiceSpec("nodetool-daemon").wireProtocolVersion).toBe(2);
    expect(getServiceSpec("nodetool-daemon").protocolVersion).toBeUndefined();
    expect(getFamilySpec("daemon").manifestExtras).toEqual({});
    expect(serviceStageProtocolVersion("nodetool-daemon")).toBe(2);
    expect(serviceStageProtocolVersion("timeline-document-service")).toBe(2);
    expect(serviceStageProtocolVersion("nodetool-realtime")).toBeUndefined();
    expect(familyStageProtocolVersions("daemon")).toEqual({ "nodetool-daemon": 2 });
    expect(familyStageProtocolVersions("native-runtime")).toEqual({
      "timeline-document-service": 2
    });

    // Daemon wireProtocolVersion matches WIRE_VERSION in packages/daemon-client/src/messages.ts
    const daemonMessagesSrc = readFileSync(
      join(REPO_ROOT, "packages/daemon-client/src/messages.ts"),
      "utf8"
    );
    const wireMatch = /export const WIRE_VERSION\s*=\s*(\d+)/.exec(daemonMessagesSrc);
    expect(wireMatch?.[1]).toBe("2");
    expect(getServiceSpec("nodetool-daemon").wireProtocolVersion).toBe(Number(wireMatch?.[1]));

    // Companion assets and sidecar metadata
    expect(Object.keys(getServiceSpec("nodetool-daemon").companionAssets).sort()).toEqual([
      "descriptors",
      "migrateBinary",
      "migrateBundle"
    ]);
    expect(Object.keys(getServiceSpec("nodetool-graph-runner").companionAssets).sort()).toEqual([
      "guestAssets",
      "guestBundle"
    ]);
    expect(getServiceSpec("nodetool-mcp-relay").excludeEphemeralCaches).toBe(true);
    expect(getServiceSpec("nodetool-mcp-relay").candidateOrder.indexOf("installed-app")).toBeLessThan(
      getServiceSpec("nodetool-mcp-relay").candidateOrder.indexOf("npm-package")
    );
    expect(getServiceSpec("nodetool-daemon").candidateOrder.indexOf("npm-package")).toBeLessThan(
      getServiceSpec("nodetool-daemon").candidateOrder.indexOf("installed-app")
    );
    expect(NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar).toBe("NODETOOL_NODE");
    expect(NATIVE_SERVICES_CATALOG.sidecar.scriptEnvVar).toBe("NT_SIDECAR_SCRIPT");
    expect(NATIVE_SERVICES_CATALOG.sidecar.exitOnStdinCloseFlag).toBe("--exit-on-stdin-close");

    // Type guards reject unknown IDs
    expect(isFamilyId("unknown")).toBe(false);
    expect(isServiceId("unknown")).toBe(false);
  });

  it("keeps package.json zero-dependency, sideEffects-free, and version-aligned with native-runtime", () => {
    const manifest = JSON.parse(readFileSync(join(PKG_ROOT, "package.json"), "utf8")) as {
      readonly name: string;
      readonly version: string;
      readonly type: string;
      readonly sideEffects: boolean;
      readonly dependencies?: Record<string, string>;
      readonly optionalDependencies?: Record<string, string>;
      readonly exports: Record<string, unknown>;
      readonly files: readonly string[];
    };
    const nativeRuntimeManifest = JSON.parse(
      readFileSync(join(REPO_ROOT, "packages/native-runtime/package.json"), "utf8")
    ) as { readonly version: string };

    expect(manifest.name).toBe("@nodetool-ai/native-services");
    expect(manifest.version).toBe(nativeRuntimeManifest.version);
    expect(manifest.type).toBe("module");
    expect(manifest.sideEffects).toBe(false);
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.optionalDependencies).toBeUndefined();
    expect(Object.keys(manifest.exports)).toEqual(
      expect.arrayContaining([
        ".",
        "./catalog",
        "./backend-selection",
        "./locator",
        "./process",
        "./catalog.json"
      ])
    );
    expect(manifest.files).toContain("catalog.json");
    expect(manifest.files).toContain("dist");
  });

  it("keeps src/catalog.ts and compiled dist/catalog.js strictly browser-safe (zero node: imports)", () => {
    const srcCatalog = readFileSync(join(PKG_ROOT, "src/catalog.ts"), "utf8");
    expect(srcCatalog).not.toMatch(/["']node:/);
    expect(srcCatalog).not.toMatch(/\bprocess\./);

    const distCatalogPath = join(PKG_ROOT, "dist/catalog.js");
    expect(existsSync(distCatalogPath), `Expected compiled ${distCatalogPath} to exist`).toBe(true);
    const distCatalog = readFileSync(distCatalogPath, "utf8");
    expect(distCatalog).not.toMatch(/["']node:/);
    expect(distCatalog).not.toMatch(/\brequire\s*\(/);
    expect(distCatalog).not.toMatch(/\bprocess\./);
    expect(distCatalog).toContain("../catalog.json");
  });

  it("keeps daemon npm platform manifests unchanged when wireProtocolVersion is declared", async () => {
    const releaseMod = (await import(
      pathToFileURL(join(REPO_ROOT, "scripts/release/native-services.mjs")).href
    )) as ReleaseNativeServicesModule;
    const hostManifest = {
      version: "0.8.21",
      repository: { url: "https://github.com/nodetool-ai/nodetool.git" }
    };
    const daemonManifest = releaseMod.serviceManifest("daemon", "linux-x64", hostManifest);
    expect(daemonManifest).not.toHaveProperty("protocolVersion");
    expect(daemonManifest).not.toHaveProperty("wireProtocolVersion");

    const runtimeManifest = releaseMod.serviceManifest("native-runtime", "linux-x64", hostManifest);
    expect(runtimeManifest["protocolVersion"]).toBe(2);
  });
});
