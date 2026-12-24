import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import {
  join,
  posix as posixPath,
  resolve,
  win32 as win32Path
} from "node:path";
import {
  binaryFilename,
  platformPackageName
} from "@nodetool-ai/native-services/catalog";
import {
  resolveService,
  type ResolvedService
} from "@nodetool-ai/native-services/locator";
import type { Diagnostic, RealtimePlan } from "./Types.js";

export type { ResolvedService };

type DaemonClientModule = Pick<
  typeof import("@nodetool-ai/daemon-client"),
  "daemonBundledBinary" | "daemonPlatformPackageName"
>;

let cachedRequireFromHere: NodeRequire | undefined;
let cachedDaemonClient: DaemonClientModule | undefined;

function getRequireFromHere(): NodeRequire {
  cachedRequireFromHere ??= createRequire(import.meta.url);
  return cachedRequireFromHere;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}

function isModuleNotFoundError(error: unknown): boolean {
  const code = getErrorCode(error);
  return code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND";
}

function isDaemonClientModule(value: unknown): value is DaemonClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "daemonBundledBinary" in value &&
    typeof value.daemonBundledBinary === "function" &&
    "daemonPlatformPackageName" in value &&
    typeof value.daemonPlatformPackageName === "function"
  );
}

function loadDaemonClient(): DaemonClientModule | null {
  if (cachedDaemonClient !== undefined) {
    return cachedDaemonClient;
  }
  const req = getRequireFromHere();
  let resolvedPath: string;
  try {
    resolvedPath = req.resolve("@nodetool-ai/daemon-client");
  } catch (error) {
    if (isModuleNotFoundError(error)) {
      return null;
    }
    throw error;
  }
  const loaded: unknown = req(resolvedPath);
  if (!isDaemonClientModule(loaded)) {
    throw new TypeError(
      "@nodetool-ai/daemon-client did not export daemonBundledBinary and daemonPlatformPackageName"
    );
  }
  cachedDaemonClient = loaded;
  return loaded;
}

export const REALTIME_EXECUTABLE_NAME = binaryFilename(
  "nodetool-realtime",
  process.platform
);

const DEFAULT_OFFLINE_TIMEOUT_MS = 60_000;
const DEFAULT_PIPE_CLOSE_GRACE_MS = 2_000;
const DEFAULT_MAX_STDOUT_BYTES = 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 256 * 1024;
const DEFAULT_MAX_BENCH_PROTOCOL_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_TIMEOUT_MS = 2_147_483_647;
const BENCH_PROFILES = new Set<RealtimeBenchProfile>([
  "idle",
  "busy",
  "stall",
  "gpu",
  "swap"
]);
const DIAGNOSTIC_LINE = /^([^/\s]+)\/([^:\s]+):\s*(.*)$/;

export interface RealtimeBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  resolvePackageDir?: (packageName: string) => string | null;
}

export class RealtimeBinaryNotFoundError extends Error {
  readonly code = "ENOENT";
  readonly packageName: string;

  constructor(
    platform: NodeJS.Platform = process.platform,
    arch: string = process.arch
  ) {
    const packageName = realtimePlatformPackageName(platform, arch);
    super(
      `Cannot find ${executableNameFor(platform)} binary. ` +
        `Install ${packageName}, set NODETOOL_REALTIME_PATH, or pass binaryPath explicitly.`
    );
    this.name = "RealtimeBinaryNotFoundError";
    this.packageName = packageName;
  }
}

export type RealtimePlanSource =
  | { readonly plan: RealtimePlan; readonly planPath?: never }
  | { readonly planPath: string; readonly plan?: never };

export interface RealtimeProcessOptions {
  readonly binaryPath?: string;
  readonly binaryOptions?: RealtimeBinaryOptions;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  /** Maximum stdout bytes retained in the returned result (default 1 MiB, keeping the tail). */
  readonly maxStdoutBytes?: number;
  /** Maximum stderr bytes retained in the returned result (default 256 KiB, keeping the tail). */
  readonly maxStderrBytes?: number;
  /** Maximum time to wait for stdio pipes to close after child exit (default 2000 ms). */
  readonly pipeCloseGraceMs?: number;
}

export interface RealtimeOfflineCliOptions {
  /** New directory path with an existing parent (`--out`). */
  readonly outputDir: string;
  /** Duration in seconds: positive integer, decimal, or fraction <= 600. Defaults to `"1"`. */
  readonly duration?: string | number;
  /** Control/render frame rate: positive integer, decimal, or fraction <= 240. Defaults to `"60"`. */
  readonly fps?: string | number;
  /** Pass `--null-audio`. Defaults to `true`. */
  readonly nullAudio?: boolean;
  /** Optional shader catalog path (`--catalog`). */
  readonly catalogPath?: string;
  /** Explicit slot file bindings (`--slot ID=FILE`). */
  readonly slots?: Readonly<Record<string, string>>;
}

export type RealtimeSlotSource = string | Uint8Array;

export type RunRealtimeOfflineOptions = RealtimePlanSource &
  RealtimeProcessOptions &
  Omit<RealtimeOfflineCliOptions, "slots"> & {
    /** Explicit slot bindings (`--slot ID=FILE`), as file paths or raw bytes staged automatically. */
    readonly slots?: Readonly<Record<string, RealtimeSlotSource>>;
  };

export type CheckRealtimePlanOptions = RealtimePlanSource &
  RealtimeProcessOptions &
  Omit<RealtimeOfflineCliOptions, "outputDir" | "slots"> & {
    /** Explicit slot bindings (`--slot ID=FILE`), as file paths or raw bytes staged automatically. */
    readonly slots?: Readonly<Record<string, RealtimeSlotSource>>;
  };

