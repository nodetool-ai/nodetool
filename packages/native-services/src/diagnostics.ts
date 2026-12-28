/**
 * Shared read-only diagnostics and opt-in bounded binary probing for NodeTool's
 * native services, backend selection, and running daemon state.
 *
 * Zero external dependencies. Default diagnostics never start or retire a
 * daemon, never open a document session, never install packages, never create
 * files or directories, never modify configuration, and never emit secrets,
 * credentials, raw env override paths, raw live database/data-dir paths,
 * unvalidated live daemon versions, unknown capability strings, raw probe
 * stdout/stderr, or raw `Error.message` strings.
 */
import { realpathSync } from "node:fs";
import { posix as posixPath, win32 as win32Path } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getFamilySpec,
  getServiceSpec,
  NATIVE_SERVICES_CATALOG,
  platformKey,
  platformPackageName,
  SERVICE_IDS,
  type NativeServiceFamilyId,
  type ResolutionFailureReason,
  type ServiceId
} from "./catalog.js";
import {
  DAEMON_TRIGGERS_CAPABILITY,
  evaluateBackendSelection,
  extractServerMultiTenantFlags,
  isPostgresConnectionUrl,
  LOCAL_DAEMON_OWNER_ID,
  selectLocalDbBackend,
  type ConfiguredUsersStatus,
  type InstalledBackendEligibility,
  type LiveDaemonObservation,
  type LocalDbBackendDecision,
  type LocalSecretStoreBackend,
  type ObservedLiveBackendOwnership,
  type ServerDatabaseBackend,
  type TriggersBackendMode
} from "./backend-selection.js";
import {
  detectLinuxLibc,
  isEphemeralAppImagePath,
  isEphemeralCachePath,
  readConfiguredUserIdsReadOnly,
  resolveHostAnchorMetadata,
  resolveHostPackageVersion,
  resolveService,
  resolveSidecarNode,
  type HostAnchorMetadata,
  type InstalledAppTargetId,
  type LinuxLibc,
  type ResolvedService,
  type ResolvedServiceFound,
  type ResolvedServiceInvalid,
  type ResolvedServiceUnavailable,
  type ResolvedSidecarNode,
  type ResolveServiceOptions
} from "./locator.js";
import {
  clampTimeoutMs,
  runOneShotProcess,
  type ChildProcessEnv,
  type OneShotProcessOptions,
  type OneShotProcessResult
} from "./process.js";

/** Schema version for `NativeDiagnosticsReport`. */
export const NATIVE_DIAGNOSTICS_SCHEMA_VERSION = 1 as const;

/** Default bounded timeout in milliseconds for opt-in `--probe` executions. */
export const DEFAULT_PROBE_TIMEOUT_MS = 3_000;

/** Hard upper bound in milliseconds for opt-in `--probe` executions. */
export const MAX_PROBE_TIMEOUT_MS = 10_000;

const MAX_PROBE_OUTPUT_BYTES = 8 * 1024;

/**
 * Explicit allowlist of known NodeTool daemon wire capability identifiers
 * (`packages/daemon-client/src/messages.ts` + `native/daemon/wire/include/nodetool/daemon/wire/messages.h`).
 * Unknown or arbitrary capability strings from a live daemon are dropped (`ASTRA2-15`).
 */
export const KNOWN_DAEMON_CAPABILITIES: readonly string[] = Object.freeze([
  "assets.discard.v1",
  "assets.localPath.v1",
  "assets.manage.v1",
  "assets.text.v1",
  "assets.unified.v1",
  "assets.write.v1",
  "changes.v1",
  "documents.core.v1",
  "documents.draft-assets.v1",
  "documents.lifecycle.v1",
  "documents.ops.v1",
  "documents.versions.v1",
  "documents.versions.v2",
  "mutations.v1",
  "projects.create.v1",
  "projects.write.v1",
  "rows.generic.v1",
  "rows.read.v1",
  "rows.replace_refs.v1",
  "rows.write.v1",
  "runs.traces.v1",
  "secrets.if_absent.v1",
  "secrets.v1",
  "settings.v1",
  "sql.v1",
  "sql.vectors.v1",
  "store.generic.v1",
  "triggers.v1",
  "workflows.examples.v1"
]);

const KNOWN_DAEMON_CAPABILITY_SET: ReadonlySet<string> = new Set(KNOWN_DAEMON_CAPABILITIES);

/** Host classification reported in diagnostics, aligned with `NODETOOL_HOST`. */
export type DiagnosticHostKind = "desktop" | "cli" | "npx" | "source" | "docker" | "unknown";

/** Distribution layout detected for the current host process. */
export type DiagnosticDistributionKind =
  | "electron-bundle"
  | "native-app"
  | "flatpak"
  | "appimage"
  | "npm-global"
  | "npx-ephemeral"
  | "bundled-backend"
  | "docker"
  | "source-checkout"
  | "unknown";

/** Target operating system, CPU architecture, target key, and Linux libc. */
export interface DiagnosticTarget {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly key: string;
  readonly libc: LinuxLibc | "not-applicable";
}

/** Selected database backend mode. */
export type DatabaseBackendMode = ServerDatabaseBackend;

/** Selected local secret store backend mode. */
export type SecretsBackendMode = LocalSecretStoreBackend | "unknown";

/** Selected trigger backend mode reported in diagnostics. */
export type DiagnosticTriggersBackendMode = TriggersBackendMode | "unknown";

/** Re-export trigger backend mode for diagnostic consumers. */
export type { TriggersBackendMode };

/** Active backend choice with a structured reason (never contains secret values). */
export interface BackendSelectionEntry<Mode extends string> {
  readonly mode: Mode;
  readonly reason: string;
}

/**
 * Active backend selections delegating directly to `@nodetool-ai/native-services/backend-selection`,
 * cleanly separating `installedEligibility` from `observedLiveOwnership`.
 */
export interface DiagnosticBackendSelection {
  readonly database: BackendSelectionEntry<DatabaseBackendMode>;
  readonly secrets: BackendSelectionEntry<SecretsBackendMode>;
  readonly triggers: BackendSelectionEntry<DiagnosticTriggersBackendMode>;
  readonly localDb: LocalDbBackendDecision;
  readonly installedEligibility: InstalledBackendEligibility;
  readonly observedLiveOwnership: ObservedLiveBackendOwnership;
}

/** Observed state of an already-running local daemon (read-only). */
export type LiveDaemonState =
  | "running"
  | "not-running"
  | "incompatible"
  | "unreachable"
  | "skipped";

/** Fixed enum error/skip code for read-only live daemon inspection. */
export type LiveDaemonErrorCode =
  | "not_running"
  | "incompatible"
  | "connection_failed"
  | "timeout"
  | "inspection_error"
  | "disabled_by_env"
  | "transient_database"
  | "invalid_database"
  | "not_inspected";

/** Mismatch category between selected local configuration and a running daemon. */
export type DaemonMismatchKind =
  | "protocol_mismatch"
  | "version_skew"
  | "missing_capability";

/** Single detected mismatch against the running daemon. */
export interface DaemonMismatchDetail {
  readonly kind: DaemonMismatchKind;
  readonly detail: string;
}

/**
 * Private live daemon identity input supplied by a caller's read-only daemon
 * inspection. Raw `database` and `dataDir` values are compared privately against
 * target paths and are NEVER emitted in public diagnostic reports (`ASTRA2-15`).
 */
export interface LiveDaemonIdentity {
  readonly pid?: number | null;
  readonly protocolVersion?: number | null;
  readonly protocol?: number | null;
  readonly version?: string | null;
  readonly capabilities?: readonly string[];
  readonly database?: string | null;
  readonly dataDir?: string | null;
  readonly databaseMatchesTarget?: boolean | null;
  readonly dataDirMatchesTarget?: boolean | null;
}

/**
 * Strictly validated public running-daemon summary emitted on `daemon.running`
 * (`ASTRA2-15`). Never contains raw `dbPath`, `dataDir`, unvalidated version
 * banners, or arbitrary/unknown capability strings.
 */
export interface DiagnosticRunningDaemon {
  readonly pid: number | null;
  readonly protocolVersion: number | null;
  readonly version: string | null;
  readonly capabilities: readonly string[];
  readonly databaseMatchesTarget: boolean | null;
  readonly dataDirMatchesTarget: boolean | null;
}

/**
 * Structured input result from a caller-provided read-only live daemon check.
 * Accepts only fixed enum codes and structured welcome fields — never raw
 * `Error.message` text.
 */
export type LiveDaemonProbeResult =
  | { readonly state: "running"; readonly identity: LiveDaemonIdentity }
  | { readonly state: "not-running"; readonly errorCode?: "not_running" }
  | {
      readonly state: "incompatible";
      readonly protocol?: number;
      readonly daemonVersion?: string;
      readonly errorCode?: "incompatible";
    }
  | {
      readonly state: "unreachable";
      readonly errorCode?: "connection_failed" | "timeout" | "inspection_error";
    }
  | {
      readonly state: "skipped";
      readonly errorCode?:
        | "disabled_by_env"
        | "transient_database"
        | "invalid_database"
        | "not_inspected";
    };

/** Running daemon summary and skew indicator in `NativeDiagnosticsReport`. */
export interface DiagnosticDaemonReport {
  readonly state: LiveDaemonState;
  readonly errorCode: LiveDaemonErrorCode | null;
  readonly expectedProtocol: number | null;
  readonly expectedVersion: string | null;
  readonly selectedExecutable: string | null;
  readonly running: DiagnosticRunningDaemon | null;
  readonly mismatch: boolean;
  readonly mismatches: readonly DaemonMismatchDetail[];
  readonly detail: string;
}

/** Host-specific remediation guidance aligned with `@nodetool-ai/protocol/missing-runtime-package`. */
export interface DiagnosticRemediationItem {
  readonly subject: ServiceId | "sidecar-node" | "daemon";
  readonly family: NativeServiceFamilyId | "sidecar";
  readonly reason:
    | ResolutionFailureReason
    | "electron_without_run_as_node"
    | DaemonMismatchKind;
  readonly summary: string;
  readonly managed: string | null;
  readonly bringYourOwn: string | null;
  readonly fallback: string | null;
  readonly restart: string | null;
}

/** Service identifier accepted by `probeService`. */
export type ProbeServiceId = ServiceId | "sidecar-node";

/** Fixed structured error code reported by `ServiceProbeResult`. */
export type ProbeErrorCode =
  | "spawn_error"
  | "timeout"
  | "nonzero_exit"
  | "not_found"
  | "invalid_service";

/**
 * Strictly structured result of one opt-in bounded read-only service probe (`--probe`).
 * Never contains raw stdout, stderr, raw env override paths, or `Error.message`.
 */
export interface ServiceProbeResult {
  readonly service: ProbeServiceId;
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly parsedVersion: string | null;
  readonly errorCode: ProbeErrorCode | null;
}

/** Public redacted service status included in `NativeDiagnosticsReport`. */
export type DiagnosticServiceStatus =
  | (ResolvedServiceFound & { readonly overrideVar?: string })
  | (ResolvedServiceInvalid & { readonly overrideVar?: string })
  | ResolvedServiceUnavailable;

