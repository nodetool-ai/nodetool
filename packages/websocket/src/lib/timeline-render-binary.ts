/**
 * Headless `nodetool-timeline-render` binary discovery and invocation.
 *
 * Used by `capture_frame`, `ui_timeline_capture_frame`, and
 * `preview_timeline_frame` on the single headless `nodetool` MCP server so
 * timeline frame capture never requires an open Qt window.
 *
 * Resolves `@nodetool-ai/native-runtime-<platform>-<arch>` dynamically via
 * `createRequire` (without adding a hard dependency to `package.json`),
 * matching `packages/daemon-client/src/launch.ts`.
 */

import { execFile as execFileCallback, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix as posixPath, win32 as win32Path } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFileCallback);

export const TIMELINE_RENDER_ERROR_CODE = "timeline_render_binary_not_installed";
export const TIMELINE_RENDER_UNSUPPORTED_COMMAND_CODE =
  "timeline_render_unsupported_command";
export const TIMELINE_RENDER_UNSUPPORTED_FEATURE_CODE =
  "timeline_render_unsupported_feature";
export const TIMELINE_RENDER_EMPTY_OUTPUT_CODE =
  "timeline_render_empty_output";
export const DEFAULT_TIMELINE_RENDER_TIMEOUT_MS = 60_000;

export type TimelineRenderMode = "stills" | "frame-server";

export interface TimelineRenderLocateOptions {
  readonly explicitPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly execPath?: string;
  readonly exists?: (path: string) => boolean;
  readonly resolvePackageDir?: (packageName: string) => string | null;
}

export interface TimelineRenderExecResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type TimelineRenderExecFn = (
  binary: string,
  args: readonly string[],
  options: { timeoutMs: number; stdin?: string }
) => Promise<TimelineRenderExecResult>;

export interface TimelineRenderOptions extends TimelineRenderLocateOptions {
  readonly exec?: TimelineRenderExecFn;
  readonly timeoutMs?: number;
  readonly defaultMode?: TimelineRenderMode;
}

export interface HeadlessTimelineRenderRequest {
  readonly timelineId?: string;
  readonly document?: unknown;
  readonly timesMs: readonly number[];
  readonly width?: number;
  readonly height?: number;
  readonly mode?: TimelineRenderMode;
  readonly sheet?: boolean;
  readonly pass?: string;
  readonly motionBlurSamples?: number;
  readonly shutterAngle?: number;
}

export interface TimelineRenderUnavailableError {
  readonly ok: false;
  readonly error: typeof TIMELINE_RENDER_ERROR_CODE;
  readonly message: string;
}

export interface TimelineRenderFrameEntry {
  readonly time_ms: number;
  readonly path?: string;
  readonly width?: number;
  readonly height?: number;
  readonly mime_type: string;
  readonly data_base64?: string;
}

export interface TimelineRenderSuccessResult {
  readonly ok: true;
  readonly mode: TimelineRenderMode;
  readonly binary: string;
  readonly timeline_id?: string;
  readonly frames: TimelineRenderFrameEntry[];
  readonly raw?: unknown;
}

export interface TimelineRenderFailedResult {
  readonly ok: false;
  readonly error:
    | "timeline_render_failed"
    | typeof TIMELINE_RENDER_UNSUPPORTED_COMMAND_CODE
    | typeof TIMELINE_RENDER_UNSUPPORTED_FEATURE_CODE
    | typeof TIMELINE_RENDER_EMPTY_OUTPUT_CODE;
  readonly mode: TimelineRenderMode;
  readonly binary: string;
  readonly message: string;
  readonly supported_commands?: string[];
}

export type HeadlessTimelineRenderResult =
  | TimelineRenderSuccessResult
  | TimelineRenderUnavailableError
  | TimelineRenderFailedResult;

function defaultResolvePackageDir(packageName: string): string | null {
  try {
    const req = createRequire(import.meta.url);
    return dirname(req.resolve(`${packageName}/package.json`));
  } catch {
    return null;
  }
}