export interface RealtimeOfflineManifest {
  readonly schemaVersion: 1;
  readonly mode: "offline-audio" | "offline-render";
  readonly duration: string;
  readonly fps: string;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly samples: number;
  readonly controlFrames: number;
  readonly imageFrames: number;
  readonly quanta: number;
  readonly sanitizedSamples: number;
  readonly audioFiles: readonly string[];
  readonly analysisEntries?: number;
  readonly analysisLateReads?: number;
  readonly analysisStaleReads?: number;
}

export interface RealtimeOfflineSuccess {
  readonly ok: true;
  readonly exitCode: 0;
  readonly binaryPath: string;
  readonly outputDir: string;
  readonly manifest: RealtimeOfflineManifest;
  readonly audioFilePaths: readonly string[];
  readonly frameFilePaths: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
}

export interface RealtimeOfflineFailure {
  readonly ok: false;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly binaryPath: string;
  readonly outputDir: string;
  readonly diagnostic: Diagnostic | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type RealtimeOfflineResult =
  | RealtimeOfflineSuccess
  | RealtimeOfflineFailure;

export interface RealtimeCheckSuccess {
  readonly ok: true;
  readonly exitCode: 0;
  readonly binaryPath: string;
  readonly manifest: RealtimeOfflineManifest;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RealtimeCheckFailure {
  readonly ok: false;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly binaryPath: string;
  readonly diagnostic: Diagnostic | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type RealtimeCheckResult = RealtimeCheckSuccess | RealtimeCheckFailure;

export type RealtimeBenchProfile = "idle" | "busy" | "stall" | "gpu" | "swap";

export interface RealtimeBenchBudget {
  readonly description?: string;
  readonly audio?: {
    readonly underruns?: number;
    readonly meanRenderMs?: number;
    readonly minRingFillPeriods?: number;
    readonly nonFiniteSamples?: number;
  };
  readonly frames?: {
    readonly maxMissedRefreshes?: number;
    readonly maxMeanIntervalMs?: number;
    readonly maxP999IntervalMs?: number;
    readonly maxBatchesAheadOfFrame?: number;
  };
}

export interface RealtimeBenchCliOptions {
  readonly profile: RealtimeBenchProfile;
  /** Duration in seconds, finite in (0, 3600]. */
  readonly seconds: number;
  /** Target render frame rate, finite in (0, 480]. */
  readonly fps?: number;
  readonly nullAudio?: boolean;
  readonly audioDevice?: string;
  readonly nullGpu?: boolean;
  readonly budgetPath?: string;
  readonly jsonOutputPath?: string;
}

export type RealtimeBudgetSource =
  | { readonly budget?: RealtimeBenchBudget; readonly budgetPath?: never }
  | { readonly budgetPath?: string; readonly budget?: never };

export type RunRealtimeBenchOptions = RealtimePlanSource &
  RealtimeBudgetSource &
  RealtimeProcessOptions &
  Omit<RealtimeBenchCliOptions, "budgetPath">;

export interface RealtimeBenchAudioStats {
  readonly quanta: number;
  readonly renderedQuanta: number;
  readonly meanRenderMs: number;
  readonly maxRenderMs: number;
  readonly p999RenderMs: number;
  readonly quantaOverBudget: number;
  readonly longestOverBudgetRun: number;
  readonly underruns: number;
  readonly missingFrames: number;
  readonly minRingFillFrames: number;
  readonly devicePeriodFrames: number;
  readonly nonFiniteSamples: number;
  readonly planSwaps: number;
}

export interface RealtimeBenchFrameStats {
  readonly adapter: string;
  readonly targetFps: number;
  readonly framesRendered: number;
  readonly missedRefreshes: number;
  readonly visualClockCorrections: number;
  readonly meanIntervalMs: number;
  readonly p999IntervalMs: number;
  readonly maxIntervalMs: number;
  readonly measuredRefreshPeriodMs: number;
  readonly batchUnitsSubmitted: number;
  readonly batchUnitsCompleted: number;
  readonly maxBatchesAheadOfFrame: number;
  readonly renderScale: number;
  readonly scaleStepDowns: number;
  readonly scaleStepUps: number;
  readonly pollCycles: number;
  readonly deviceLost: boolean;
}

export interface RealtimeBenchReport {
  readonly profile: RealtimeBenchProfile;
  readonly seconds: number;
  readonly audio: RealtimeBenchAudioStats;
  readonly frames: RealtimeBenchFrameStats;
  readonly worker: {
    readonly stalls: number;
    readonly planUpdates: number;
  };
  readonly budget?: {
    readonly file: string;
    readonly misses: readonly string[];
  };
}

export interface RealtimeBenchSuccess {
  readonly ok: true;
  readonly exitCode: 0;
  readonly binaryPath: string;
  readonly report: RealtimeBenchReport;
  readonly budgetPassed: true;
  readonly budgetMisses: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
}

export interface RealtimeBenchFailure {
  readonly ok: false;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly binaryPath: string;
  readonly report: RealtimeBenchReport | null;
  readonly budgetPassed: false;
  readonly budgetMisses: readonly string[];
  readonly stdout: string;
  readonly stderr: string;
}

export type RealtimeBenchResult = RealtimeBenchSuccess | RealtimeBenchFailure;

export interface RealtimeWavData {
  readonly audioFormat: 3;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitsPerSample: 32;
  readonly frames: number;
  readonly samples: Float32Array;
}

/** Options accepted by the strict typed `resolveRealtimeService()` adapter. */
export interface ResolveRealtimeServiceOptions extends RealtimeBinaryOptions {
  readonly invocationDir?: string;
  readonly managedHostRoot?: string;
  readonly managedHostExecutable?: string;
  readonly expectedVersion?: string;
  readonly isFile?: (path: string) => boolean;
  readonly isExecutable?: (path: string) => boolean;
  readonly readFile?: (path: string) => string;
}

/** Optional npm package name holding the prebuilt daemon/realtime bundle for one platform/arch pair. */
export function realtimePlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return platformPackageName("nodetool-realtime", platform, arch);
}

function executableNameFor(platform: NodeJS.Platform): string {
  return binaryFilename("nodetool-realtime", platform);
}

/**
 * Resolve `nodetool-realtime` as a typed `ResolvedService` through
 * `@nodetool-ai/native-services/locator` (host-anchored).
 */
export function resolveRealtimeService(
  explicitPath?: string,
  options?: ResolveRealtimeServiceOptions
): ResolvedService {
  return resolveService("nodetool-realtime", {
    explicitPath,
    invocationDir: options?.invocationDir,
    managedHostRoot: options?.managedHostRoot,
    managedHostExecutable: options?.managedHostExecutable,
    platform: options?.platform,
    arch: options?.arch,
    execPath: options?.execPath,
    env: options?.env,
    resolveFrom: import.meta.url,
    resolvePackageDir: options?.resolvePackageDir,
    expectedVersion: options?.expectedVersion,
    exists: options?.exists,
    isFile: options?.isFile,
    isExecutable: options?.isExecutable,
    readFile: options?.readFile
  });
}

/**
 * Locate the `nodetool-realtime` binary: explicit path,
 * `NODETOOL_REALTIME_PATH`, beside the current executable, macOS bundle
 * `../Helpers`, then the optional platform package
 * `@nodetool-ai/daemon-<platform>-<arch>`. Returns null when absent.
 */
export function realtimeBinary(
  explicitPath?: string,
  options?: RealtimeBinaryOptions
): string | null {
  const trimmedExplicit = explicitPath?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.NODETOOL_REALTIME_PATH?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const exists = options?.exists ?? existsSync;

  const localResolved = resolveService("nodetool-realtime", {
    platform,
    arch,
    execPath: options?.execPath ?? process.execPath,
    env: {},
    resolvePackageDir: () => null,
    isFile: exists,
    isExecutable: exists
  });
  if (localResolved.status === "found") {
    return localResolved.executable;
  }

  const daemonClient = loadDaemonClient();
  if (daemonClient) {
    const fromDaemonClient = daemonClient.daemonBundledBinary("nodetool-realtime", {
      platform,
      arch,
      exists,
      resolvePackageDir: options?.resolvePackageDir
    });
    if (fromDaemonClient !== null || options?.resolvePackageDir !== undefined) {
      return fromDaemonClient;
    }
  }

  const pkgName = realtimePlatformPackageName(platform, arch);
  const pathOps =
    platform === "win32"
      ? win32Path
      : platform === process.platform
        ? { join }
        : posixPath;
  const useLegacyCompat =
    options?.exists !== undefined || options?.resolvePackageDir !== undefined;
  let syntheticManifestPath: string | null = null;
  const compatResolvePackageDir = options?.resolvePackageDir
    ? (packageName: string): string | null => {
        const dir = options.resolvePackageDir?.(packageName) ?? null;
        if (dir !== null && useLegacyCompat) {
          const manifestPath = pathOps.join(dir, "package.json");
          if (!exists(manifestPath)) {
            syntheticManifestPath = manifestPath;
          }
        }
        return dir;
      }
    : undefined;

  const pkgResolved = resolveService("nodetool-realtime", {
    platform,
    arch,
    execPath: "",
    env: {},
    resolveFrom: import.meta.url,
    resolvePackageDir: compatResolvePackageDir,
    isFile: (filePath: string): boolean =>
      filePath === syntheticManifestPath || exists(filePath),
    isExecutable: (filePath: string): boolean => exists(filePath),
    readFile: (filePath: string): string =>
      filePath === syntheticManifestPath
        ? JSON.stringify({ name: pkgName })
        : readFileSync(filePath, "utf8")
  });
  return pkgResolved.status === "found" ? pkgResolved.executable : null;
}

/** Resolve `nodetool-realtime` or throw `RealtimeBinaryNotFoundError`. */
export function requireRealtimeBinary(
  explicitPath?: string,
  options?: RealtimeBinaryOptions
): string {
  const binary = realtimeBinary(explicitPath, options);
  if (!binary) {
    throw new RealtimeBinaryNotFoundError(
      options?.platform ?? process.platform,
      options?.arch ?? process.arch
    );
  }
  return binary;
}

function formatClockParam(
  value: string | number | undefined,
  fallback: string,
  name: string,
  maximum: number
): string {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0 || value > maximum) {
      throw new RangeError(`${name} must be finite and in (0, ${maximum}]`);
    }
    const fixed = value.toFixed(6).replace(/\.?0+$/, "");
    if (fixed === "0" || fixed === "-0") {
      throw new RangeError(
        `${name} is too small to represent with 6 decimal digits; pass a "num/den" fraction string`
      );
    }
    return fixed;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new RangeError(`${name} must not be empty`);
  }
  return trimmed;
}

