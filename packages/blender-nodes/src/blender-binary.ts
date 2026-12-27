/**
 * Blender executable discovery (D3).
 *
 * Order: `BLENDER_PATH`, then the Blender the Package Manager installed
 * (`runtimeLocations().blender`), then `blender` on PATH, then the well-known
 * locations for macOS, Linux, and Windows. The first candidate whose
 * `--version` runs wins. Below the 5.2 floor throws `BlenderVersionError`
 * naming both versions; nothing found throws a `MissingRuntimePackageError`
 * for `blender`, so the editor offers the install. Its cause is a
 * `HostBinaryMissingError`.
 *
 * The result is cached per process and invalidated when `BLENDER_PATH`
 * changes, so tests pointing `BLENDER_PATH` at a fake re-resolve.
 */

import { readdir } from "node:fs/promises";
import path from "node:path";

import {
  IS_NODE,
  importHidden,
  safeProcessEnv
} from "@nodetool-ai/config";
import {
  type MissingRuntimePackageError,
  missingRuntimePackageError
} from "@nodetool-ai/protocol";
import { HostBinaryMissingError, runHostBinary } from "@nodetool-ai/runtime";

/**
 * Minimum supported Blender version: 5.2 LTS. The ops use
 * `scene.compositing_node_group` and `image_settings.media_type`, neither of
 * which exists on 4.2, so the 4.2 floor the design first named was never
 * runnable. See the Revision note under A1 in
 * `docs/blender-headless-integration-design.md`.
 */
export const BLENDER_MIN_VERSION: readonly [number, number, number] = [5, 2, 0];

export interface BlenderBinary {
  path: string;
  version: [number, number, number];
}

export class BlenderVersionError extends Error {
  readonly found: string;
  readonly minimum: string;
  constructor(found: string) {
    const minimum = BLENDER_MIN_VERSION.join(".");
    super(
      `Blender ${found} is too old: NodeTool needs Blender ${minimum} or newer. ` +
        `Install Blender from the Package Manager, or point BLENDER_PATH at a newer one.`
    );
    this.name = "BlenderVersionError";
    this.found = found;
    this.minimum = minimum;
  }
}

function isAtLeast(
  version: [number, number, number],
  floor: readonly [number, number, number]
): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i] > floor[i]) return true;
    if (version[i] < floor[i]) return false;
  }
  return true;
}

function parseVersion(output: string): [number, number, number] | null {
  const match = /Blender\s+(\d+)\.(\d+)\.(\d+)/.exec(output);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Env keys a Blender child may inherit. Everything else stays out. */
export const BLENDER_ALLOWED_ENV_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "SYSTEMROOT",
  "CUDA_VISIBLE_DEVICES"
] as const;

/** Build the scrubbed environment passed to Blender child processes. */
export function scrubbedBlenderEnv(
  extra?: Readonly<Record<string, string>>
): Record<string, string> {
  const entries: Array<[string, string]> = [];
  if (IS_NODE) {
    const procEnv = safeProcessEnv();
    for (const key of BLENDER_ALLOWED_ENV_KEYS) {
      const value = procEnv[key];
      if (value !== undefined) entries.push([key, value]);
    }
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries);
}

interface ProbeFailure {
  candidate: string;
  detail: string;
}

async function probe(candidate: string): Promise<{
  binary: BlenderBinary | null;
  failure: ProbeFailure | null;
}> {
  try {
    const { stdout, stderr, exitCode } = await runHostBinary(
      candidate,
      ["--version"],
      { cwd: ".", timeoutMs: 15000, env: scrubbedBlenderEnv() }
    );
    if (exitCode !== 0) {
      return {
        binary: null,
        failure: {
          candidate,
          detail: firstLine(`${stderr}\n${stdout}`)
        }
      };
    }
    const version = parseVersion(`${stdout}\n${stderr}`);
    if (!version) {
      return {
        binary: null,
        failure: {
          candidate,
          detail: firstLine(`${stdout}\n${stderr}`)
        }
      };
    }
    return { binary: { path: candidate, version }, failure: null };
  } catch (err) {
    return {
      binary: null,
      failure: {
        candidate,
        detail: firstLine(
          err instanceof Error ? (err.message ?? String(err)) : String(err)
        )
      }
    };
  }
}