function exeName(base: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${base}.exe` : base;
}

function pathOpsFor(platform: NodeJS.Platform): {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
} {
  if (platform === "win32") return win32Path;
  if (platform === process.platform) return { dirname, join };
  return posixPath;
}

/**
 * Structured error returned when `nodetool-timeline-render` is not installed.
 * Never claims an open Qt window is required.
 */
export function createTimelineRenderUnavailableError(): TimelineRenderUnavailableError {
  return {
    ok: false,
    error: TIMELINE_RENDER_ERROR_CODE,
    message:
      "nodetool-timeline-render is not installed on this host. Set " +
      "NODETOOL_TIMELINE_RENDER_PATH or install @nodetool-ai/native-runtime " +
      "for your platform to render timeline frames headlessly."
  };
}

/**
 * Locate the headless `nodetool-timeline-render` executable:
 * 1. Explicit `options.explicitPath`
 * 2. `NODETOOL_TIMELINE_RENDER_PATH` environment variable
 * 3. Beside `execPath` or macOS bundle `../Helpers/`
 * 4. Optional `@nodetool-ai/native-runtime-<platform>-<arch>` package (`bin/` or root)
 */
export function locateTimelineRenderBinary(
  options: TimelineRenderLocateOptions = {}
): string | null {
  const explicit = options.explicitPath?.trim();
  if (explicit) {
    return explicit;
  }
  const env = options.env ?? process.env;
  const fromEnv = env["NODETOOL_TIMELINE_RENDER_PATH"]?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const pathOps = pathOpsFor(platform);
  const exists = options.exists ?? existsSync;
  const exe = exeName("nodetool-timeline-render", platform);

  const selfDir = pathOps.dirname(options.execPath ?? process.execPath);
  const localCandidates = [pathOps.join(selfDir, exe)];
  if (platform === "darwin") {
    localCandidates.push(
      pathOps.join(pathOps.dirname(selfDir), "Helpers", exe),
      pathOps.join(pathOps.dirname(selfDir), "Resources", "backend", "runtime", exe)
    );
  }
  for (const candidate of localCandidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }

  const pkgName = `@nodetool-ai/native-runtime-${platform}-${arch}`;
  const pkgDir = (options.resolvePackageDir ?? defaultResolvePackageDir)(pkgName);
  if (pkgDir) {
    for (const candidate of [
      pathOps.join(pkgDir, "bin", exe),
      pathOps.join(pkgDir, exe)
    ]) {
      if (exists(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

async function defaultExec(
  binary: string,
  args: readonly string[],
  options: { timeoutMs: number; stdin?: string }
): Promise<TimelineRenderExecResult> {
  if (options.stdin === undefined) {
    const result = await execFileAsync(binary, [...args], {
      timeout: options.timeoutMs,
      maxBuffer: 32 * 1024 * 1024
    });
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? "")
    };
  }
  return new Promise<TimelineRenderExecResult>((resolve, reject) => {
    const child = spawn(binary, [...args], {
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`nodetool-timeline-render timed out after ${options.timeoutMs} ms`));
    }, options.timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `nodetool-timeline-render exited with code ${code}`));
        return;
      }
      resolve({ stdout, stderr });
    });
    child.stdin.end(options.stdin, "utf8");
  });
}

function parseJsonOrNull(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function normalizeTimesMs(timesMs: readonly number[]): number[] {
  const finite = timesMs
    .filter((value) => typeof value === "number" && Number.isFinite(value) && value >= 0)
    .map((value) => Math.round(value));
  return finite.length > 0 ? finite : [0];
}

function parseFrameEntries(
  parsed: unknown,
  fallbackTimes: readonly number[]
): TimelineRenderFrameEntry[] {
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const record = parsed as Record<string, unknown>;
  const rawFrames = Array.isArray(record["frames"]) ? record["frames"] : [];
  const frames: TimelineRenderFrameEntry[] = [];
  for (let index = 0; index < rawFrames.length; index += 1) {
    const entry = rawFrames[index];
    if (typeof entry !== "object" || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const timeMs =
      typeof item["time_ms"] === "number"
        ? item["time_ms"]
        : typeof item["timeMs"] === "number"
          ? item["timeMs"]
          : (fallbackTimes[index] ?? 0);
    const frame: TimelineRenderFrameEntry = {
      time_ms: timeMs,
      mime_type:
        typeof item["mime_type"] === "string"
          ? item["mime_type"]
          : typeof item["mimeType"] === "string"
            ? item["mimeType"]
            : "image/png",
      ...(typeof item["path"] === "string" && { path: item["path"] }),
      ...(typeof item["width"] === "number" && { width: item["width"] }),
      ...(typeof item["height"] === "number" && { height: item["height"] }),
      ...(typeof item["data_base64"] === "string" && {
        data_base64: item["data_base64"]
      })
    };
    frames.push(frame);
  }
  return frames;
}

function extractSupportedCommands(parsed: unknown): string[] | null {
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const direct = record["commands"];
  if (Array.isArray(direct)) {
    return direct.filter((entry): entry is string => typeof entry === "string");
  }
  const nested =
    typeof record["capabilities"] === "object" && record["capabilities"] !== null
      ? (record["capabilities"] as Record<string, unknown>)["commands"]
      : undefined;
  if (Array.isArray(nested)) {
    return nested.filter((entry): entry is string => typeof entry === "string");
  }
  return null;
}

function extractSupportedFeatures(parsed: unknown): Set<string> {
  const features = new Set<string>();
  if (typeof parsed !== "object" || parsed === null) {
    return features;
  }
  const record = parsed as Record<string, unknown>;
  const candidates = [
    record["features"],
    typeof record["capabilities"] === "object" && record["capabilities"] !== null
      ? (record["capabilities"] as Record<string, unknown>)["features"]
      : undefined
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        if (typeof entry === "string") {
          features.add(entry);
        }
      }
    } else if (typeof candidate === "object" && candidate !== null) {
      for (const [key, value] of Object.entries(candidate)) {
        if (value === true) {
          features.add(key);
        }
      }
    }
  }
  return features;
}

function isInsideDir(filePath: string, dir: string): boolean {
  const normalizedFile = filePath.replaceAll("\\", "/");
  const normalizedDir = dir.replaceAll("\\", "/").replace(/\/+$/, "");
  return normalizedFile === normalizedDir || normalizedFile.startsWith(`${normalizedDir}/`);
}

/**
 * Invoke headless `nodetool-timeline-render` (`stills` or `frame-server`).
 * Never requires an open Qt window.
 *
 * Probes `<binary> capabilities` first so binaries that do not implement the
 * requested capture command (or requested render features like `sheet`,
 * non-beauty `pass`, or `motion_blur_samples > 1`) fail with a structured
 * unsupported error rather than silently ignoring arguments or invoking an
 * unimplemented subcommand.
 */
export async function invokeHeadlessTimelineRender(
  request: HeadlessTimelineRenderRequest,
  options: TimelineRenderOptions = {}
): Promise<HeadlessTimelineRenderResult> {
  const binary = locateTimelineRenderBinary(options);
  if (!binary) {
    return createTimelineRenderUnavailableError();
  }
  const mode: TimelineRenderMode =
    request.mode ?? options.defaultMode ?? "stills";
  const times = normalizeTimesMs(request.timesMs);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMELINE_RENDER_TIMEOUT_MS;
  const exec = options.exec ?? defaultExec;

  // Probe capabilities before invoking capture commands.
  let supportedCommands: string[] | null = null;
  let supportedFeatures = new Set<string>();
  try {
    const capResult = await exec(binary, ["capabilities"], { timeoutMs });
    const capJson = parseJsonOrNull(capResult.stdout);
    supportedCommands = extractSupportedCommands(capJson);
    supportedFeatures = extractSupportedFeatures(capJson);
  } catch (error) {
    return {
      ok: false,
      error: TIMELINE_RENDER_UNSUPPORTED_COMMAND_CODE,
      mode,
      binary,
      message:
        `nodetool-timeline-render failed capability probe before invoking "${mode}": ` +
        (error instanceof Error ? error.message : String(error))
    };
  }

  if (supportedCommands === null || !supportedCommands.includes(mode)) {
    return {
      ok: false,
      error: TIMELINE_RENDER_UNSUPPORTED_COMMAND_CODE,
      mode,
      binary,
      ...(supportedCommands !== null && { supported_commands: supportedCommands }),
      message:
        `nodetool-timeline-render does not advertise "${mode}" command support ` +
        `(available: ${supportedCommands?.join(", ") || "none"}).`
    };
  }

  const unsupportedFeatures: string[] = [];
  if (request.sheet === true && !supportedFeatures.has("sheet")) {
    unsupportedFeatures.push("sheet");
  }
  if (
    request.pass !== undefined &&
    request.pass !== "beauty" &&
    !supportedFeatures.has(`pass:${request.pass}`) &&
    !supportedFeatures.has("passes")
  ) {
    unsupportedFeatures.push(`pass=${request.pass}`);
  }
  if (
    request.motionBlurSamples !== undefined &&
    request.motionBlurSamples > 1 &&
    !supportedFeatures.has("motion_blur")
  ) {
    unsupportedFeatures.push("motion_blur_samples");
  }
  if (unsupportedFeatures.length > 0) {
    return {
      ok: false,
      error: TIMELINE_RENDER_UNSUPPORTED_FEATURE_CODE,
      mode,
      binary,
      message:
        `nodetool-timeline-render does not support requested feature(s): ` +
        unsupportedFeatures.join(", ")
    };
  }

  if (mode === "frame-server") {
    const payload = JSON.stringify({
      command: "capture_frames",
      ...(request.timelineId !== undefined && { timeline_id: request.timelineId }),
      ...(request.document !== undefined && { document: request.document }),
      times_ms: times,
      ...(request.width !== undefined && { width: request.width }),
      ...(request.height !== undefined && { height: request.height }),
      ...(request.sheet !== undefined && { sheet: request.sheet }),
      ...(request.pass !== undefined && { pass: request.pass }),
      ...(request.motionBlurSamples !== undefined && {
        motion_blur_samples: request.motionBlurSamples
      }),
      ...(request.shutterAngle !== undefined && {
        shutter_angle: request.shutterAngle
      })
    });
    try {
      const result = await exec(binary, ["frame-server", "--stdio"], {
        timeoutMs,
        stdin: payload + "\n"
      });
      const parsed = parseJsonOrNull(result.stdout);
      const frames = parseFrameEntries(parsed, times);
      if (frames.length === 0) {
        return {
          ok: false,
          error: TIMELINE_RENDER_EMPTY_OUTPUT_CODE,
          mode,
          binary,
          message: "nodetool-timeline-render frame-server returned zero frames."
        };
      }
      return {
        ok: true,
        mode,
        binary,
        ...(request.timelineId !== undefined && { timeline_id: request.timelineId }),
        frames,
        ...(parsed !== null && { raw: parsed })
      };
    } catch (error) {
      return {
        ok: false,
        error: "timeline_render_failed",
        mode,
        binary,
        message: error instanceof Error ? error.message : String(error)
      };
    }
  }

  const workDir = await mkdtemp(join(tmpdir(), "nodetool-tl-stills-"));
  const inputPath = join(workDir, "timeline.json");
  const outDir = join(workDir, "frames");
  try {
    await writeFile(inputPath, JSON.stringify(request.document ?? {}), "utf8");
    const args = [
      "stills",
      "--input",
      inputPath,
      "--out",
      outDir,
      "--times",
      times.join(","),
      ...(request.width !== undefined ? ["--width", String(request.width)] : []),
      ...(request.height !== undefined ? ["--height", String(request.height)] : []),
      ...(request.sheet === true ? ["--sheet"] : []),
      ...(request.pass !== undefined && request.pass !== "beauty"
        ? ["--pass", request.pass]
        : []),
      ...(request.motionBlurSamples !== undefined && request.motionBlurSamples > 1
        ? ["--motion-blur-samples", String(request.motionBlurSamples)]
        : []),
      ...(request.shutterAngle !== undefined && request.motionBlurSamples !== undefined && request.motionBlurSamples > 1
        ? ["--shutter-angle", String(request.shutterAngle)]
        : [])
    ];
    const result = await exec(binary, args, { timeoutMs });
    const parsed = parseJsonOrNull(result.stdout);
    const parsedFrames = parseFrameEntries(parsed, times);
    let frames: TimelineRenderFrameEntry[];
    if (parsedFrames.length > 0) {
      frames = await Promise.all(
        parsedFrames.map(async (frame) => {
          if (
            frame.path &&
            !frame.data_base64 &&
            isInsideDir(frame.path, workDir)
          ) {
            const bytes = await readFile(frame.path);
            const { path: _tempPath, ...rest } = frame;
            return {
              ...rest,
              data_base64: bytes.toString("base64")
            };
          }
          return frame;
        })
      );
    } else {
      const files = await readdir(outDir).catch(() => [] as string[]);
      const pngs = files.filter((file) => file.endsWith(".png")).sort();
      frames = await Promise.all(
        pngs.map(async (file, index) => {
          const bytes = await readFile(join(outDir, file));
          return {
            time_ms: times[index] ?? 0,
            mime_type: "image/png",
            data_base64: bytes.toString("base64")
          };
        })
      );
    }
    if (frames.length === 0) {
      return {
        ok: false,
        error: TIMELINE_RENDER_EMPTY_OUTPUT_CODE,
        mode,
        binary,
        message: "nodetool-timeline-render stills returned zero frames."
      };
    }
    return {
      ok: true,
      mode,
      binary,
      ...(request.timelineId !== undefined && { timeline_id: request.timelineId }),
      frames,
      ...(parsed !== null && { raw: parsed })
    };
  } catch (error) {
    return {
      ok: false,
      error: "timeline_render_failed",
      mode,
      binary,
      message: error instanceof Error ? error.message : String(error)
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