/** Build the exact CLI argv for `nodetool-realtime live <plan.json> ...`. */
export function buildRealtimeOfflineArgs(
  planPath: string,
  options: RealtimeOfflineCliOptions
): string[] {
  const trimmedPlan = planPath.trim();
  if (!trimmedPlan) {
    throw new Error("planPath must not be empty");
  }
  const outputDir = options.outputDir.trim();
  if (!outputDir) {
    throw new Error("outputDir must not be empty");
  }
  // `offline_main.cpp` routes `live bench ...` to `liveBenchMain`; resolve a literal `"bench"` path.
  const safePlanPath = trimmedPlan === "bench" ? resolve(trimmedPlan) : trimmedPlan;
  const duration = formatClockParam(options.duration, "1", "duration", 600);
  const fps = formatClockParam(options.fps, "60", "fps", 240);
  const args = [
    "live",
    safePlanPath,
    "--duration",
    duration,
    "--fps",
    fps,
    "--out",
    outputDir
  ];
  if (options.nullAudio ?? true) {
    args.push("--null-audio");
  }
  const catalog = options.catalogPath?.trim();
  if (catalog) {
    args.push("--catalog", catalog);
  }
  if (options.slots) {
    for (const [id, filePath] of Object.entries(options.slots)) {
      if (!id || id.includes("=")) {
        throw new Error(`Invalid slot id "${id}": must be non-empty and cannot contain "="`);
      }
      const trimmedPath = filePath.trim();
      if (!trimmedPath) {
        throw new Error(`Slot "${id}" file path must not be empty`);
      }
      args.push("--slot", `${id}=${trimmedPath}`);
    }
  }
  return args;
}

