/**
 * Browser-safe declarative catalog of NodeTool's native service binaries,
 * platform package families, companion assets, and sidecar metadata.
 *
 * Imports `../catalog.json` statically with zero `node:` built-in imports.
 */
import rawCatalog from "../catalog.json" with { type: "json" };

/** Published npm platform package family identifier. */
export type NativeServiceFamilyId = "daemon" | "native-runtime" | "document-cores";

/** Canonical identifier for each native service executable. */
export type ServiceId =
  | "nodetool-daemon"
  | "nodetool-scheduler"
  | "nodetool-migrate"
  | "nodetool-realtime"
  | "nodetool-graph-runner";

/** Operating system identifier used in target keys. */
export type TargetPlatform = "darwin" | "linux" | "win32";

/** CPU architecture identifier used in target keys. */
export type TargetArch = "arm64" | "x64";

/** Published `<platform>-<arch>` target key. */
export type TargetKey =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-arm64"
  | "linux-x64"
  | "win32-x64";

/** Ordered candidate step listed per service in `catalog.json`. */
export type CandidateKind =
  | "explicit"
  | "env"
  | "managed-host"
  | "adjacent"
  | "macos-helpers"
  | "npm-package"
  | "installed-app"
  | "dev-build";

/** Provenance source reported by `ResolvedService`. */
export type ResolutionSource =
  | "explicit"
  | "env"
  | "managed-host"
  | "adjacent"
  | "npm-package"
  | "installed-app"
  | "dev-build";

/** Typed failure reason reported when a service resolves as `invalid` or `unavailable`. */
export type ResolutionFailureReason =
  | "invalid_override"
  | "not_executable"
  | "missing_asset"
  | "version_mismatch"
  | "protocol_mismatch"
  | "ephemeral_cache_excluded"
  | "unsupported_target"
  | "not_installed"
  | "incompatible_platform";

/** Filesystem entry kind expected for a companion asset. */
export type CompanionAssetKind = "file" | "directory" | "executable";

/** Declarative specification of one companion asset validated with a service binary. */
export interface CompanionAssetSpec {
  readonly relativePaths: readonly string[];
  readonly hostRelativePaths?: readonly string[];
  readonly required: boolean;
  readonly kind: CompanionAssetKind;
}

/** Maximum ELF symbol versions permitted on Linux builds of a family. */
export interface LinuxSymbolCeilings {
  readonly maxGlibc: string;
  readonly maxGlibcxx: string;
}

/** Declarative metadata for one published npm platform package family. */
export interface NativeServiceFamilySpec {
  readonly id: NativeServiceFamilyId;
  readonly packagePrefix: string;
  readonly bundlePrefix: string;
  readonly hostPackage: string;
  readonly hostDir: string;
  readonly platformsFile: string;
  readonly repoDirectory: string;
  readonly targets: readonly TargetKey[];
  readonly executables: readonly string[];
  readonly dataFiles: readonly string[];
  readonly hostAssets: readonly string[];
  readonly sharedLibDir?: string;
  readonly linuxLibc: "glibc";
  readonly linuxSymbolCeilings?: LinuxSymbolCeilings;
  readonly macosMinOs?: string;
  readonly protocolVersion?: number;
  readonly descriptionTemplate: string;
  readonly readmeBody: string;
  readonly manifestExtras: Readonly<Record<string, number | string | boolean>>;
}

/** Native desktop app target metadata for installed-app and dev-build lookup. */
export interface InstalledAppTargetSpec {
  readonly appBundle: string;
  readonly windowsDir: string;
  readonly nativeDir: string;
  readonly buildDirs: readonly string[];
}

/** Declarative metadata for one native service binary. */
export interface NativeServiceSpec {
  readonly id: ServiceId;
  readonly family: NativeServiceFamilyId;
  readonly executable: string;
  readonly overrideEnvVars: readonly string[];
  readonly disableEnvVar?: string;
  readonly guestBundleEnvVar?: string;
  readonly protocolVersion?: number;
  readonly wireProtocolVersion?: number;
  readonly candidateOrder: readonly CandidateKind[];
  readonly excludeEphemeralCaches: boolean;
  readonly companionAssets: Readonly<Record<string, CompanionAssetSpec>>;
  readonly installedAppPaths?: Readonly<Partial<Record<TargetPlatform, readonly string[]>>>;
  readonly installedAppTargets?: Readonly<Record<string, InstalledAppTargetSpec>>;
  readonly standaloneDevBuildDirs?: readonly string[];
}