/** Public redacted sidecar Node status included in `NativeDiagnosticsReport`. */
export type DiagnosticSidecarNodeStatus =
  | (Extract<ResolvedSidecarNode, { readonly status: "found" }> & { readonly overrideVar?: string })
  | (Extract<ResolvedSidecarNode, { readonly status: "invalid" }> & { readonly overrideVar?: string })
  | Extract<ResolvedSidecarNode, { readonly status: "unavailable" }>;

/** Injectable process runner for deterministic `probeService` tests. */
export type ProbeRunner = (options: OneShotProcessOptions) => Promise<OneShotProcessResult>;

/** Options for opt-in bounded `probeService` / `probeResolvedServices`. */
export interface ProbeServiceOptions {
  /** Bounded timeout in ms (default 3000, hard cap 10000). */
  readonly timeoutMs?: number;
  /** Parent environment used only to copy safe OS essentials (never secrets). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Target platform for clean env selection (defaults to `process.platform`). */
  readonly platform?: NodeJS.Platform;
  /** Optional abort signal to cancel an in-flight probe. */
  readonly signal?: AbortSignal;
  /** Set true when probing an Electron binary as Node (`ELECTRON_RUN_AS_NODE=1`). */
  readonly requiresRunAsNode?: boolean;
  /** Optional subset of services to probe in `probeResolvedServices`. */
  readonly services?: readonly ProbeServiceId[];
  /** Injectable runner for unit tests (defaults to `runOneShotProcess`). */
  readonly runner?: ProbeRunner;
}

/** Per-family npm resolution anchor passed into `buildNativeDiagnosticsReport`. */
export interface NativeDiagnosticsFamilyAnchor {
  /** Module URL or file path used to anchor `createRequire(...)`. */
  readonly resolveFrom?: string | URL;
  /** Additional candidate anchors searched in order for nested non-hoisted installs. */
  readonly additionalResolveFrom?: readonly (string | URL)[];
  /** Pre-resolved host package root directory (for example `@nodetool-ai/daemon-client`). */
  readonly hostPackageDir?: string;
  /** Expected package version enforced for platform packages in this family. */
  readonly expectedVersion?: string;
  /** Optional family-specific package directory resolver (for host wrappers and unit tests). */
  readonly resolvePackageDir?: (packageName: string) => string | null;
}

/** Options accepted by `buildNativeDiagnosticsReport`. */
export interface NativeDiagnosticsOptions {
  readonly host?: DiagnosticHostKind;
  readonly distribution?: DiagnosticDistributionKind;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly libc?: LinuxLibc;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly execPath?: string;
  readonly versions?: Readonly<Record<string, string | undefined>>;
  readonly home?: string;
  readonly resolveFrom?: string | URL;
  /** Additional candidate anchors searched in order for nested non-hoisted host packages. */
  readonly additionalResolveFrom?: readonly (string | URL)[];
  readonly familyAnchors?: Readonly<Partial<Record<NativeServiceFamilyId, NativeDiagnosticsFamilyAnchor>>>;
  readonly resolvePackageDir?: (packageName: string) => string | null;
  readonly managedHostRoot?: string;
  readonly bundledBackendDir?: string;
  readonly appTarget?: InstalledAppTargetId;
  readonly moduleDir?: string;
  readonly allowSidecarPathFallback?: boolean;
  /** Local user ID used for secret-store daemon eligibility (defaults to `"1"`). */
  readonly userId?: string;
  /** Configured PostgreSQL connection URL override (defaults to `env.DATABASE_URL` when postgres). */
  readonly postgresDatabaseUrl?: string | null;
  /** True when the configured SQLite target is transient (`:memory:` or `""`). */
  readonly transientDatabase?: boolean;
  /** True when the configured local SQLite target is invalid or conflicting. */
  readonly invalidDatabaseTarget?: boolean;
  /** True when Supabase Auth is configured (defaults to `extractServerMultiTenantFlags(env)`). */
  readonly supabaseMode?: boolean;
  /** True when OIDC SSO is configured (defaults to `extractServerMultiTenantFlags(env)`). */
  readonly oidcMode?: boolean;
  /** True when authentication is enforced (defaults to `extractServerMultiTenantFlags(env)`). */
  readonly enforceAuth?: boolean;
  /** Configured API user IDs (any non-`"1"` user or multiple users disable single-user daemon mode). */
  readonly apiUserIds?: readonly string[];
  /** Configured user IDs read from `users.json` (`ASTRA2-14`, alias for `apiUserIds`). */
  readonly configuredUserIds?: readonly string[];
  /** Whether configured users (`users.json`) were read reliably (`"known"` or `"unknown"`, `ASTRA2-14`). */
  readonly configuredUsersStatus?: ConfiguredUsersStatus;
  /** Optional config directory containing `users.json` for read-only multi-user inspection. */
  readonly usersConfigDir?: string;
  /** Optional explicit `users.json` path override for read-only multi-user inspection. */
  readonly usersFile?: string;
  /** Private local target database path used to compute `databaseMatchesTarget` (never emitted). */
  readonly targetDatabasePath?: string | null;
  /** Private local target data directory used to compute `dataDirMatchesTarget` (never emitted). */
  readonly targetDataDir?: string | null;
  /** Explicit override for top-level backend selection entries. */
  readonly backend?: Partial<Pick<DiagnosticBackendSelection, "database" | "secrets" | "triggers">>;
  /** Expected wire protocol version for `nodetool-daemon` skew comparison. */
  readonly expectedDaemonProtocol?: number;
  /** Expected daemon version for `nodetool-daemon` skew comparison. */
  readonly expectedDaemonVersion?: string;
  /** Capabilities expected from a live `nodetool-daemon`. */
  readonly requiredDaemonCapabilities?: readonly string[];
  /** Pre-collected read-only live daemon inspection result. */
  readonly liveDaemon?: LiveDaemonProbeResult;
  /** Optional filesystem overrides for deterministic cross-platform tests. */
  readonly exists?: (filePath: string) => boolean;
  readonly isFile?: (filePath: string) => boolean;
  readonly isDirectory?: (filePath: string) => boolean;
  readonly isExecutable?: (filePath: string) => boolean;
  readonly readFile?: (filePath: string) => string;
}

/** Options accepted by async `collectNativeDiagnostics`. */
export interface CollectNativeDiagnosticsOptions extends NativeDiagnosticsOptions {
  /** Optional read-only async check for an already-running daemon (never starts or retires one). */
  readonly inspectDaemon?: () => Promise<LiveDaemonProbeResult>;
  /** Explicit opt-in for bounded read-only binary probes (`--probe`, default `false`). */
  readonly probe?: boolean;
  /** Bounded timeout in ms for each probe when `probe: true`. */
  readonly probeTimeoutMs?: number;
  /** Optional subset of services to probe when `probe: true`. */
  readonly probeServices?: readonly ProbeServiceId[];
  /** Optional abort signal for opt-in probes. */
  readonly signal?: AbortSignal;
  /** Injectable probe runner for deterministic tests. */
  readonly probeRunner?: ProbeRunner;
}

/** Map of every catalog service ID to its public redacted status. */
export interface DiagnosticServicesMap {
  readonly "nodetool-daemon": DiagnosticServiceStatus;
  readonly "nodetool-scheduler": DiagnosticServiceStatus;
  readonly "nodetool-migrate": DiagnosticServiceStatus;
  readonly "nodetool-realtime": DiagnosticServiceStatus;
  readonly "nodetool-mcp-relay": DiagnosticServiceStatus;
  readonly "nodetool-graph-runner": DiagnosticServiceStatus;
  readonly "timeline-document-service": DiagnosticServiceStatus;
}

/** Versioned, read-only, zero-leak native diagnostics report. */
export interface NativeDiagnosticsReport {
  readonly schemaVersion: typeof NATIVE_DIAGNOSTICS_SCHEMA_VERSION;
  readonly host: DiagnosticHostKind;
  readonly distribution: DiagnosticDistributionKind;
  readonly target: DiagnosticTarget;
  readonly backend: DiagnosticBackendSelection;
  readonly services: DiagnosticServicesMap;
  readonly sidecarNode: DiagnosticSidecarNodeStatus;
  readonly daemon: DiagnosticDaemonReport;
  readonly overridesSet: readonly string[];
  readonly remediation: readonly DiagnosticRemediationItem[];
  readonly probes?: Readonly<Partial<Record<ProbeServiceId, ServiceProbeResult>>>;
}

interface InternalResolvedTargets {
  readonly services: Readonly<Record<ServiceId, ResolvedService>>;
  readonly sidecarNode: ResolvedSidecarNode;
}

interface BuiltDiagnosticsResult {
  readonly report: NativeDiagnosticsReport;
  readonly privateTargets: InternalResolvedTargets;
}

interface PrivateServicesMap {
  readonly "nodetool-daemon": ResolvedService;
  readonly "nodetool-scheduler": ResolvedService;
  readonly "nodetool-migrate": ResolvedService;
  readonly "nodetool-realtime": ResolvedService;
  readonly "nodetool-mcp-relay": ResolvedService;
  readonly "nodetool-graph-runner": ResolvedService;
  readonly "timeline-document-service": ResolvedService;
}

interface ResolvedFamilyResolutionContext {
  readonly hostAnchor: HostAnchorMetadata;
  readonly expectedVersion: string | undefined;
  readonly resolvePackageDir: ((packageName: string) => string | null) | undefined;
}

interface ResolvedConfiguredUsers {
  readonly userIds: readonly string[];
  readonly status: ConfiguredUsersStatus;
}

interface ProbeCommandSpec {
  readonly args: readonly string[];
  readonly acceptExit: (exitCode: number | null, combinedOutput: string) => boolean;
}

/**
 * Private WeakMap linking a public `NativeDiagnosticsReport` to its unredacted
 * local execution targets for opt-in `--probe`. Never enumerable or serialized.
 */
const PRIVATE_REPORT_TARGETS = new WeakMap<NativeDiagnosticsReport, InternalResolvedTargets>();

const CLEAN_PROBE_OS_KEYS: readonly string[] = Object.freeze([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "USERPROFILE"
]);

const ENV_PLACEHOLDER_PREFIX = "<env:";

/** Strict standalone version line (e.g. `v22.14.0` or `0.8.21-rc.1`). */
const STRICT_STANDALONE_VERSION_RE =
  /^v?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|pre|dev|nightly|canary)(?:[.-]\d{1,8})?)?)$/i;

/** Strict known-binary version banner line (e.g. `nodetool-daemon 0.2.1` or `timeline-document-service version 0.8.21`). */
const STRICT_BANNER_VERSION_RE =
  /^(?:nodetool-[a-z-]+|timeline-document-service|node|version)\s+(?:version\s+)?v?(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc|pre|dev|nightly|canary)(?:[.-]\d{1,8})?)?)$/i;

/**
 * Strict SemVer pattern for live daemon version strings (`ASTRA2-15`).
 * Accepts `MAJOR.MINOR.PATCH` with an optional lowercase known prerelease tag
 * and numeric ordinal (e.g. `0.2.1`, `1.2.3-rc.10`). Rejects arbitrary strings,
 * custom prerelease labels, `+build` metadata, banners, and whitespace so
 * adversarial daemons cannot disclose secret canaries through `version`.
 */