/** Build the exact CLI argv for `nodetool-realtime live bench <plan.json> ...`. */
export function buildRealtimeBenchArgs(
  planPath: string,
  options: RealtimeBenchCliOptions
): string[] {
  const trimmedPlan = planPath.trim();
  if (!trimmedPlan) {
    throw new Error("planPath must not be empty");
  }
  if (!BENCH_PROFILES.has(options.profile)) {
    throw new Error(
      `Unknown bench profile "${String(options.profile)}": expected idle, busy, stall, gpu, or swap`
    );
  }
  if (
    !Number.isFinite(options.seconds) ||
    options.seconds <= 0 ||
    options.seconds > 3600
  ) {
    throw new RangeError("seconds must be finite and in (0, 3600]");
  }
  if (
    options.fps !== undefined &&
    (!Number.isFinite(options.fps) || options.fps <= 0 || options.fps > 480)
  ) {
    throw new RangeError("fps must be finite and in (0, 480]");
  }
  const args = [
    "live",
    "bench",
    trimmedPlan,
    "--profile",
    options.profile,
    "--seconds",
    String(options.seconds)
  ];
  if (options.fps !== undefined) {
    args.push("--fps", String(options.fps));
  }
  if (options.nullAudio) {
    args.push("--null-audio");
  }
  const audioDevice = options.audioDevice?.trim();
  if (audioDevice) {
    args.push("--audio-device", audioDevice);
  }
  if (options.nullGpu) {
    args.push("--null-gpu");
  }
  const budgetPath = options.budgetPath?.trim();
  if (budgetPath) {
    args.push("--budget", budgetPath);
  }
  const jsonOutputPath = options.jsonOutputPath?.trim();
  if (jsonOutputPath) {
    args.push("--json", jsonOutputPath);
  }
  return args;
}

/** Parse `<node>/<reason>: <detail>` diagnostics emitted on stderr by `nodetool-realtime`. */
export function parseRealtimeDiagnostic(stderr: string): Diagnostic | null {
  for (const rawLine of stderr.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const match = DIAGNOSTIC_LINE.exec(line);
    if (match) {
      return {
        node: match[1]!,
        reason: match[2]!,
        detail: match[3]!
      };
    }
  }
  return null;
}

/**
 * Parse an IEEE float32 WAV exported by `nodetool-realtime` by walking RIFF
 * chunks with word-alignment padding (never fixed header offsets).
 */
export function parseRealtimeWav(bytes: Uint8Array): RealtimeWavData {
  if (bytes.byteLength < 12) {
    throw new Error("Invalid WAV: file is shorter than 12 bytes");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tagAt = (offset: number): string =>
    String.fromCharCode(
      bytes[offset]!,
      bytes[offset + 1]!,
      bytes[offset + 2]!,
      bytes[offset + 3]!
    );
  if (tagAt(0) !== "RIFF" || tagAt(8) !== "WAVE") {
    throw new Error("Invalid WAV: missing RIFF/WAVE header");
  }

  let fmt:
    | {
        audioFormat: number;
        channels: number;
        sampleRate: number;
        bitsPerSample: number;
      }
    | null = null;
  let dataSlice: { offset: number; size: number } | null = null;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = tagAt(offset);
    const declaredSize = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;
    const remaining = bytes.byteLength - bodyStart;
    if (declaredSize > remaining) {
      throw new Error(
        `Invalid WAV: truncated "${chunkId}" chunk (declared ${declaredSize} bytes, ${remaining} available)`
      );
    }
    if (chunkId === "fmt ") {
      if (declaredSize < 16) {
        throw new Error("Invalid WAV: truncated fmt chunk");
      }
      fmt = {
        audioFormat: view.getUint16(bodyStart, true),
        channels: view.getUint16(bodyStart + 2, true),
        sampleRate: view.getUint32(bodyStart + 4, true),
        bitsPerSample: view.getUint16(bodyStart + 14, true)
      };
    } else if (chunkId === "data") {
      dataSlice = { offset: bodyStart, size: declaredSize };
    }
    const padded = declaredSize + (declaredSize & 1);
    const next = bodyStart + padded;
    if (next <= offset) {
      break;
    }
    offset = next;
  }

  if (!fmt) {
    throw new Error("Invalid WAV: missing fmt chunk");
  }
  if (!dataSlice) {
    throw new Error("Invalid WAV: missing data chunk");
  }
  if (fmt.audioFormat !== 3 || fmt.bitsPerSample !== 32) {
    throw new Error(
      `Unsupported WAV format: expected IEEE float32 (format 3, 32-bit), got format ${fmt.audioFormat}, ${fmt.bitsPerSample}-bit`
    );
  }
  if (fmt.channels === 0 || fmt.sampleRate === 0) {
    throw new Error("Invalid WAV: channels and sampleRate must be positive");
  }
  const frameBytes = fmt.channels * 4;
  if (dataSlice.size % frameBytes !== 0) {
    throw new Error(
      `Invalid WAV: data chunk length ${dataSlice.size} is not aligned to ${frameBytes}-byte frames`
    );
  }
  const sampleCount = dataSlice.size / 4;
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getFloat32(dataSlice.offset + i * 4, true);
  }
  return {
    audioFormat: 3,
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: 32,
    frames: sampleCount / fmt.channels,
    samples
  };
}