/** Declarative metadata for the Node.js provider sidecar runtime. */
export interface SidecarCatalogSpec {
  readonly nodeEnvVar: string;
  readonly scriptEnvVar: string;
  readonly bundledBackendEnvVar: string;
  readonly tokenEnvVar: string;
  readonly urlEnvVar: string;
  readonly exitOnStdinCloseFlag: string;
  readonly scriptFilename: string;
  readonly bundledNodeRelativePaths: Readonly<Record<TargetPlatform, string>>;
  readonly devScriptRelativePath: string;
}

/** Root shape of `packages/native-services/catalog.json`. */
export interface NativeServicesCatalog {
  readonly schemaVersion: 1;
  readonly noticesFile: string;
  readonly sidecar: SidecarCatalogSpec;
  readonly families: Readonly<Record<NativeServiceFamilyId, NativeServiceFamilySpec>>;
  readonly services: Readonly<Record<ServiceId, NativeServiceSpec>>;
}

/** Canonical frozen catalog loaded statically from `catalog.json`. */
export const NATIVE_SERVICES_CATALOG: NativeServicesCatalog =
  // SAFETY: `rawCatalog` is `packages/native-services/catalog.json`, validated by
  // catalog tests. Consumers with `resolveJsonModule: true` widen JSON literals.
  rawCatalog as NativeServicesCatalog;

/** Filename of the bundled third-party license notices file inside staged bundles. */
export const NOTICES_FILE: string = NATIVE_SERVICES_CATALOG.noticesFile;

/** Ordered list of all published native service family IDs. */
export const FAMILY_IDS: readonly NativeServiceFamilyId[] = Object.freeze([
  "daemon",
  "native-runtime",
  "document-cores"
]);

/** Ordered list of all native service IDs. */
export const SERVICE_IDS: readonly ServiceId[] = Object.freeze([
  "nodetool-daemon",
  "nodetool-scheduler",
  "nodetool-migrate",
  "nodetool-realtime",
  "nodetool-graph-runner"
]);

const FAMILY_ID_SET: ReadonlySet<string> = new Set(FAMILY_IDS);
const SERVICE_ID_SET: ReadonlySet<string> = new Set(SERVICE_IDS);

/** Return true when `value` is a known `NativeServiceFamilyId`. */
export function isFamilyId(value: string): value is NativeServiceFamilyId {
  return FAMILY_ID_SET.has(value);
}

/** Return true when `value` is a known `ServiceId`. */
export function isServiceId(value: string): value is ServiceId {
  return SERVICE_ID_SET.has(value);
}

/** Format a `<platform>-<arch>` target key (for example `"darwin-arm64"`). */
export function platformKey(platform: string, arch: string): string {
  return `${platform}-${arch}`;
}

/** Return the platform executable filename, appending `.exe` on `win32` (leaving `.node` addons unchanged). */
export function binaryFilename(executable: string, platform: string): string {
  if (platform === "win32") {
    const lower = executable.toLowerCase();
    return lower.endsWith(".exe") || lower.endsWith(".node") ? executable : `${executable}.exe`;
  }
  return executable;
}

/** Look up a native service family specification by family ID. */
export function getFamilySpec(familyId: NativeServiceFamilyId): NativeServiceFamilySpec {
  const family = NATIVE_SERVICES_CATALOG.families[familyId];
  if (!family) {
    throw new Error(
      `Unknown native service family: ${String(familyId)} (expected one of: ${FAMILY_IDS.join(", ")})`
    );
  }
  return family;
}

/** Look up a native service specification by service ID. */
export function getServiceSpec(serviceId: ServiceId): NativeServiceSpec {
  const service = NATIVE_SERVICES_CATALOG.services[serviceId];
  if (!service) {
    throw new Error(
      `Unknown native service: ${String(serviceId)} (expected one of: ${SERVICE_IDS.join(", ")})`
    );
  }
  return service;
}