const STRICT_LIVE_DAEMON_SEMVER_RE =
  /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})(?:-(?:alpha|beta|rc|pre|dev|nightly)(?:\.(?:0|[1-9]\d{0,7}))?)?$/;

/** Sorted catalog of native-service override env var names (never includes secrets or tokens). */
export const NATIVE_OVERRIDE_ENV_VARS: readonly string[] = Object.freeze(
  collectCatalogOverrideNames()
);

function collectCatalogOverrideNames(): string[] {
  const names = new Set<string>();
  for (const serviceId of SERVICE_IDS) {
    const spec = getServiceSpec(serviceId);
    for (const envVar of spec.overrideEnvVars) {
      names.add(envVar);
    }
    if (spec.disableEnvVar !== undefined) {
      names.add(spec.disableEnvVar);
    }
    if (spec.guestBundleEnvVar !== undefined) {
      names.add(spec.guestBundleEnvVar);
    }
  }
  names.add(NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar);
  names.add(NATIVE_SERVICES_CATALOG.sidecar.scriptEnvVar);
  names.add(NATIVE_SERVICES_CATALOG.sidecar.bundledBackendEnvVar);
  names.add("NODETOOL_DISABLE_TRIGGERS");
  return [...names].sort();
}

/**
 * Return the sorted list of native-service override environment variable names
 * that are currently set to a non-empty value. Always returns names only, never
 * values, and never includes secret or credential environment variables.
 */
export function collectSetOverrideEnvVars(
  env: Readonly<Record<string, string | undefined>> = process.env
): readonly string[] {
  const setNames: string[] = [];
  for (const name of NATIVE_OVERRIDE_ENV_VARS) {
    const value = env[name];
    if (value !== undefined && value.trim().length > 0) {
      setNames.push(name);
    }
  }
  return setNames;
}

function isDiagnosticHostKind(value: string | undefined): value is DiagnosticHostKind {
  return (
    value === "desktop" ||
    value === "cli" ||
    value === "npx" ||
    value === "source" ||
    value === "docker" ||
    value === "unknown"
  );
}

function isProbeServiceId(value: string): value is ProbeServiceId {
  return (
    value === "sidecar-node" ||
    value === "nodetool-daemon" ||
    value === "nodetool-scheduler" ||
    value === "nodetool-migrate" ||
    value === "nodetool-realtime" ||
    value === "nodetool-mcp-relay" ||
    value === "nodetool-graph-runner" ||
    value === "timeline-document-service"
  );
}

function isStringVal(value: string | number | boolean | null | undefined): value is string {
  return typeof value === "string";
}

function isNumberVal(value: string | number | boolean | null | undefined): value is number {
  return typeof value === "number";
}

function isBooleanVal(value: string | number | boolean | null | undefined): value is boolean {
  return typeof value === "boolean";
}

type TokenMapCandidate = Readonly<Record<string, string | number | boolean | null | undefined>>;