/**
 * Encode mono or stereo planar Float32Arrays into the planar float32
 * little-endian PCM byte layout expected by `nodetool-realtime --slot`.
 */
export function encodePlanarFloat32Pcm(
  channels: readonly Float32Array[]
): Uint8Array {
  if (channels.length !== 1 && channels.length !== 2) {
    throw new RangeError("Planar PCM must have 1 (mono) or 2 (stereo) channels");
  }
  const frames = channels[0]!.length;
  if (frames === 0) {
    throw new RangeError("Planar PCM must contain at least one frame");
  }
  for (let ch = 1; ch < channels.length; ch++) {
    if (channels[ch]!.length !== frames) {
      throw new RangeError("All planar PCM channels must have identical frame lengths");
    }
  }
  const out = new Uint8Array(channels.length * frames * 4);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let ch = 0; ch < channels.length; ch++) {
    const channelData = channels[ch]!;
    for (let frame = 0; frame < frames; frame++) {
      const value = channelData[frame]!;
      if (!Number.isFinite(value)) {
        throw new RangeError(`Non-finite PCM sample at channel ${ch}, frame ${frame}`);
      }
      view.setFloat32((ch * frames + frame) * 4, value, true);
    }
  }
  return out;
}

interface ExecResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly protocolStdout?: string;
  readonly protocolStdoutTruncated?: boolean;
}

function createAbortError(): Error {
  const error = new Error("nodetool-realtime execution aborted");
  error.name = "AbortError";
  return error;
}

function parseClockValue(
  value: string | number | undefined,
  fallback: number
): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  if (slash !== -1) {
    const numerator = Number(trimmed.slice(0, slash));
    const denominator = Number(trimmed.slice(slash + 1));
    if (
      Number.isFinite(numerator) &&
      Number.isFinite(denominator) &&
      numerator > 0 &&
      denominator > 0
    ) {
      return numerator / denominator;
    }
    return fallback;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

class RealtimeTimeoutError extends Error {
  readonly code = "ETIMEDOUT";

  constructor(timeoutMs: number) {
    super(`nodetool-realtime timed out after ${timeoutMs}ms`);
  }
}

function normalizeTimeoutMs(timeoutMs: number | undefined): number | undefined {
  const resolved = timeoutMs ?? DEFAULT_OFFLINE_TIMEOUT_MS;
  if (!Number.isFinite(resolved) || resolved <= 0) {
    return undefined;
  }
  return Math.min(resolved, MAX_TIMEOUT_MS);
}

function defaultOfflineTimeoutMs(
  duration: string | number | undefined,
  fps: string | number | undefined
): number {
  const durationSeconds = parseClockValue(duration, 1);
  const frameRate = parseClockValue(fps, 60);
  const estimatedFrames = Math.ceil(durationSeconds * frameRate);
  const raw = Math.max(
    DEFAULT_OFFLINE_TIMEOUT_MS,
    Math.ceil(durationSeconds * 1000) + 30_000,
    Math.ceil(estimatedFrames * 10) + 30_000
  );
  return Number.isFinite(raw) ? Math.min(raw, MAX_TIMEOUT_MS) : MAX_TIMEOUT_MS;
}

function resolveOptionPath(baseDir: string, path: string): string {
  const trimmed = path.trim();
  return trimmed ? resolve(baseDir, trimmed) : path;
}

function normalizeMaxOutputBytes(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function normalizePipeCloseGraceMs(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_PIPE_CLOSE_GRACE_MS;
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError("pipeCloseGraceMs must be a finite non-negative number");
  }
  return Math.min(value, MAX_TIMEOUT_MS);
}

function createUtf8TailBuffer(maxBytes: number): {
  push(chunk: Buffer | string): void;
  toString(): string;
} {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  return {
    push(chunk: Buffer | string): void {
      if (maxBytes <= 0 || chunk.length === 0) {
        return;
      }
      const buf = Buffer.isBuffer(chunk)
        ? Buffer.from(chunk)
        : Buffer.from(chunk, "utf8");
      if (buf.length === 0) {
        return;
      }
      if (buf.length >= maxBytes) {
        chunks.length = 0;
        chunks.push(buf.subarray(buf.length - maxBytes));
        totalBytes = maxBytes;
        return;
      }
      chunks.push(buf);
      totalBytes += buf.length;
      while (totalBytes > maxBytes && chunks.length > 0) {
        const overflow = totalBytes - maxBytes;
        const first = chunks[0]!;
        if (first.length <= overflow) {
          chunks.shift();
          totalBytes -= first.length;
        } else {
          chunks[0] = first.subarray(overflow);
          totalBytes -= overflow;
        }
      }
    },
    toString(): string {
      if (chunks.length === 0) {
        return "";
      }
      const combined =
        chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalBytes);
      let start = 0;
      // Drop orphaned UTF-8 continuation bytes after tail truncation.
      while (start < combined.length && (combined[start]! & 0xc0) === 0x80) {
        start += 1;
      }
      return combined.subarray(start).toString("utf8");
    }
  };
}