/** List all native service families in canonical catalog order. */
export function listFamilies(): readonly NativeServiceFamilySpec[] {
  return FAMILY_IDS.map((id) => NATIVE_SERVICES_CATALOG.families[id]);
}

/** List all native services, optionally filtered to one family. */
export function listServices(familyId?: NativeServiceFamilyId): readonly NativeServiceSpec[] {
  const all = SERVICE_IDS.map((id) => NATIVE_SERVICES_CATALOG.services[id]);
  if (familyId === undefined) {
    return all;
  }
  return all.filter((service) => service.family === familyId);
}

/** Return true when `familyId` publishes a platform package for `<platform>-<arch>`. */
export function isSupportedTargetForFamily(
  familyId: NativeServiceFamilyId,
  platform: string,
  arch: string
): boolean {
  const key = platformKey(platform, arch);
  const targets: readonly string[] = getFamilySpec(familyId).targets;
  return targets.includes(key);
}

/** Return true when `serviceId`'s family publishes a platform package for `<platform>-<arch>`. */
export function isSupportedTargetForService(
  serviceId: ServiceId,
  platform: string,
  arch: string
): boolean {
  const service = getServiceSpec(serviceId);
  return isSupportedTargetForFamily(service.family, platform, arch);
}

/** Return the npm platform package name (`@nodetool-ai/<prefix>-<platform>-<arch>`). */
export function platformPackageName(
  familyOrServiceId: NativeServiceFamilyId | ServiceId,
  platform: string,
  arch: string
): string {
  const family = isFamilyId(familyOrServiceId)
    ? getFamilySpec(familyOrServiceId)
    : getFamilySpec(getServiceSpec(familyOrServiceId).family);
  return `@nodetool-ai/${family.packagePrefix}-${platformKey(platform, arch)}`;
}

/** Return the workspace/release directory name (`<packagePrefix>-<target>`) for a family target. */
export function platformPackageDirName(
  familyId: NativeServiceFamilyId,
  target: string
): string {
  return `${getFamilySpec(familyId).packagePrefix}-${target}`;
}

/** Return the staged bundle directory name (`<bundlePrefix>-<target>`) for a family target. */
export function bundleDirName(
  familyId: NativeServiceFamilyId,
  target: string
): string {
  return `${getFamilySpec(familyId).bundlePrefix}-${target}`;
}

/** Render the published npm package description for a family and target. */
export function familyDescription(
  familyId: NativeServiceFamilyId,
  target: string
): string {
  return getFamilySpec(familyId).descriptionTemplate.replaceAll("{target}", target);
}

/** Return the target-suffixed executable filenames shipped by a family. */
export function familyExecutablesForTarget(
  familyId: NativeServiceFamilyId,
  target: string
): readonly string[] {
  const platform = target.split("-")[0] ?? "";
  return getFamilySpec(familyId).executables.map((name) => binaryFilename(name, platform));
}

/**
 * Return the protocol version recorded in staging metadata for a single service,
 * reading either npm manifest `protocolVersion` or daemon `wireProtocolVersion`.
 */
export function serviceStageProtocolVersion(serviceId: ServiceId): number | undefined {
  const service = getServiceSpec(serviceId);
  return service.protocolVersion ?? service.wireProtocolVersion;
}

/** Protocol versions recorded in `.nodetool-staged` metadata keyed by service ID. */
export type StageProtocolVersionsMap = Readonly<Record<string, number>>;

/**
 * Collect the map of `{ [serviceId]: protocolVersion }` recorded in `.nodetool-staged`
 * metadata for a family, combining both `protocolVersion` and `wireProtocolVersion`
 * without altering npm platform package `manifestExtras`.
 */
export function familyStageProtocolVersions(
  familyId: NativeServiceFamilyId
): StageProtocolVersionsMap {
  const entries = new Map<ServiceId, number>();
  for (const service of listServices(familyId)) {
    const version = service.protocolVersion ?? service.wireProtocolVersion;
    if (version !== undefined) {
      entries.set(service.id, version);
    }
  }
  return Object.fromEntries(entries);
}