function isTokenMapObject(
  value: TokenMapCandidate | readonly (string | number | boolean | null | undefined)[] | string | number | boolean | null | undefined
): value is TokenMapCandidate {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasErrnoCode(error: Error): error is NodeJS.ErrnoException {
  return "code" in error && typeof error.code === "string";
}

function extractErrnoCode(error: Error): string | null {
  if (hasErrnoCode(error) && error.code !== undefined) {
    return error.code;
  }
  if (error.cause instanceof Error && hasErrnoCode(error.cause) && error.cause.code !== undefined) {
    return error.cause.code;
  }
  return null;
}

/**
 * Validate a live daemon version string against strict SemVer (`ASTRA2-15`).
 * Returns the validated SemVer string, or `null` for any unvalidated banner,
 * custom prerelease tag, `+build` metadata, or non-SemVer input.
 */
export function validateLiveDaemonVersion(
  raw: string | null | undefined
): string | null {
  if (!isStringVal(raw) || raw.length === 0 || raw.length > 32) {
    return null;
  }
  return STRICT_LIVE_DAEMON_SEMVER_RE.test(raw) ? raw : null;
}

function sanitizePid(raw: number | null | undefined): number | null {
  return isNumberVal(raw) && Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}

function sanitizeProtocolVersion(raw: number | null | undefined): number | null {
  return isNumberVal(raw) && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

/** Filter live daemon capabilities strictly to `KNOWN_DAEMON_CAPABILITIES` (`ASTRA2-15`). */
export function filterAllowedDaemonCapabilities(
  rawCapabilities: readonly string[] | undefined
): readonly string[] {
  if (!Array.isArray(rawCapabilities)) {
    return [];
  }
  const filtered = new Set<string>();
  for (const cap of rawCapabilities) {
    if (isStringVal(cap) && KNOWN_DAEMON_CAPABILITY_SET.has(cap)) {
      filtered.add(cap);
    }
  }
  return [...filtered].sort();
}

function canonicalizePathReadOnly(
  rawPath: string,
  platform: NodeJS.Platform
): string | null {
  if (rawPath.trim().length === 0 || rawPath.includes("\0")) {
    return null;
  }
  const pathOps = platform === "win32" ? win32Path : posixPath;
  let resolved =
    platform === process.platform
      ? pathOps.resolve(rawPath)
      : pathOps.normalize(rawPath);
  if (platform === process.platform) {
    try {
      resolved = realpathSync.native(resolved);
    } catch {
      // Target file itself may not exist yet; canonicalize its parent directory read-only.
      const parent = pathOps.dirname(resolved);
      const leaf = pathOps.basename(resolved);
      if (parent !== resolved && leaf.length > 0) {
        try {
          resolved = pathOps.join(realpathSync.native(parent), leaf);
        } catch {
          // Keep normalized resolved path when neither entry nor parent exists on disk.
        }
      }
    }
  }
  const root = pathOps.parse(resolved).root;
  let trimmed = resolved;
  while (
    trimmed.length > root.length &&
    (trimmed.endsWith("/") || (platform === "win32" && trimmed.endsWith("\\")))
  ) {
    trimmed = trimmed.slice(0, -1);
  }
  return platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

/**
 * Privately compare two filesystem paths in strictly read-only mode by
 * canonicalizing both paths (resolving symlinks without creating anything).
 * Returns `true` if equal, `false` if distinct, or `null` if either path is
 * absent or invalid (`ASTRA2-15`).
 */
export function compareCanonicalPathsReadOnly(
  candidatePath: string | null | undefined,
  targetPath: string | null | undefined,
  platform: NodeJS.Platform = process.platform
): boolean | null {
  if (!isStringVal(candidatePath) || !isStringVal(targetPath)) {
    return null;
  }
  const canonCandidate = canonicalizePathReadOnly(candidatePath, platform);
  const canonTarget = canonicalizePathReadOnly(targetPath, platform);
  if (canonCandidate === null || canonTarget === null) {
    return null;
  }
  return canonCandidate === canonTarget;
}

function anchorToPath(anchor: string | URL | undefined): string {
  if (anchor === undefined) {
    return "";
  }
  if (anchor instanceof URL) {
    return anchor.protocol === "file:" ? fileURLToPath(anchor) : anchor.href;
  }
  if (anchor.startsWith("file://")) {
    try {
      return fileURLToPath(anchor);
    } catch {
      return anchor;
    }
  }
  return anchor;
}

function envPlaceholder(envVar: string): string {
  return `${ENV_PLACEHOLDER_PREFIX}${envVar}>`;
}

function readEnvCaseInsensitive(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== "win32") {
    return env[key];
  }
  const lower = key.toLowerCase();
  let matched: string | undefined;
  for (const [entryKey, entryValue] of Object.entries(env)) {
    if (entryKey.toLowerCase() === lower) {
      matched = entryValue;
    }
  }
  return matched;
}

function activeServiceOverrideVar(
  serviceId: ServiceId,
  env: Readonly<Record<string, string | undefined>>
): string | null {
  const spec = getServiceSpec(serviceId);
  for (const name of spec.overrideEnvVars) {
    const val = env[name]?.trim();
    if (val && val.length > 0) {
      return name;
    }
  }
  return null;
}

function hasGuestBundleEnvOverride(
  env: Readonly<Record<string, string | undefined>>
): boolean {
  const guestVar = NATIVE_SERVICES_CATALOG.services["nodetool-graph-runner"].guestBundleEnvVar;
  if (guestVar === undefined) {
    return false;
  }
  const value = env[guestVar]?.trim();
  return value !== undefined && value.length > 0;
}

function fixedEnvInvalidDetail(
  envVar: string,
  reason: ResolvedServiceInvalid["reason"]
): string {
  switch (reason) {
    case "invalid_override":
      return `Environment override ${envVar} is invalid.`;
    case "not_executable":
      return `Environment override ${envVar} is not executable.`;
    case "missing_asset":
      return `Environment override ${envVar} is missing required companion assets.`;
    case "version_mismatch":
      return `Environment override ${envVar} has a mismatched version.`;
    case "protocol_mismatch":
      return `Environment override ${envVar} has a mismatched protocol version.`;
  }
}

/**
 * Redact ALL env-derived paths, roots, assets, and detail text across EVERY
 * branch (`found`, `invalid`, `unavailable`, `not_executable`, `missing_asset`,
 * `invalid_override`, and `NODETOOL_GUEST_BUNDLE`) so raw env override values
 * never appear anywhere in the public diagnostic report (`F8` / `SOL-6`).
 */
function redactPublicServiceStatus(
  resolved: ResolvedService,
  env: Readonly<Record<string, string | undefined>>
): DiagnosticServiceStatus {
  const guestVar = NATIVE_SERVICES_CATALOG.services["nodetool-graph-runner"].guestBundleEnvVar;
  const guestEnvSet =
    resolved.service === "nodetool-graph-runner" && hasGuestBundleEnvOverride(env);

  if (resolved.status === "unavailable") {
    return resolved;
  }

  if (resolved.source === "env") {
    const envVar =
      activeServiceOverrideVar(resolved.service, env) ??
      getServiceSpec(resolved.service).overrideEnvVars[0] ??
      "NODETOOL_ENV_OVERRIDE";
    const placeholder = envPlaceholder(envVar);
    const guestPlaceholder = guestVar !== undefined ? envPlaceholder(guestVar) : placeholder;
    const redactedAssets: Record<string, string> = {};
    for (const assetKey of Object.keys(resolved.assets)) {
      redactedAssets[assetKey] =
        guestEnvSet && (assetKey === "guestBundle" || assetKey === "guestAssets")
          ? guestPlaceholder
          : placeholder;
    }

    if (resolved.status === "found") {
      return {
        status: "found",
        service: resolved.service,
        source: "env",
        overrideVar: envVar,
        executable: placeholder,
        installationRoot: placeholder,
        ...(resolved.version !== undefined ? { version: resolved.version } : undefined),
        ...(resolved.protocolVersion !== undefined
          ? { protocolVersion: resolved.protocolVersion }
          : undefined),
        assets: redactedAssets
      };
    }

    const failedVar =
      guestEnvSet &&
      guestVar !== undefined &&
      (resolved.detail.includes(guestVar) ||
        (resolved.reason === "missing_asset" && resolved.assets["guestBundle"] !== undefined))
        ? guestVar
        : envVar;
    return {
      status: "invalid",
      service: resolved.service,
      source: "env",
      overrideVar: failedVar,
      assets: redactedAssets,
      reason: resolved.reason,
      detail: fixedEnvInvalidDetail(failedVar, resolved.reason)
    };
  }

  // Non-env runner paired with env-supplied NODETOOL_GUEST_BUNDLE: redact guest paths and details.
  if (guestEnvSet && guestVar !== undefined) {
    const guestPlaceholder = envPlaceholder(guestVar);
    const redactedAssets: Record<string, string> = {};
    for (const [assetKey, assetVal] of Object.entries(resolved.assets)) {
      redactedAssets[assetKey] =
        assetKey === "guestBundle" || assetKey === "guestAssets"
          ? guestPlaceholder
          : assetVal;
    }

    if (resolved.status === "found") {
      return {
        ...resolved,
        overrideVar: guestVar,
        assets: redactedAssets
      };
    }

    const guestCausedFailure =
      resolved.reason === "invalid_override" ||
      (resolved.reason === "missing_asset" && resolved.assets["guestBundle"] !== undefined) ||
      resolved.detail.includes(guestVar);
    return {
      status: "invalid",
      service: resolved.service,
      source: resolved.source,
      ...(resolved.executable !== undefined ? { executable: resolved.executable } : undefined),
      overrideVar: guestVar,
      assets: redactedAssets,
      reason: resolved.reason,
      detail: guestCausedFailure
        ? fixedEnvInvalidDetail(guestVar, resolved.reason)
        : resolved.detail
    };
  }

  return resolved;
}

/**
 * Redact ALL env-derived sidecar Node paths across `found` and `invalid`
 * branches (`NODETOOL_NODE` and env-derived `NT_BUNDLED_BACKEND_DIR`).
 */
function redactPublicSidecarNode(
  resolved: ResolvedSidecarNode,
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>
): DiagnosticSidecarNodeStatus {
  if (resolved.status === "unavailable") {
    return resolved;
  }

  const sidecarSpec = NATIVE_SERVICES_CATALOG.sidecar;
  if (resolved.source === "env") {
    const envVar = sidecarSpec.nodeEnvVar;
    if (resolved.status === "found") {
      return {
        status: "found",
        source: "env",
        overrideVar: envVar,
        executable: envPlaceholder(envVar),
        requiresRunAsNode: resolved.requiresRunAsNode
      };
    }
    return {
      status: "invalid",
      source: "env",
      overrideVar: envVar,
      reason: resolved.reason,
      detail: fixedEnvInvalidDetail(envVar, resolved.reason)
    };
  }

  const fromEnvBackendDir =
    resolved.source === "managed-host" &&
    !options.bundledBackendDir?.trim() &&
    Boolean(env[sidecarSpec.bundledBackendEnvVar]?.trim());
  if (fromEnvBackendDir) {
    const envVar = sidecarSpec.bundledBackendEnvVar;
    if (resolved.status === "found") {
      return {
        status: "found",
        source: "managed-host",
        overrideVar: envVar,
        executable: envPlaceholder(envVar),
        requiresRunAsNode: resolved.requiresRunAsNode
      };
    }
    return {
      status: "invalid",
      source: "managed-host",
      overrideVar: envVar,
      reason: resolved.reason,
      detail: fixedEnvInvalidDetail(envVar, resolved.reason)
    };
  }

  return resolved;
}

function detectHostKind(
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  versions: Readonly<Record<string, string | undefined>>,
  anchorPath: string
): DiagnosticHostKind {
  if (options.host !== undefined) {
    return options.host;
  }
  const declared = env["NODETOOL_HOST"]?.trim();
  if (isDiagnosticHostKind(declared)) {
    return declared;
  }
  if (env["FLATPAK_ID"]?.trim() || env["APPIMAGE"]?.trim() || versions["electron"]) {
    return "desktop";
  }
  if (anchorPath.length > 0 && isEphemeralCachePath(anchorPath)) {
    return "npx";
  }
  return "cli";
}

function detectDistributionKind(
  options: NativeDiagnosticsOptions,
  host: DiagnosticHostKind,
  env: Readonly<Record<string, string | undefined>>,
  execPath: string,
  versions: Readonly<Record<string, string | undefined>>,
  anchorPath: string
): DiagnosticDistributionKind {
  if (options.distribution !== undefined) {
    return options.distribution;
  }
  if (env["FLATPAK_ID"]?.trim()) {
    return "flatpak";
  }
  if (env["APPIMAGE"]?.trim() || (execPath.length > 0 && isEphemeralAppImagePath(execPath, env))) {
    return "appimage";
  }
  if (host === "docker") {
    return "docker";
  }
  if (
    options.bundledBackendDir?.trim() ||
    env[NATIVE_SERVICES_CATALOG.sidecar.bundledBackendEnvVar]?.trim()
  ) {
    return "bundled-backend";
  }
  if (versions["electron"]) {
    return "electron-bundle";
  }
  if (host === "npx" || (anchorPath.length > 0 && isEphemeralCachePath(anchorPath))) {
    return "npx-ephemeral";
  }
  if (host === "source") {
    return "source-checkout";
  }
  if (host === "desktop") {
    return "native-app";
  }
  if (host === "cli") {
    return "npm-global";
  }
  return "unknown";
}

/**
 * Derive each family's owning host anchor and manifest `expectedVersion`
 * through `resolveHostAnchorMetadata()` / `resolveHostPackageVersion()` so
 * diagnostics enforce the exact same version-mismatch and nested-install rules
 * as runtime callers (`F18` / `ASTRA-11` / `SOL-15`).
 */
function resolveFamilyResolutionContext(
  familyId: NativeServiceFamilyId,
  options: NativeDiagnosticsOptions,
  platform: NodeJS.Platform
): ResolvedFamilyResolutionContext {
  const anchor = options.familyAnchors?.[familyId];
  const primaryResolveFrom = anchor?.resolveFrom ?? options.resolveFrom;
  const additionalResolveFrom: Array<string | URL> = [
    ...(anchor?.additionalResolveFrom ?? []),
    ...(options.additionalResolveFrom ?? [])
  ];
  const customResolvePackageDir = options.resolvePackageDir ?? anchor?.resolvePackageDir;

  const hostAnchor = resolveHostAnchorMetadata(familyId, {
    ...(primaryResolveFrom !== undefined ? { resolveFrom: primaryResolveFrom } : undefined),
    ...(additionalResolveFrom.length > 0 ? { additionalResolveFrom } : undefined),
    ...(anchor?.hostPackageDir !== undefined ? { hostPackageDir: anchor.hostPackageDir } : undefined),
    ...(customResolvePackageDir !== undefined
      ? { resolvePackageDir: customResolvePackageDir }
      : undefined),
    platform,
    ...(options.exists !== undefined ? { exists: options.exists } : undefined),
    ...(options.isFile !== undefined ? { isFile: options.isFile } : undefined),
    ...(options.isDirectory !== undefined ? { isDirectory: options.isDirectory } : undefined),
    ...(options.readFile !== undefined ? { readFile: options.readFile } : undefined)
  });

  let expectedVersion = anchor?.expectedVersion ?? hostAnchor.expectedVersion;
  if (expectedVersion === undefined && hostAnchor.resolveFrom !== undefined) {
    expectedVersion = resolveHostPackageVersion(hostAnchor.resolveFrom, {
      packageName: hostAnchor.hostPackage,
      platform,
      ...(customResolvePackageDir !== undefined
        ? { resolvePackageDir: customResolvePackageDir }
        : undefined),
      ...(options.exists !== undefined ? { exists: options.exists } : undefined),
      ...(options.isFile !== undefined ? { isFile: options.isFile } : undefined),
      ...(options.isDirectory !== undefined ? { isDirectory: options.isDirectory } : undefined),
      ...(options.readFile !== undefined ? { readFile: options.readFile } : undefined)
    });
  }

  return {
    hostAnchor,
    expectedVersion,
    resolvePackageDir: customResolvePackageDir
  };
}

/**
 * Extract configured multi-user IDs from `NODETOOL_TOKENS` JSON (values only)
 * without retaining or disclosing bearer token keys or user IDs. Malformed
 * `NODETOOL_TOKENS` fails closed to `status: "unknown"`.
 */
function extractTokenUserIdsFromEnv(
  env: Readonly<Record<string, string | undefined>>
): ResolvedConfiguredUsers {
  const raw = env["NODETOOL_TOKENS"]?.trim();
  if (!raw) {
    return { status: "known", userIds: [] };
  }
  try {
    // SAFETY: Non-object values are rejected by isTokenMapObject; each value is checked with isStringVal.
    const parsed = JSON.parse(raw) as
      | TokenMapCandidate
      | readonly (string | number | boolean | null | undefined)[]
      | string
      | number
      | boolean
      | null;
    if (!isTokenMapObject(parsed)) {
      return { status: "unknown", userIds: [] };
    }
    const ids: string[] = [];
    for (const value of Object.values(parsed)) {
      if (isStringVal(value) && value.trim().length > 0) {
        ids.push(value.trim());
      }
    }
    return { status: "known", userIds: ids };
  } catch {
    return { status: "unknown", userIds: [] };
  }
}

/**
 * Resolve configured multi-user IDs and reliability status matching
 * `FileUserManager.listUsers()` in `packages/websocket/src/server.ts` via
 * `readConfiguredUserIdsReadOnly()`, combined with `NODETOOL_TOKENS`
 * (`ASTRA2-14`). Never creates files or directories.
 */
function resolveConfiguredUsers(
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): ResolvedConfiguredUsers {
  const fromTokens = extractTokenUserIdsFromEnv(env);
  const explicitIds = options.configuredUserIds ?? options.apiUserIds;

  if (explicitIds !== undefined || options.configuredUsersStatus !== undefined) {
    const explicitStatus: ConfiguredUsersStatus = options.configuredUsersStatus ?? "known";
    const combinedStatus: ConfiguredUsersStatus =
      explicitStatus === "unknown" || fromTokens.status === "unknown" ? "unknown" : "known";
    return {
      status: combinedStatus,
      userIds: [...(explicitIds ?? []), ...fromTokens.userIds]
    };
  }

  const homeFromEnv =
    platform === "win32"
      ? (readEnvCaseInsensitive(env, "USERPROFILE", platform)?.trim() || undefined)
      : (env["HOME"]?.trim() || undefined);
  const resolvedHome = options.home ?? homeFromEnv;

  const customReadFile = options.readFile;
  const usersReadFile =
    customReadFile !== undefined
      ? (target: string): string => {
          if (
            options.isFile !== undefined &&
            !options.isFile(target) &&
            !(options.isDirectory !== undefined && options.isDirectory(target))
          ) {
            const err: NodeJS.ErrnoException = new Error(`ENOENT: ${target}`);
            err.code = "ENOENT";
            throw err;
          }
          return customReadFile(target);
        }
      : undefined;

  const fromFile = readConfiguredUserIdsReadOnly({
    ...(options.usersFile !== undefined ? { usersFile: options.usersFile } : undefined),
    ...(options.usersConfigDir !== undefined ? { configDir: options.usersConfigDir } : undefined),
    env,
    platform,
    ...(resolvedHome !== undefined ? { home: resolvedHome } : undefined),
    ...(usersReadFile !== undefined ? { readFile: usersReadFile } : undefined)
  });

  if (fromFile.status === "unknown") {
    return { status: "unknown", userIds: fromTokens.userIds };
  }
  return {
    status: fromTokens.status,
    userIds: [...fromFile.userIds, ...fromTokens.userIds]
  };
}

function toLiveDaemonObservation(
  live: LiveDaemonProbeResult | undefined
): LiveDaemonObservation {
  if (live === undefined || live.state === "skipped") {
    return { inspected: false, running: false };
  }
  if (live.state === "running") {
    return {
      inspected: true,
      running: true,
      capabilities: filterAllowedDaemonCapabilities(live.identity.capabilities)
    };
  }
  return { inspected: true, running: false };
}

function computeBackendSelection(
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  privateServices: Readonly<Record<ServiceId, ResolvedService>>
): DiagnosticBackendSelection {
  const daemonResolved = privateServices["nodetool-daemon"];
  const schedulerResolved = privateServices["nodetool-scheduler"];
  const runnerResolved = privateServices["nodetool-graph-runner"];

  const hasDaemonBinary = daemonResolved.status === "found";
  const hasSchedulerBinary = schedulerResolved.status === "found";
  const hasGraphRunnerWithGuest =
    runnerResolved.status === "found" &&
    runnerResolved.assets["guestBundle"] !== undefined &&
    runnerResolved.assets["guestAssets"] !== undefined;

  const postgresDatabaseUrl =
    options.postgresDatabaseUrl !== undefined
      ? options.postgresDatabaseUrl
      : isPostgresConnectionUrl(env["DATABASE_URL"])
        ? env["DATABASE_URL"]
        : null;
  const sqliteTransient =
    options.transientDatabase === true ||
    env["DB_PATH"] === ":memory:" ||
    env["DB_PATH"] === "";
  const invalidDatabaseTarget = options.invalidDatabaseTarget === true;

  const envMultiTenant = extractServerMultiTenantFlags(env);
  const supabaseMode = options.supabaseMode ?? envMultiTenant.supabaseMode;
  const oidcMode = options.oidcMode ?? envMultiTenant.oidcMode;
  const enforceAuth =
    options.enforceAuth ?? (envMultiTenant.enforceAuth || supabaseMode || oidcMode);
  const configuredUsers = resolveConfiguredUsers(options, env, platform);
  const userId = options.userId ?? env["NODETOOL_USER_ID"] ?? LOCAL_DAEMON_OWNER_ID;

  const evaluated = evaluateBackendSelection({
    postgresDatabaseUrl,
    sqliteTransient,
    invalidDatabaseTarget,
    supabaseMode,
    oidcMode,
    enforceAuth,
    apiUserIds: configuredUsers.userIds,
    configuredUsersStatus: configuredUsers.status,
    userId,
    daemonEnv: env["NODETOOL_DAEMON"],
    disableTriggersEnv: env["NODETOOL_DISABLE_TRIGGERS"],
    hasDaemonBinary,
    hasSchedulerBinary,
    hasGraphRunnerWithGuest,
    liveDaemon: toLiveDaemonObservation(options.liveDaemon)
  });

  const localDb = selectLocalDbBackend({
    sqliteTransient,
    daemonEnv: env["NODETOOL_DAEMON"],
    hasDaemonBinary
  });

  const { installedEligibility, observedLiveOwnership } = evaluated;

  const effectiveDatabase: BackendSelectionEntry<DatabaseBackendMode> =
    options.backend?.database ??
    (observedLiveOwnership.database.observed &&
    observedLiveOwnership.database.backend !== "unknown"
      ? {
          mode: observedLiveOwnership.database.backend,
          reason: observedLiveOwnership.database.reason
        }
      : {
          mode: installedEligibility.database.backend,
          reason: installedEligibility.database.reason
        });

  const effectiveSecrets: BackendSelectionEntry<SecretsBackendMode> =
    options.backend?.secrets ??
    (observedLiveOwnership.secrets.observed &&
    observedLiveOwnership.secrets.backend !== "unknown"
      ? {
          mode: observedLiveOwnership.secrets.backend,
          reason: observedLiveOwnership.secrets.reason
        }
      : {
          mode: installedEligibility.secrets.backend,
          reason: installedEligibility.secrets.reason
        });

  const effectiveTriggers: BackendSelectionEntry<DiagnosticTriggersBackendMode> =
    options.backend?.triggers ??
    (observedLiveOwnership.triggers.observed &&
    observedLiveOwnership.triggers.backend !== "unknown"
      ? {
          mode: observedLiveOwnership.triggers.backend,
          reason: observedLiveOwnership.triggers.reason
        }
      : {
          mode: installedEligibility.triggers.backend,
          reason: installedEligibility.triggers.reason
        });

  return {
    database: effectiveDatabase,
    secrets: effectiveSecrets,
    triggers: effectiveTriggers,
    localDb,
    installedEligibility,
    observedLiveOwnership
  };
}

function fixedSkippedDaemonDetail(errorCode: LiveDaemonErrorCode): string {
  switch (errorCode) {
    case "disabled_by_env":
      return "Local daemon disabled by NODETOOL_DAEMON=0.";
    case "transient_database":
      return "Transient SQLite target; no local daemon endpoint.";
    case "invalid_database":
      return "Non-SQLite or invalid database target; no local daemon endpoint.";
    default:
      return "Read-only live daemon inspection was skipped.";
  }
}

function fixedUnreachableDaemonDetail(errorCode: LiveDaemonErrorCode): string {
  switch (errorCode) {
    case "timeout":
      return "Timed out inspecting local nodetool-daemon.";
    case "connection_failed":
      return "Could not connect to local nodetool-daemon.";
    default:
      return "Read-only live daemon inspection failed.";
  }
}

interface PrivateTargetPaths {
  readonly targetDatabasePath: string | null;
  readonly targetDataDir: string | null;
}

function resolvePrivateTargetPaths(
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): PrivateTargetPaths {
  const pathOps = platform === "win32" ? win32Path : posixPath;
  const rawEnvDb = env["DB_PATH"];
  const envDbPath =
    rawEnvDb !== undefined && rawEnvDb.trim().length > 0 && rawEnvDb !== ":memory:"
      ? rawEnvDb
      : null;
  const targetDatabasePath =
    options.targetDatabasePath !== undefined ? options.targetDatabasePath : envDbPath;

  let targetDataDir: string | null;
  if (options.targetDataDir !== undefined) {
    targetDataDir = options.targetDataDir;
  } else if (targetDatabasePath !== null && targetDatabasePath.trim().length > 0) {
    targetDataDir = pathOps.dirname(targetDatabasePath);
  } else {
    const envDataDir = env["NODETOOL_DATA_DIR"]?.trim();
    targetDataDir = envDataDir && envDataDir.length > 0 ? envDataDir : null;
  }

  return { targetDatabasePath, targetDataDir };
}

function sanitizeRunningDaemon(
  identity: LiveDaemonIdentity,
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): DiagnosticRunningDaemon {
  const targets = resolvePrivateTargetPaths(options, env, platform);
  const databaseMatchesTarget =
    identity.databaseMatchesTarget !== undefined
      ? isBooleanVal(identity.databaseMatchesTarget)
        ? identity.databaseMatchesTarget
        : null
      : compareCanonicalPathsReadOnly(identity.database, targets.targetDatabasePath, platform);

  const dataDirMatchesTarget =
    identity.dataDirMatchesTarget !== undefined
      ? isBooleanVal(identity.dataDirMatchesTarget)
        ? identity.dataDirMatchesTarget
        : null
      : compareCanonicalPathsReadOnly(identity.dataDir, targets.targetDataDir, platform);

  const rawProtocol = identity.protocolVersion ?? identity.protocol;
  return {
    pid: sanitizePid(identity.pid),
    protocolVersion: sanitizeProtocolVersion(rawProtocol),
    version: validateLiveDaemonVersion(identity.version),
    capabilities: filterAllowedDaemonCapabilities(identity.capabilities),
    databaseMatchesTarget,
    dataDirMatchesTarget
  };
}

function computeDaemonReport(
  options: NativeDiagnosticsOptions,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  publicDaemonResolved: DiagnosticServiceStatus,
  backend: DiagnosticBackendSelection
): DiagnosticDaemonReport {
  const expectedProtocol =
    options.expectedDaemonProtocol ??
    NATIVE_SERVICES_CATALOG.services["nodetool-daemon"].wireProtocolVersion ??
    null;
  const expectedVersion =
    options.expectedDaemonVersion ??
    (publicDaemonResolved.status === "found" ? (publicDaemonResolved.version ?? null) : null);
  const selectedExecutable =
    publicDaemonResolved.status === "found" ? publicDaemonResolved.executable : null;
  const live = options.liveDaemon;

  if (live === undefined) {
    return {
      state: "skipped",
      errorCode: "not_inspected",
      expectedProtocol,
      expectedVersion,
      selectedExecutable,
      running: null,
      mismatch: false,
      mismatches: [],
      detail: "Read-only live daemon inspection was not requested."
    };
  }

  if (live.state === "not-running") {
    return {
      state: "not-running",
      errorCode: live.errorCode ?? "not_running",
      expectedProtocol,
      expectedVersion,
      selectedExecutable,
      running: null,
      mismatch: false,
      mismatches: [],
      detail: "No local nodetool-daemon is currently listening."
    };
  }

  if (live.state === "skipped") {
    const errorCode = live.errorCode ?? "not_inspected";
    return {
      state: "skipped",
      errorCode,
      expectedProtocol,
      expectedVersion,
      selectedExecutable,
      running: null,
      mismatch: false,
      mismatches: [],
      detail: fixedSkippedDaemonDetail(errorCode)
    };
  }

  if (live.state === "unreachable") {
    const errorCode = live.errorCode ?? "inspection_error";
    return {
      state: "unreachable",
      errorCode,
      expectedProtocol,
      expectedVersion,
      selectedExecutable,
      running: null,
      mismatch: false,
      mismatches: [],
      detail: fixedUnreachableDaemonDetail(errorCode)
    };
  }

  if (live.state === "incompatible") {
    const safeProtocol = sanitizeProtocolVersion(live.protocol);
    const detail =
      safeProtocol !== null
        ? `Running daemon uses incompatible wire protocol ${safeProtocol}.`
        : "Running daemon wire protocol is incompatible with this host.";
    const mismatches: DaemonMismatchDetail[] = [
      {
        kind: "protocol_mismatch",
        detail
      }
    ];
    return {
      state: "incompatible",
      errorCode: live.errorCode ?? "incompatible",
      expectedProtocol,
      expectedVersion,
      selectedExecutable,
      running: null,
      mismatch: true,
      mismatches,
      detail
    };
  }

  const running = sanitizeRunningDaemon(live.identity, options, env, platform);
  const mismatches: DaemonMismatchDetail[] = [];

  if (expectedProtocol !== null && running.protocolVersion !== expectedProtocol) {
    mismatches.push({
      kind: "protocol_mismatch",
      detail:
        running.protocolVersion !== null
          ? `Running daemon uses wire protocol ${running.protocolVersion}, expected ${expectedProtocol}`
          : `Running daemon wire protocol is missing or invalid; expected ${expectedProtocol}`
    });
  }
  if (expectedVersion !== null && running.version !== expectedVersion) {
    mismatches.push({
      kind: "version_skew",
      detail:
        running.version !== null
          ? `Running daemon version ${running.version} differs from expected local version ${expectedVersion}`
          : `Running daemon version is missing or unvalidated; expected local version ${expectedVersion}`
    });
  }
  const checkedCaps = new Set<string>();
  for (const cap of options.requiredDaemonCapabilities ?? []) {
    if (!KNOWN_DAEMON_CAPABILITY_SET.has(cap)) {
      continue;
    }
    checkedCaps.add(cap);
    if (!running.capabilities.includes(cap)) {
      mismatches.push({
        kind: "missing_capability",
        detail: `Running daemon does not advertise required capability "${cap}"`
      });
    }
  }
  if (
    backend.installedEligibility.triggers.backend === "daemon" &&
    !checkedCaps.has(DAEMON_TRIGGERS_CAPABILITY) &&
    !running.capabilities.includes(DAEMON_TRIGGERS_CAPABILITY)
  ) {
    mismatches.push({
      kind: "missing_capability",
      detail:
        'Running daemon does not advertise "triggers.v1" even though nodetool-graph-runner and guest bundle are eligible locally; triggers remain on Node'
    });
  }

  const versionLabel = running.version ?? "unknown";
  const pidLabel = running.pid !== null ? String(running.pid) : "unknown";
  const protocolLabel =
    running.protocolVersion !== null ? String(running.protocolVersion) : "unknown";
  const detail =
    mismatches.length === 0
      ? `Running daemon ${versionLabel} (pid ${pidLabel}, protocol ${protocolLabel}) matches local configuration.`
      : `Running daemon ${versionLabel} (pid ${pidLabel}, protocol ${protocolLabel}) has ${mismatches.length} mismatch(es).`;

  return {
    state: "running",
    errorCode: null,
    expectedProtocol,
    expectedVersion,
    selectedExecutable,
    running,
    mismatch: mismatches.length > 0,
    mismatches,
    detail
  };
}

function fallbackForService(serviceId: ServiceId): string | null {
  if (serviceId === "nodetool-graph-runner") {
    return "Local triggers stay on Node; workflow execution falls back to the JS runtime.";
  }
  if (serviceId === "timeline-document-service") {
    return "Timeline document sessions fall back to host-managed mode.";
  }
  const familyId = getServiceSpec(serviceId).family;
  if (familyId === "daemon") {
    return "Local database and secrets fall back to direct SQLite.";
  }
  return null;
}

function buildServiceRemediation(
  resolved: DiagnosticServiceStatus,
  host: DiagnosticHostKind,
  target: DiagnosticTarget
): DiagnosticRemediationItem | null {
  if (resolved.status === "found") {
    return null;
  }
  const spec = getServiceSpec(resolved.service);
  const family = getFamilySpec(spec.family);
  const pkgName = platformPackageName(family.id, target.platform, target.arch);
  const primaryOverride = spec.overrideEnvVars[0];
  const fallback = fallbackForService(resolved.service);

  if (resolved.status === "unavailable") {
    if (resolved.reason === "unsupported_target") {
      const overrideHint =
        primaryOverride !== undefined
          ? `Build ${resolved.service} from source for ${target.key} and set ${primaryOverride} to the absolute executable path${
              spec.guestBundleEnvVar ? ` (and ${spec.guestBundleEnvVar} to guest.js)` : ""
            }.`
          : `Build the ${family.id} family from source for ${target.key}.`;
      return {
        subject: resolved.service,
        family: family.id,
        reason: resolved.reason,
        summary: `${resolved.service} (${family.id} family) has no published package for ${target.key}.`,
        managed: null,
        bringYourOwn: overrideHint,
        fallback,
        restart: null
      };
    }

    if (resolved.reason === "incompatible_platform") {
      return {
        subject: resolved.service,
        family: family.id,
        reason: resolved.reason,
        summary: `${resolved.service} requires Linux ${family.linuxLibc}, but the host reports ${target.libc}.`,
        managed: null,
        bringYourOwn:
          primaryOverride !== undefined
            ? `Run on a glibc-based Linux distribution, or build ${resolved.service} for ${target.libc} and set ${primaryOverride}.`
            : `Run on a glibc-based Linux distribution (for example Debian or Ubuntu).`,
        fallback,
        restart: null
      };
    }

    if (resolved.reason === "ephemeral_cache_excluded") {
      const managed =
        host === "desktop"
          ? `Install NodeTool Timeline or NodeTool Node Editor so its app bundle provides ${resolved.service}.`
          : host === "docker"
            ? `Install ${resolved.service} at a stable path in the container image and set ${primaryOverride ?? "NODETOOL_MCP_RELAY_PATH"}.`
            : `Install the NodeTool desktop app or install the CLI globally (\`npm install -g @nodetool-ai/cli\`) instead of running from an ephemeral npx/dlx cache.`;
      return {
        subject: resolved.service,
        family: family.id,
        reason: resolved.reason,
        summary: `${resolved.service} was only found in an ephemeral package runner cache, which cannot be persisted.`,
        managed,
        bringYourOwn:
          primaryOverride !== undefined
            ? `Or set ${primaryOverride} to a stable absolute executable path.`
            : null,
        fallback: null,
        restart: null
      };
    }

    // reason === "not_installed"
    let managed: string | null;
    if (host === "desktop") {
      managed = `Reinstall or update the NodeTool desktop app so ${resolved.service} is included in the app bundle.`;
    } else if (host === "docker") {
      managed = `This container image does not ship ${family.id} binaries by default. Stage ${pkgName} into the image or mount the binary and set ${primaryOverride ?? "the service override variable"}.`;
    } else if (host === "source") {
      managed = `Build ${resolved.service} locally or reinstall workspace dependencies so ${pkgName} is available.`;
    } else if (host === "npx") {
      managed = `Run without --omit=optional or install globally with \`npm install -g @nodetool-ai/cli\` so ${pkgName} is installed.`;
    } else if (family.id === "daemon") {
      managed = `Reinstall @nodetool-ai/cli without --omit=optional so ${pkgName} is installed.`;
    } else {
      managed = `Install ${family.hostPackage} without --omit=optional so ${pkgName} is installed.`;
    }

    return {
      subject: resolved.service,
      family: family.id,
      reason: resolved.reason,
      summary: `${resolved.service} is not installed (expected ${pkgName} or a host bundle).`,
      managed,
      bringYourOwn:
        primaryOverride !== undefined
          ? `Or set ${primaryOverride} to an absolute ${resolved.service} executable path.`
          : null,
      fallback,
      restart: host === "docker" ? "Restart the container." : null
    };
  }

  // status === "invalid"
  if (resolved.reason === "invalid_override") {
    const vars = [
      ...spec.overrideEnvVars,
      ...(spec.guestBundleEnvVar !== undefined ? [spec.guestBundleEnvVar] : [])
    ];
    return {
      subject: resolved.service,
      family: family.id,
      reason: resolved.reason,
      summary: `Override environment variable for ${resolved.service} is invalid.`,
      managed: null,
      bringYourOwn:
        vars.length > 0
          ? `Fix or unset ${vars.join(" / ")} so ${resolved.service} resolves to an existing absolute file path.`
          : `Provide an existing absolute executable path for ${resolved.service}.`,
      fallback: null,
      restart: null
    };
  }

  if (resolved.reason === "not_executable") {
    return {
      subject: resolved.service,
      family: family.id,
      reason: resolved.reason,
      summary: `${resolved.service} was found but is not executable.`,
      managed:
        resolved.source === "env"
          ? null
          : host === "desktop"
            ? `Reinstall the NodeTool desktop app to restore executable permissions for ${resolved.service}.`
            : `Reinstall ${pkgName} to restore executable permissions.`,
      bringYourOwn:
        resolved.overrideVar !== undefined
          ? `Restore executable permissions (chmod +x) on the binary referenced by ${resolved.overrideVar}, or unset ${resolved.overrideVar}.`
          : `Or restore executable permissions (chmod +x) on the ${resolved.service} binary.`,
      fallback: null,
      restart: null
    };
  }

  if (resolved.reason === "missing_asset") {
    const assetKeys = Object.keys(spec.companionAssets);
    const managed =
      resolved.source === "env"
        ? null
        : host === "desktop"
          ? `Reinstall the NodeTool desktop app to restore missing companion assets for ${resolved.service}.`
          : host === "source"
            ? resolved.service === "nodetool-graph-runner"
              ? "Build the shared guest bundle (`node scripts/release/stage-native-service.mjs --build-guest`) or place guest.js and guest.assets/ beside the binary."
              : `Rebuild ${resolved.service} and stage its companion assets.`
            : `Reinstall ${family.hostPackage} and ${pkgName} together so companion assets match.`;
    const bringYourOwn =
      resolved.service === "nodetool-graph-runner"
        ? "Or place guest.js (or guest.bin) with its sibling guest.assets/ directory beside the runner and set NODETOOL_GUEST_BUNDLE."
        : assetKeys.length > 0
          ? `Or ensure companion assets (${assetKeys.join(", ")}) sit beside the ${resolved.service} binary.`
          : null;
    return {
      subject: resolved.service,
      family: family.id,
      reason: resolved.reason,
      summary: `${resolved.service} is missing required companion assets in its installation unit.`,
      managed,
      bringYourOwn,
      fallback: null,
      restart: null
    };
  }

  // version_mismatch or protocol_mismatch
  return {
    subject: resolved.service,
    family: family.id,
    reason: resolved.reason,
    summary: `${resolved.service} metadata does not match the expected host version or protocol.`,
    managed: `Reinstall ${family.hostPackage} and ${pkgName} at matching versions.`,
    bringYourOwn:
      primaryOverride !== undefined
        ? `Or set ${primaryOverride} to a compatible ${resolved.service} build.`
        : null,
    fallback: null,
    restart: null
  };
}

function buildSidecarRemediation(
  sidecarNode: DiagnosticSidecarNodeStatus,
  host: DiagnosticHostKind
): DiagnosticRemediationItem | null {
  if (sidecarNode.status === "found") {
    return null;
  }
  if (sidecarNode.status === "unavailable" && sidecarNode.reason === "electron_without_run_as_node") {
    return {
      subject: "sidecar-node",
      family: "sidecar",
      reason: sidecarNode.reason,
      summary: "Sidecar Node.js runtime cannot reuse Electron without ELECTRON_RUN_AS_NODE=1.",
      managed:
        "Provide a bundled Node.js binary under NT_BUNDLED_BACKEND_DIR or set ELECTRON_RUN_AS_NODE=1 when launching sidecar children.",
      bringYourOwn: "Or set NODETOOL_NODE to an absolute Node.js executable path.",
      fallback: null,
      restart: null
    };
  }
  if (sidecarNode.status === "invalid") {
    const envVar = sidecarNode.overrideVar ?? NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar;
    return {
      subject: "sidecar-node",
      family: "sidecar",
      reason: sidecarNode.reason,
      summary: "Configured sidecar Node.js runtime override is invalid or not executable.",
      managed: host === "desktop" ? "Install Node.js in Settings › Packages." : null,
      bringYourOwn: `Fix or unset ${envVar} so it points to an executable Node.js binary.`,
      fallback: null,
      restart: null
    };
  }
  return {
    subject: "sidecar-node",
    family: "sidecar",
    reason: sidecarNode.reason,
    summary: "No Node.js runtime was resolved for the provider sidecar.",
    managed: host === "desktop" ? "Install Node.js in Settings › Packages." : null,
    bringYourOwn:
      "Set NODETOOL_NODE to an absolute Node.js executable path, or install node (brew install node, apt install nodejs).",
    fallback: null,
    restart: null
  };
}

function buildDaemonMismatchRemediation(
  daemon: DiagnosticDaemonReport
): readonly DiagnosticRemediationItem[] {
  if (!daemon.mismatch) {
    return [];
  }
  const items: DiagnosticRemediationItem[] = [];
  const seen = new Set<DaemonMismatchKind>();
  for (const entry of daemon.mismatches) {
    if (seen.has(entry.kind)) {
      continue;
    }
    seen.add(entry.kind);
    if (entry.kind === "protocol_mismatch") {
      items.push({
        subject: "daemon",
        family: "daemon",
        reason: "protocol_mismatch",
        summary: "Running nodetool-daemon protocol is incompatible with this host.",
        managed: "Stop the incompatible daemon and restart NodeTool so the matching binary starts.",
        bringYourOwn: null,
        fallback: null,
        restart: "Restart the running nodetool-daemon or desktop app."
      });
    } else if (entry.kind === "version_skew") {
      items.push({
        subject: "daemon",
        family: "daemon",
        reason: "version_skew",
        summary: "Running nodetool-daemon version differs from the selected local binary.",
        managed:
          "Strictly newer clients hand off automatically; restart older hosts if a stale daemon remains running.",
        bringYourOwn: null,
        fallback: null,
        restart: "Restart active NodeTool processes sharing this data directory if needed."
      });
    } else {
      items.push({
        subject: "daemon",
        family: "daemon",
        reason: "missing_capability",
        summary: "Running nodetool-daemon lacks one or more expected capabilities.",
        managed: "Upgrade or restart nodetool-daemon so all expected capabilities are advertised.",
        bringYourOwn: null,
        fallback: null,
        restart: "Restart the running nodetool-daemon."
      });
    }
  }
  return items;
}

function buildDiagnosticsInternal(options: NativeDiagnosticsOptions): BuiltDiagnosticsResult {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const versions = options.versions ?? process.versions;
  const libc: LinuxLibc | "not-applicable" =
    platform === "linux"
      ? (options.libc ?? (platform === process.platform ? detectLinuxLibc() : "glibc"))
      : "not-applicable";
  const target: DiagnosticTarget = {
    platform,
    arch,
    key: platformKey(platform, arch),
    libc
  };

  const anchorPath = anchorToPath(options.resolveFrom);
  const host = detectHostKind(options, env, versions, anchorPath);
  const distribution = detectDistributionKind(options, host, env, execPath, versions, anchorPath);

  const daemonCtx = resolveFamilyResolutionContext("daemon", options, platform);
  const runtimeCtx = resolveFamilyResolutionContext("native-runtime", options, platform);

  const resolvePrivate = (serviceId: ServiceId): ResolvedService => {
    const spec = getServiceSpec(serviceId);
    const familyCtx = spec.family === "daemon" ? daemonCtx : runtimeCtx;
    const resolveOpts: ResolveServiceOptions = {
      platform,
      arch,
      ...(platform === "linux" && libc !== "not-applicable" ? { libc } : undefined),
      execPath,
      env,
      ...(options.home !== undefined ? { home: options.home } : undefined),
      ...(options.managedHostRoot !== undefined
        ? { managedHostRoot: options.managedHostRoot }
        : undefined),
      ...(options.appTarget !== undefined ? { appTarget: options.appTarget } : undefined),
      ...(options.moduleDir !== undefined ? { moduleDir: options.moduleDir } : undefined),
      ...(familyCtx.hostAnchor.resolveFrom !== undefined
        ? { resolveFrom: familyCtx.hostAnchor.resolveFrom }
        : undefined),
      ...(familyCtx.hostAnchor.hostPackageDir !== null
        ? { hostPackageDir: familyCtx.hostAnchor.hostPackageDir }
        : undefined),
      ...(familyCtx.expectedVersion !== undefined
        ? { expectedVersion: familyCtx.expectedVersion }
        : undefined),
      ...(familyCtx.resolvePackageDir !== undefined
        ? { resolvePackageDir: familyCtx.resolvePackageDir }
        : undefined),
      ...(options.exists !== undefined ? { exists: options.exists } : undefined),
      ...(options.isFile !== undefined ? { isFile: options.isFile } : undefined),
      ...(options.isDirectory !== undefined ? { isDirectory: options.isDirectory } : undefined),
      ...(options.isExecutable !== undefined ? { isExecutable: options.isExecutable } : undefined),
      ...(options.readFile !== undefined ? { readFile: options.readFile } : undefined)
    };
    return resolveService(serviceId, resolveOpts);
  };

  const privateServices: PrivateServicesMap = {
    "nodetool-daemon": resolvePrivate("nodetool-daemon"),
    "nodetool-scheduler": resolvePrivate("nodetool-scheduler"),
    "nodetool-migrate": resolvePrivate("nodetool-migrate"),
    "nodetool-realtime": resolvePrivate("nodetool-realtime"),
    "nodetool-mcp-relay": resolvePrivate("nodetool-mcp-relay"),
    "nodetool-graph-runner": resolvePrivate("nodetool-graph-runner"),
    "timeline-document-service": resolvePrivate("timeline-document-service")
  };

  const privateSidecarNode = resolveSidecarNode({
    platform,
    env,
    execPath,
    versions,
    ...(options.bundledBackendDir !== undefined
      ? { bundledBackendDir: options.bundledBackendDir }
      : undefined),
    allowPathFallback: options.allowSidecarPathFallback === true,
    ...(options.exists !== undefined ? { exists: options.exists } : undefined),
    ...(options.isFile !== undefined ? { isFile: options.isFile } : undefined),
    ...(options.isExecutable !== undefined ? { isExecutable: options.isExecutable } : undefined)
  });

  const publicServices: DiagnosticServicesMap = {
    "nodetool-daemon": redactPublicServiceStatus(privateServices["nodetool-daemon"], env),
    "nodetool-scheduler": redactPublicServiceStatus(privateServices["nodetool-scheduler"], env),
    "nodetool-migrate": redactPublicServiceStatus(privateServices["nodetool-migrate"], env),
    "nodetool-realtime": redactPublicServiceStatus(privateServices["nodetool-realtime"], env),
    "nodetool-mcp-relay": redactPublicServiceStatus(privateServices["nodetool-mcp-relay"], env),
    "nodetool-graph-runner": redactPublicServiceStatus(
      privateServices["nodetool-graph-runner"],
      env
    ),
    "timeline-document-service": redactPublicServiceStatus(
      privateServices["timeline-document-service"],
      env
    )
  };

  const publicSidecarNode = redactPublicSidecarNode(privateSidecarNode, options, env);

  const backend = computeBackendSelection(options, env, platform, privateServices);
  const daemon = computeDaemonReport(
    options,
    env,
    platform,
    publicServices["nodetool-daemon"],
    backend
  );
  const overridesSet = collectSetOverrideEnvVars(env);

  const remediation: DiagnosticRemediationItem[] = [];
  for (const serviceId of SERVICE_IDS) {
    const item = buildServiceRemediation(publicServices[serviceId], host, target);
    if (item !== null) {
      remediation.push(item);
    }
  }
  const sidecarRemediation = buildSidecarRemediation(publicSidecarNode, host);
  if (sidecarRemediation !== null) {
    remediation.push(sidecarRemediation);
  }
  for (const item of buildDaemonMismatchRemediation(daemon)) {
    remediation.push(item);
  }

  const privateTargets: InternalResolvedTargets = {
    services: privateServices,
    sidecarNode: privateSidecarNode
  };

  const report: NativeDiagnosticsReport = {
    schemaVersion: NATIVE_DIAGNOSTICS_SCHEMA_VERSION,
    host,
    distribution,
    target,
    backend,
    services: publicServices,
    sidecarNode: publicSidecarNode,
    daemon,
    overridesSet,
    remediation
  };

  PRIVATE_REPORT_TARGETS.set(report, privateTargets);
  return { report, privateTargets };
}

/**
 * Build a versioned, strictly read-only, zero-leak diagnostic report covering
 * every catalog service, sidecar Node runtime, shared backend selection,
 * running daemon skew, set override names, and host remediation.
 */
export function buildNativeDiagnosticsReport(
  options: NativeDiagnosticsOptions = {}
): NativeDiagnosticsReport {
  return buildDiagnosticsInternal(options).report;
}

const SERVICE_PROBE_SPECS = {
  "nodetool-daemon": {
    args: [],
    acceptExit: (exitCode: number | null, combined: string): boolean =>
      exitCode === 0 || (exitCode === 2 && /usage:/i.test(combined))
  },
  "nodetool-scheduler": {
    args: ["--help"],
    acceptExit: (exitCode: number | null, combined: string): boolean =>
      exitCode === 0 || (exitCode === 2 && /usage:/i.test(combined))
  },
  "nodetool-migrate": {
    args: [],
    acceptExit: (exitCode: number | null, combined: string): boolean =>
      exitCode === 0 || (exitCode === 2 && /usage:/i.test(combined))
  },
  "nodetool-realtime": {
    args: [],
    acceptExit: (exitCode: number | null, combined: string): boolean =>
      exitCode === 0 || (exitCode !== null && /usage:/i.test(combined))
  },
  "nodetool-mcp-relay": {
    args: ["--help"],
    acceptExit: (exitCode: number | null): boolean => exitCode === 0
  },
  "nodetool-graph-runner": {
    args: [],
    acceptExit: (exitCode: number | null, combined: string): boolean =>
      exitCode === 0 || (exitCode === 2 && /usage:/i.test(combined))
  },
  "timeline-document-service": {
    args: ["--help"],
    acceptExit: (exitCode: number | null): boolean => exitCode === 0
  },
  "sidecar-node": {
    args: ["--version"],
    acceptExit: (exitCode: number | null): boolean => exitCode === 0
  }
} satisfies Readonly<Record<ProbeServiceId, ProbeCommandSpec>>;

function buildCleanProbeEnv(
  baseEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  requiresRunAsNode: boolean
): ChildProcessEnv {
  const caseInsensitive = platform === "win32";
  const allowSet = new Set<string>(
    CLEAN_PROBE_OS_KEYS.map((key) => (caseInsensitive ? key.toLowerCase() : key))
  );
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    const lookup = caseInsensitive ? key.toLowerCase() : key;
    if (allowSet.has(lookup)) {
      entries.set(key, value);
    }
  }
  if (requiresRunAsNode) {
    entries.set("ELECTRON_RUN_AS_NODE", "1");
  }
  return Object.fromEntries(entries);
}

/**
 * Extract an explicitly matched strict version token from probe output.
 * Matches only standalone version lines or known binary version banners so
 * arbitrary stdout/stderr, credentials, URLs, JSON payloads, or truncated
 * secret tails can never pass through.
 */
function extractStrictParsedVersion(stdout: string, stderr: string): string | null {
  const lines = `${stdout}\n${stderr}`.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.length > 96) {
      continue;
    }
    if (
      line.includes("=") ||
      line.includes("://") ||
      line.includes("{") ||
      line.includes("}") ||
      line.includes('"') ||
      line.includes("?") ||
      /authorization\s*:/i.test(line)
    ) {
      continue;
    }
    const standalone = STRICT_STANDALONE_VERSION_RE.exec(line);
    if (standalone?.[1] !== undefined) {
      return standalone[1];
    }
    const banner = STRICT_BANNER_VERSION_RE.exec(line);
    if (banner?.[1] !== undefined) {
      return banner[1];
    }
  }
  return null;
}