function createBoundedUtf8HeadBuffer(maxBytes: number): {
  push(chunk: Buffer | string): void;
  toResult(): { readonly text: string; readonly truncated: boolean };
} {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let truncated = false;
  return {
    push(chunk: Buffer | string): void {
      if (truncated || chunk.length === 0) {
        return;
      }
      const buf = Buffer.isBuffer(chunk)
        ? Buffer.from(chunk)
        : Buffer.from(chunk, "utf8");
      if (buf.length === 0) {
        return;
      }
      if (totalBytes + buf.length > maxBytes) {
        chunks.length = 0;
        totalBytes = 0;
        truncated = true;
        return;
      }
      chunks.push(buf);
      totalBytes += buf.length;
    },
    toResult(): { readonly text: string; readonly truncated: boolean } {
      if (truncated || chunks.length === 0) {
        return { text: "", truncated };
      }
      const combined =
        chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalBytes);
      return { text: combined.toString("utf8"), truncated: false };
    }
  };
}

function execRealtime(
  binaryPath: string,
  args: readonly string[],
  options: Pick<
    RealtimeProcessOptions,
    | "timeoutMs"
    | "signal"
    | "env"
    | "cwd"
    | "maxStdoutBytes"
    | "maxStderrBytes"
    | "pipeCloseGraceMs"
  > & {
    readonly maxProtocolStdoutBytes?: number;
  }
): Promise<ExecResult> {
  const maxStdoutBytes = normalizeMaxOutputBytes(
    options.maxStdoutBytes,
    DEFAULT_MAX_STDOUT_BYTES,
    "maxStdoutBytes"
  );
  const maxStderrBytes = normalizeMaxOutputBytes(
    options.maxStderrBytes,
    DEFAULT_MAX_STDERR_BYTES,
    "maxStderrBytes"
  );
  const pipeCloseGraceMs = normalizePipeCloseGraceMs(options.pipeCloseGraceMs);
  return new Promise((resolvePromise, rejectPromise) => {
    const signal = options.signal;
    if (signal?.aborted) {
      rejectPromise(createAbortError());
      return;
    }

    const child = spawn(binaryPath, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });

    const stdoutBuffer = createUtf8TailBuffer(maxStdoutBytes);
    const stderrBuffer = createUtf8TailBuffer(maxStderrBytes);
    const protocolStdoutBuffer =
      options.maxProtocolStdoutBytes !== undefined
        ? createBoundedUtf8HeadBuffer(options.maxProtocolStdoutBytes)
        : null;
    let settled = false;
    let pendingError: Error | null = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let pipeCloseTimer: ReturnType<typeof setTimeout> | undefined;
    let stdoutClosed = child.stdout === null;
    let stderrClosed = child.stderr === null;

    const cleanup = (): void => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
      if (pipeCloseTimer !== undefined) {
        clearTimeout(pipeCloseTimer);
        pipeCloseTimer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const destroyStdio = (): void => {
      if (child.stdout && !child.stdout.destroyed) {
        child.stdout.destroy();
      }
      if (child.stderr && !child.stderr.destroyed) {
        child.stderr.destroy();
      }
    };

    const killChild = (): void => {
      if (
        killTimer === undefined &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        }, 1_000);
      }
    };

    const finishResolve = (result: ExecResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolvePromise(result);
    };

    const finishReject = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      rejectPromise(error);
    };

    const finalize = (
      exitCode: number | null,
      termSignal: NodeJS.Signals | null
    ): void => {
      if (pendingError !== null) {
        finishReject(pendingError);
      } else {
        const protocolResult = protocolStdoutBuffer?.toResult();
        finishResolve({
          exitCode,
          signal: termSignal,
          stdout: stdoutBuffer.toString(),
          stderr: stderrBuffer.toString(),
          protocolStdout: protocolResult?.text,
          protocolStdoutTruncated: protocolResult?.truncated
        });
      }
    };

    const cancelWith = (error: Error): void => {
      if (settled || pendingError !== null) {
        return;
      }
      pendingError = error;
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      signal?.removeEventListener("abort", onAbort);
      if (child.exitCode !== null || child.signalCode !== null) {
        destroyStdio();
        finishReject(error);
        return;
      }
      killChild();
    };

    const onAbort = (): void => {
      cancelWith(createAbortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
    const timeoutTimer =
      timeoutMs !== undefined
        ? setTimeout(() => {
            cancelWith(new RealtimeTimeoutError(timeoutMs));
          }, timeoutMs)
        : undefined;

    child.stdout.on("data", (chunk: Buffer | string) => {
      if (!settled) {
        stdoutBuffer.push(chunk);
        protocolStdoutBuffer?.push(chunk);
      }
    });
    child.stdout.once("close", () => {
      stdoutClosed = true;
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (!settled) {
        stderrBuffer.push(chunk);
      }
    });
    child.stderr.once("close", () => {
      stderrClosed = true;
    });
    child.once("error", (error: Error) => {
      if (child.pid === undefined || pendingError === null) {
        finishReject(pendingError ?? error);
      }
    });
    child.once("exit", (exitCode, termSignal) => {
      if (settled) {
        return;
      }
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
      if (!stdoutClosed || !stderrClosed) {
        pipeCloseTimer = setTimeout(() => {
          pipeCloseTimer = undefined;
          destroyStdio();
          finalize(exitCode, termSignal);
        }, pipeCloseGraceMs);
      }
    });
    child.once("close", (exitCode, termSignal) => {
      finalize(exitCode, termSignal);
    });
  });
}