function firstLine(text: string): string {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

async function windowsCandidates(): Promise<string[]> {
  const env = safeProcessEnv();
  const roots = [env["ProgramFiles"], env["ProgramFiles(x86)"]].filter(
    (root): root is string => root !== undefined && root !== ""
  );
  const found: string[] = [];
  for (const root of roots) {
    const base = path.join(root, "Blender Foundation");
    let entries: string[];
    try {
      entries = await readdir(base);
    } catch {
      // No Blender install under this root.
      continue;
    }
    for (const entry of entries.sort().reverse()) {
      if (!entry.startsWith("Blender")) continue;
      found.push(path.join(base, entry, "blender.exe"));
    }
  }
  return found;
}

/** The Package Manager's Blender, or null on a host without one (Docker). */
async function managedBlender(): Promise<string | null> {
  if (!IS_NODE) return null;
  try {
    const [configMod, appBinaryMod] = await Promise.all([
      importHidden<{ runtimeLocations?: () => { blender: string } }>(
        "@nodetool-ai/config"
      ),
      importHidden<{
        installedAppBinary?: (
          id: string,
          dir: string
        ) => Promise<string | null>;
      }>("@nodetool-ai/config/app-binary-runtime")
    ]);
    if (!configMod?.runtimeLocations || !appBinaryMod?.installedAppBinary) {
      return null;
    }
    return await appBinaryMod.installedAppBinary(
      "blender",
      configMod.runtimeLocations().blender
    );
  } catch {
    // An unknown NODETOOL_HOST has no runtime root; the other candidates remain.
    return null;
  }
}

async function candidates(): Promise<string[]> {
  const list: string[] = [];
  const envPath = safeProcessEnv()["BLENDER_PATH"];
  if (envPath !== undefined && envPath !== "") list.push(envPath);
  const managed = await managedBlender();
  if (managed) list.push(managed);
  list.push("blender");
  const platform = typeof process !== "undefined" ? process.platform : "";
  if (platform === "darwin") {
    list.push("/Applications/Blender.app/Contents/MacOS/Blender");
  } else if (platform === "win32") {
    list.push(...(await windowsCandidates()));
  } else {
    list.push("/usr/bin/blender", "/snap/bin/blender");
  }
  return list;
}

let cached: { blenderPathEnv: string | undefined; binary: BlenderBinary } | null =
  null;

function missingError(failures: ProbeFailure[], configuredPath?: string | null): MissingRuntimePackageError {
  const err = missingRuntimePackageError("blender", "blender", new HostBinaryMissingError("blender"));
  const envPath = safeProcessEnv()["BLENDER_PATH"];
  const probeNote = failures
    .filter((f) => f.candidate === envPath || f.candidate === configuredPath)
    .map((f) => ` BLENDER_PATH=${JSON.stringify(f.candidate)} failed: ${f.detail}`)
    .join("");
  err.message += probeNote;
  return err;
}

/**
 * Probe the allowlisted `"blender"` program through the native host exec
 * capability when running in the QuickJS guest (`!IS_NODE`).
 */
async function resolveGuestBlenderBinary(
  configuredPath?: string | null
): Promise<BlenderBinary> {
  if (cached && cached.blenderPathEnv === undefined) return cached.binary;
  let result: { stdout: string; stderr: string; exitCode: number };
  try {
    result = await runHostBinary("blender", ["--version"], {
      cwd: "",
      timeoutMs: 15000
    });
  } catch (err) {
    if (err instanceof HostBinaryMissingError) {
      throw missingRuntimePackageError("blender", "blender", err);
    }
    throw missingError(
      [
        {
          candidate: "blender",
          detail: firstLine(err instanceof Error ? err.message : String(err))
        }
      ],
      configuredPath
    );
  }
  const combined = `${result.stdout}\n${result.stderr}`;
  const version = result.exitCode === 0 ? parseVersion(combined) : null;
  if (!version) {
    throw missingError(
      [{ candidate: "blender", detail: firstLine(combined) }],
      configuredPath
    );
  }
  if (!isAtLeast(version, BLENDER_MIN_VERSION)) {
    throw new BlenderVersionError(version.join("."));
  }
  const binary: BlenderBinary = { path: "blender", version };
  cached = { blenderPathEnv: undefined, binary };
  return binary;
}

/**
 * Resolve the Blender executable per D3. Cached per process; the cache is
 * invalidated when `BLENDER_PATH` changes.
 */
export async function resolveBlenderBinary(options: {
  configuredPath?: string | null;
} = {}): Promise<BlenderBinary> {
  if (!IS_NODE) {
    return resolveGuestBlenderBinary(options.configuredPath);
  }
  const blenderPathEnv = options.configuredPath ?? safeProcessEnv()["BLENDER_PATH"];
  if (cached && cached.blenderPathEnv === blenderPathEnv) return cached.binary;

  const failures: ProbeFailure[] = [];
  const candidateList = options.configuredPath
    ? [options.configuredPath, ...(await candidates())]
    : await candidates();
  for (const candidate of candidateList) {
    const { binary, failure } = await probe(candidate);
    if (binary) {
      if (!isAtLeast(binary.version, BLENDER_MIN_VERSION)) {
        throw new BlenderVersionError(binary.version.join("."));
      }
      cached = { blenderPathEnv, binary };
      return binary;
    }
    if (failure) failures.push(failure);
  }
  throw missingError(failures, options.configuredPath);
}

/** Forget the cached resolution. Tests use this after mutating the environment. */
export function resetBlenderBinaryCache(): void {
  cached = null;
}