/**
 * Run a single opt-in bounded read-only version/help probe against a resolved
 * binary. Never starts or retires a daemon, never mutates config, runs with a
 * clean OS-only environment (zero secrets), and returns strictly structured
 * output without raw stdout, stderr, executable paths, or `Error.message`.
 */
export async function probeService(
  serviceId: ProbeServiceId,
  executable: string,
  options: ProbeServiceOptions = {}
): Promise<ServiceProbeResult> {
  if (
    !isProbeServiceId(serviceId) ||
    executable.trim().length === 0 ||
    executable.startsWith(ENV_PLACEHOLDER_PREFIX)
  ) {
    return {
      service: serviceId,
      ok: false,
      exitCode: null,
      signal: null,
      durationMs: 0,
      timedOut: false,
      parsedVersion: null,
      errorCode: "invalid_service"
    };
  }

  const spec = SERVICE_PROBE_SPECS[serviceId];
  const platform = options.platform ?? process.platform;
  const requestedTimeout = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const clamped = clampTimeoutMs(requestedTimeout);
  const timeoutMs = Math.min(clamped ?? DEFAULT_PROBE_TIMEOUT_MS, MAX_PROBE_TIMEOUT_MS);
  const cleanEnv = buildCleanProbeEnv(
    options.env ?? process.env,
    platform,
    options.requiresRunAsNode === true
  );
  const runner = options.runner ?? runOneShotProcess;
  const startedAt = performance.now();

  try {
    const res = await runner({
      binary: executable,
      args: spec.args,
      env: cleanEnv,
      stdin: "ignore",
      timeoutMs,
      ...(options.signal !== undefined ? { signal: options.signal } : undefined),
      maxStdoutBytes: MAX_PROBE_OUTPUT_BYTES,
      maxStderrBytes: MAX_PROBE_OUTPUT_BYTES,
      killGraceMs: 500,
      postExitCloseGraceMs: 500
    });
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const combined = `${res.stdout}\n${res.stderr}`;
    const ok =
      res.spawned &&
      !res.timedOut &&
      !res.aborted &&
      !res.cancelled &&
      res.signal === null &&
      spec.acceptExit(res.exitCode, combined);
    let errorCode: ProbeErrorCode | null = null;
    if (!ok) {
      if (res.timedOut) {
        errorCode = "timeout";
      } else if (!res.spawned || res.aborted || res.cancelled) {
        errorCode = "spawn_error";
      } else {
        errorCode = "nonzero_exit";
      }
    }
    const parsedVersion = ok ? extractStrictParsedVersion(res.stdout, res.stderr) : null;
    return {
      service: serviceId,
      ok,
      exitCode: res.exitCode,
      signal: res.signal,
      durationMs,
      timedOut: res.timedOut,
      parsedVersion,
      errorCode
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const errno = error instanceof Error ? extractErrnoCode(error) : null;
    return {
      service: serviceId,
      ok: false,
      exitCode: null,
      signal: null,
      durationMs,
      timedOut: false,
      parsedVersion: null,
      errorCode: errno === "ENOENT" ? "not_found" : "spawn_error"
    };
  }
}

async function probeResolvedTargets(
  targets: InternalResolvedTargets,
  options: ProbeServiceOptions = {}
): Promise<Readonly<Partial<Record<ProbeServiceId, ServiceProbeResult>>>> {
  const allowed =
    options.services !== undefined ? new Set<ProbeServiceId>(options.services) : null;
  const results: Partial<Record<ProbeServiceId, ServiceProbeResult>> = {};

  for (const serviceId of SERVICE_IDS) {
    if (allowed !== null && !allowed.has(serviceId)) {
      continue;
    }
    const resolved = targets.services[serviceId];
    if (resolved.status === "found") {
      results[serviceId] = await probeService(serviceId, resolved.executable, options);
    } else if (allowed !== null) {
      results[serviceId] = {
        service: serviceId,
        ok: false,
        exitCode: null,
        signal: null,
        durationMs: 0,
        timedOut: false,
        parsedVersion: null,
        errorCode: resolved.status === "unavailable" ? "not_found" : "invalid_service"
      };
    }
  }

  if (allowed === null || allowed.has("sidecar-node")) {
    const sidecar = targets.sidecarNode;
    if (sidecar.status === "found") {
      results["sidecar-node"] = await probeService("sidecar-node", sidecar.executable, {
        ...options,
        requiresRunAsNode: sidecar.requiresRunAsNode
      });
    } else if (allowed !== null) {
      results["sidecar-node"] = {
        service: "sidecar-node",
        ok: false,
        exitCode: null,
        signal: null,
        durationMs: 0,
        timedOut: false,
        parsedVersion: null,
        errorCode: sidecar.status === "unavailable" ? "not_found" : "invalid_service"
      };
    }
  }

  return results;
}

/**
 * Run bounded opt-in probes against every service in `report` that resolved
 * with `status === "found"` (or the caller-selected subset in `options.services`).
 * Uses private unredacted execution paths captured at report creation so
 * env-override executables can be probed without exposing raw paths in `report`.
 */
export async function probeResolvedServices(
  report: NativeDiagnosticsReport,
  options: ProbeServiceOptions = {}
): Promise<Readonly<Partial<Record<ProbeServiceId, ServiceProbeResult>>>> {
  const privateTargets = PRIVATE_REPORT_TARGETS.get(report);
  if (privateTargets !== undefined) {
    return probeResolvedTargets(privateTargets, options);
  }
  return probeResolvedTargets(
    {
      services: report.services,
      sidecarNode: report.sidecarNode
    },
    options
  );
}

/**
 * Collect the shared native diagnostic report asynchronously, optionally
 * running a caller-provided read-only live daemon inspection and/or opt-in
 * bounded binary probes (`probe: true`).
 */
export async function collectNativeDiagnostics(
  options: CollectNativeDiagnosticsOptions = {}
): Promise<NativeDiagnosticsReport> {
  let liveDaemon = options.liveDaemon;
  if (liveDaemon === undefined && options.inspectDaemon !== undefined) {
    try {
      liveDaemon = await options.inspectDaemon();
    } catch {
      // Never copy arbitrary Error.message text into public diagnostic state.
      liveDaemon = {
        state: "unreachable",
        errorCode: "inspection_error"
      };
    }
  }

  const { report: baseReport, privateTargets } = buildDiagnosticsInternal({
    ...options,
    ...(liveDaemon !== undefined ? { liveDaemon } : undefined)
  });

  if (options.probe !== true) {
    return baseReport;
  }

  const probes = await probeResolvedTargets(privateTargets, {
    ...(options.probeTimeoutMs !== undefined ? { timeoutMs: options.probeTimeoutMs } : undefined),
    ...(options.env !== undefined ? { env: options.env } : undefined),
    ...(options.platform !== undefined ? { platform: options.platform } : undefined),
    ...(options.signal !== undefined ? { signal: options.signal } : undefined),
    ...(options.probeServices !== undefined ? { services: options.probeServices } : undefined),
    ...(options.probeRunner !== undefined ? { runner: options.probeRunner } : undefined)
  });

  const withProbes: NativeDiagnosticsReport = {
    ...baseReport,
    probes
  };
  PRIVATE_REPORT_TARGETS.set(withProbes, privateTargets);
  return withProbes;
}

/** Format a concise, zero-leak human-readable summary of a native diagnostics report. */
export function formatNativeDiagnosticsSummary(report: NativeDiagnosticsReport): string {
  const lines: string[] = [];
  const libcSuffix =
    report.target.libc === "not-applicable" ? "" : ` (${report.target.libc})`;
  lines.push(
    `Native Services (${report.host} / ${report.distribution}, ${report.target.key}${libcSuffix})`
  );
  lines.push(
    `  Backend: database=${report.backend.database.mode}, secrets=${report.backend.secrets.mode}, triggers=${report.backend.triggers.mode}`
  );
  const runningSummary =
    report.daemon.running !== null
      ? ` (${
          report.daemon.running.version !== null
            ? `v${report.daemon.running.version}`
            : "version unknown"
        }, pid ${report.daemon.running.pid ?? "unknown"}, protocol ${
          report.daemon.running.protocolVersion ?? "unknown"
        })`
      : "";
  lines.push(
    `  Daemon:  ${report.daemon.state}${runningSummary}${
      report.daemon.mismatch ? " [MISMATCH]" : ""
    }`
  );
  if (report.overridesSet.length > 0) {
    lines.push(`  Overrides set: ${report.overridesSet.join(", ")}`);
  }
  lines.push("  Services:");
  for (const serviceId of SERVICE_IDS) {
    const resolved = report.services[serviceId];
    if (resolved.status === "found") {
      const meta = [
        resolved.source,
        ...(resolved.version !== undefined ? [`v${resolved.version}`] : []),
        ...(resolved.protocolVersion !== undefined
          ? [`proto ${resolved.protocolVersion}`]
          : [])
      ].join(", ");
      lines.push(`    ${serviceId.padEnd(26)} found (${meta}) ${resolved.executable}`);
    } else {
      lines.push(`    ${serviceId.padEnd(26)} ${resolved.status} (${resolved.reason})`);
    }
  }
  if (report.sidecarNode.status === "found") {
    lines.push(
      `    ${"sidecar-node".padEnd(26)} found (${report.sidecarNode.source}) ${report.sidecarNode.executable}`
    );
  } else {
    lines.push(
      `    ${"sidecar-node".padEnd(26)} ${report.sidecarNode.status} (${report.sidecarNode.reason})`
    );
  }

  if (report.probes !== undefined) {
    const entries = Object.entries(report.probes);
    if (entries.length > 0) {
      lines.push("  Probes:");
      for (const [id, result] of entries) {
        if (result === undefined) {
          continue;
        }
        const status = result.ok ? "ok" : result.timedOut ? "timeout" : "failed";
        const versionSuffix =
          result.parsedVersion !== null ? ` v${result.parsedVersion}` : "";
        const errorSuffix =
          result.errorCode !== null ? ` [${result.errorCode}]` : "";
        lines.push(
          `    ${id.padEnd(26)} ${status} (${result.durationMs} ms)${versionSuffix}${errorSuffix}`
        );
      }
    }
  }

  if (report.remediation.length > 0) {
    lines.push("  Remediation:");
    for (const item of report.remediation) {
      const guidance = item.managed ?? item.bringYourOwn ?? item.fallback ?? item.summary;
      lines.push(`    ${item.subject}: ${guidance}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