function parseManifest(raw: string): RealtimeOfflineManifest {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid nodetool-realtime manifest.json: expected JSON object");
  }
  if (
    !("schemaVersion" in parsed) ||
    parsed.schemaVersion !== 1 ||
    !("mode" in parsed) ||
    (parsed.mode !== "offline-audio" && parsed.mode !== "offline-render") ||
    !("duration" in parsed) ||
    typeof parsed.duration !== "string" ||
    !("fps" in parsed) ||
    typeof parsed.fps !== "string" ||
    !("sampleRate" in parsed) ||
    typeof parsed.sampleRate !== "number" ||
    !("channels" in parsed) ||
    (parsed.channels !== 1 && parsed.channels !== 2) ||
    !("samples" in parsed) ||
    typeof parsed.samples !== "number" ||
    !("controlFrames" in parsed) ||
    typeof parsed.controlFrames !== "number" ||
    !("imageFrames" in parsed) ||
    typeof parsed.imageFrames !== "number" ||
    !("quanta" in parsed) ||
    typeof parsed.quanta !== "number" ||
    !("sanitizedSamples" in parsed) ||
    typeof parsed.sanitizedSamples !== "number" ||
    !("audioFiles" in parsed) ||
    !Array.isArray(parsed.audioFiles) ||
    !parsed.audioFiles.every((entry): entry is string => typeof entry === "string")
  ) {
    throw new Error("Invalid nodetool-realtime manifest.json: missing required fields");
  }
  const manifest: {
    -readonly [K in keyof RealtimeOfflineManifest]: RealtimeOfflineManifest[K];
  } = {
    schemaVersion: 1,
    mode: parsed.mode,
    duration: parsed.duration,
    fps: parsed.fps,
    sampleRate: parsed.sampleRate,
    channels: parsed.channels,
    samples: parsed.samples,
    controlFrames: parsed.controlFrames,
    imageFrames: parsed.imageFrames,
    quanta: parsed.quanta,
    sanitizedSamples: parsed.sanitizedSamples,
    audioFiles: parsed.audioFiles
  };
  if ("analysisEntries" in parsed && typeof parsed.analysisEntries === "number") {
    manifest.analysisEntries = parsed.analysisEntries;
  }
  if ("analysisLateReads" in parsed && typeof parsed.analysisLateReads === "number") {
    manifest.analysisLateReads = parsed.analysisLateReads;
  }
  if ("analysisStaleReads" in parsed && typeof parsed.analysisStaleReads === "number") {
    manifest.analysisStaleReads = parsed.analysisStaleReads;
  }
  return manifest;
}

function isBenchReport(value: unknown): value is RealtimeBenchReport {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return (
    "profile" in value &&
    typeof value.profile === "string" &&
    "audio" in value &&
    typeof value.audio === "object" &&
    value.audio !== null &&
    !Array.isArray(value.audio) &&
    "frames" in value &&
    typeof value.frames === "object" &&
    value.frames !== null &&
    !Array.isArray(value.frames)
  );
}

function parseBenchReport(raw: string): RealtimeBenchReport | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isBenchReport(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractBudgetMisses(
  report: RealtimeBenchReport | null,
  stderr: string
): readonly string[] {
  if (report?.budget && Array.isArray(report.budget.misses)) {
    return report.budget.misses;
  }
  const misses: string[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    const prefix = "budget miss: ";
    if (line.startsWith(prefix)) {
      misses.push(line.slice(prefix.length));
    }
  }
  return misses;
}

/**
 * Execute `nodetool-realtime live <plan.json>` offline to render WAV audio
 * (and PNG frames on GPU-enabled builds) into `outputDir`.
 */
export async function runRealtimeOffline(
  options: RunRealtimeOfflineOptions
): Promise<RealtimeOfflineResult> {
  const binaryPath = requireRealtimeBinary(
    options.binaryPath,
    options.binaryOptions
  );
  let stagingDir: string | undefined;
  const ensureStagingDir = async (): Promise<string> => {
    if (!stagingDir) {
      stagingDir = await mkdtemp(join(tmpdir(), "nodetool-realtime-stage-"));
    }
    return stagingDir;
  };

  try {
    const baseDir = resolve(options.cwd ?? process.cwd());
    const outputDir = resolveOptionPath(baseDir, options.outputDir);
    const catalogPath =
      options.catalogPath !== undefined
        ? resolveOptionPath(baseDir, options.catalogPath)
        : undefined;
    let planPath: string;
    if ("planPath" in options && options.planPath !== undefined) {
      planPath = resolveOptionPath(baseDir, options.planPath);
    } else if ("plan" in options && options.plan !== undefined) {
      const dir = await ensureStagingDir();
      planPath = join(dir, "plan.json");
      await writeFile(planPath, JSON.stringify(options.plan), "utf8");
    } else {
      throw new Error("Either plan or planPath must be provided");
    }

    let resolvedSlots: Record<string, string> | undefined;
    if (options.slots) {
      resolvedSlots = {};
      let slotIndex = 0;
      for (const [id, source] of Object.entries(options.slots)) {
        if (typeof source === "string") {
          resolvedSlots[id] = resolveOptionPath(baseDir, source);
        } else {
          const dir = await ensureStagingDir();
          const slotPath = join(dir, `slot-${slotIndex++}.bin`);
          await writeFile(slotPath, source);
          resolvedSlots[id] = slotPath;
        }
      }
    }

    const args = buildRealtimeOfflineArgs(planPath, {
      outputDir,
      duration: options.duration,
      fps: options.fps,
      nullAudio: options.nullAudio,
      catalogPath,
      slots: resolvedSlots
    });
    const timeoutMs =
      options.timeoutMs ??
      defaultOfflineTimeoutMs(options.duration, options.fps);
    const exec = await execRealtime(binaryPath, args, {
      ...options,
      cwd: baseDir,
      timeoutMs
    });
    if (exec.exitCode !== 0) {
      return {
        ok: false,
        exitCode: exec.exitCode,
        signal: exec.signal,
        binaryPath,
        outputDir,
        diagnostic: parseRealtimeDiagnostic(exec.stderr),
        stdout: exec.stdout,
        stderr: exec.stderr
      };
    }

    const manifestRaw = await readFile(join(outputDir, "manifest.json"), "utf8");
    const manifest = parseManifest(manifestRaw);
    const audioFilePaths = manifest.audioFiles.map((file) =>
      join(outputDir, file)
    );
    const frameFilePaths = Array.from(
      { length: manifest.imageFrames },
      (_, frame) =>
        join(outputDir, `frame-${String(frame).padStart(6, "0")}.png`)
    );

    return {
      ok: true,
      exitCode: 0,
      binaryPath,
      outputDir,
      manifest,
      audioFilePaths,
      frameFilePaths,
      stdout: exec.stdout,
      stderr: exec.stderr
    };
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }
}

/**
 * Validate and dry-run a compiled realtime plan against `nodetool-realtime`
 * inside a temporary directory that is always removed on exit.
 */
export async function checkRealtimePlan(
  options: CheckRealtimePlanOptions
): Promise<RealtimeCheckResult> {
  const tempRoot = await mkdtemp(join(tmpdir(), "nodetool-realtime-check-"));
  try {
    const common = {
      binaryPath: options.binaryPath,
      binaryOptions: options.binaryOptions,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      env: options.env,
      cwd: options.cwd,
      maxStdoutBytes: options.maxStdoutBytes,
      maxStderrBytes: options.maxStderrBytes,
      pipeCloseGraceMs: options.pipeCloseGraceMs,
      duration: options.duration ?? "0.01",
      fps: options.fps ?? "60",
      nullAudio: options.nullAudio ?? true,
      catalogPath: options.catalogPath,
      slots: options.slots,
      outputDir: join(tempRoot, "out")
    };
    const result = await runRealtimeOffline(
      options.planPath !== undefined
        ? { ...common, planPath: options.planPath }
        : { ...common, plan: options.plan }
    );
    if (result.ok) {
      return {
        ok: true,
        exitCode: 0,
        binaryPath: result.binaryPath,
        manifest: result.manifest,
        stdout: result.stdout,
        stderr: result.stderr
      };
    }
    return {
      ok: false,
      exitCode: result.exitCode,
      signal: result.signal,
      binaryPath: result.binaryPath,
      diagnostic: result.diagnostic,
      stdout: result.stdout,
      stderr: result.stderr
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Execute `nodetool-realtime live bench` and parse its JSON report and budget
 * results. Exit 0 indicates success; exit 1 returns the parsed report with
 * `budgetPassed: false` and `budgetMisses`; exit 2 indicates a CLI/runtime error.
 */
export async function runRealtimeBench(
  options: RunRealtimeBenchOptions
): Promise<RealtimeBenchResult> {
  const binaryPath = requireRealtimeBinary(
    options.binaryPath,
    options.binaryOptions
  );
  let stagingDir: string | undefined;
  const ensureStagingDir = async (): Promise<string> => {
    if (!stagingDir) {
      stagingDir = await mkdtemp(join(tmpdir(), "nodetool-realtime-bench-"));
    }
    return stagingDir;
  };

  try {
    const baseDir = resolve(options.cwd ?? process.cwd());
    let planPath: string;
    if ("planPath" in options && options.planPath !== undefined) {
      planPath = resolveOptionPath(baseDir, options.planPath);
    } else if ("plan" in options && options.plan !== undefined) {
      const dir = await ensureStagingDir();
      planPath = join(dir, "plan.json");
      await writeFile(planPath, JSON.stringify(options.plan), "utf8");
    } else {
      throw new Error("Either plan or planPath must be provided");
    }

    let budgetPath: string | undefined;
    if ("budgetPath" in options && options.budgetPath !== undefined) {
      budgetPath = resolveOptionPath(baseDir, options.budgetPath);
    } else if ("budget" in options && options.budget !== undefined) {
      const dir = await ensureStagingDir();
      budgetPath = join(dir, "budget.json");
      await writeFile(budgetPath, JSON.stringify(options.budget), "utf8");
    }

    const jsonOutputPath =
      options.jsonOutputPath !== undefined
        ? resolveOptionPath(baseDir, options.jsonOutputPath)
        : undefined;

    const args = buildRealtimeBenchArgs(planPath, {
      profile: options.profile,
      seconds: options.seconds,
      fps: options.fps,
      nullAudio: options.nullAudio,
      audioDevice: options.audioDevice,
      nullGpu: options.nullGpu,
      budgetPath,
      jsonOutputPath
    });

    const rawBenchTimeoutMs = Math.max(
      DEFAULT_OFFLINE_TIMEOUT_MS,
      Math.ceil(options.seconds * 1000) + 30_000
    );
    const timeoutMs =
      options.timeoutMs ??
      (Number.isFinite(rawBenchTimeoutMs)
        ? Math.min(rawBenchTimeoutMs, MAX_TIMEOUT_MS)
        : MAX_TIMEOUT_MS);

    const exec = await execRealtime(binaryPath, args, {
      ...options,
      cwd: baseDir,
      timeoutMs,
      maxProtocolStdoutBytes: DEFAULT_MAX_BENCH_PROTOCOL_STDOUT_BYTES
    });
    const report = exec.protocolStdoutTruncated
      ? null
      : parseBenchReport(exec.protocolStdout ?? exec.stdout);

    if (exec.exitCode === 0) {
      if (!report) {
        const detail = exec.protocolStdoutTruncated
          ? `stdout exceeded protocol report limit (${DEFAULT_MAX_BENCH_PROTOCOL_STDOUT_BYTES} bytes)`
          : exec.stdout;
        throw new Error(
          `nodetool-realtime live bench exited 0 without a valid JSON report:\n${detail}`
        );
      }
      return {
        ok: true,
        exitCode: 0,
        binaryPath,
        report,
        budgetPassed: true,
        budgetMisses: [],
        stdout: exec.stdout,
        stderr: exec.stderr
      };
    }

    return {
      ok: false,
      exitCode: exec.exitCode,
      signal: exec.signal,
      binaryPath,
      report,
      budgetPassed: false,
      budgetMisses: extractBudgetMisses(report, exec.stderr),
      stdout: exec.stdout,
      stderr: exec.stderr
    };
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }
}
