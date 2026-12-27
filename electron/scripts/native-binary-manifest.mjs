#!/usr/bin/env node
/**
 * Canonical manifest of native binaries and required companion artifacts
 * packed inside Electron's `resources/` directory.
 *
 * Pure ESM with zero external dependencies so packaging scripts, unit tests,
 * and `smoke-electron-app.mjs` can all share one definition.
 *
 * Layout inside `resources/`:
 *   - `daemon/nodetool-daemon(.exe)`           (required)
 *   - `daemon/nodetool-scheduler(.exe)`        (required)
 *   - `daemon/nodetool-migrate(.exe)`          (required)
 *   - `daemon/modules/descriptors.json`        (required)
 *   - `daemon/modules/migrate.bin`             (required)
 *   - `daemon/nodetool-realtime(.exe)`         (required when `requireRealtime: true`)
 *   - `native-runtime/nodetool-graph-runner(.exe)` (required when `requireGraphRunner: true`; isolated so its FFmpeg/vips/wasmtime libs never mix into `daemon/lib/`)
 *   - `vst-host/NodeToolVstHost(.exe)`         (required when `requireVstHost: true`)
 *   - `account-helper/nodetool-account-helper(.exe)` (required when `requireAccountHelper: true`)
 *   - `backend/server.mjs`                     (required)
 *
 * Note: `nodetool-mcp-relay` was retired and is intentionally excluded.
 */
import fs from "node:fs";
import path from "node:path";

/** Return the expected executable filename for `base` on `platform`. */
export function executableName(base, platform = process.platform) {
  return platform === "win32" ? `${base}.exe` : base;
}

/** Return the expected binary container format (`macho` | `elf` | `pe`) for `platform`. */
export function expectedBinaryFormatForPlatform(platform = process.platform) {
  if (platform === "darwin") return "macho";
  if (platform === "win32") return "pe";
  return "elf";
}

/** Detect binary container format from magic bytes (`macho` | `elf` | `pe` | `unknown`). */
export function detectBinaryFormat(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    if (bytesRead < 2) return "unknown";
    if (header[0] === 0x4d && header[1] === 0x5a) return "pe";
    if (bytesRead < 4) return "unknown";
    if (
      header[0] === 0x7f &&
      header[1] === 0x45 &&
      header[2] === 0x4c &&
      header[3] === 0x46
    ) {
      return "elf";
    }
    const magicBE = header.readUInt32BE(0);
    if (
      magicBE === 0xfeedface ||
      magicBE === 0xcefaedfe ||
      magicBE === 0xfeedfacf ||
      magicBE === 0xcffaedfe ||
      magicBE === 0xcafebabe ||
      magicBE === 0xbebafeca
    ) {
      return "macho";
    }
    return "unknown";
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Return the list of expected native binaries and required companion artifacts
 * under an Electron app's `resourcesDir`.
 *
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {string} [options.resourcesDir]
 * @param {boolean} [options.requireRealtime=false]
 * @param {boolean} [options.requireGraphRunner=false]
 * @param {boolean} [options.requireVstHost=false]
 * @param {boolean} [options.requireAccountHelper=false]
 */
export function getExpectedElectronNativeEntries({
  platform = process.platform,
  resourcesDir = "",
  requireRealtime = false,
  requireGraphRunner = false,
  requireVstHost = false,
  requireAccountHelper = false,
} = {}) {
  const format = expectedBinaryFormatForPlatform(platform);
  const joinRelative = (rel) =>
    resourcesDir ? path.join(resourcesDir, ...rel.split("/")) : rel;

  const entries = [
    {
      id: "nodetool-daemon",
      relativePath: `daemon/${executableName("nodetool-daemon", platform)}`,
      kind: "binary",
      required: true,
      executable: true,
      expectedFormat: format,
      envVar: "NODETOOL_DAEMON_PATH",
    },
    {
      id: "nodetool-scheduler",
      relativePath: `daemon/${executableName("nodetool-scheduler", platform)}`,
      kind: "binary",
      required: true,
      executable: true,
      expectedFormat: format,
      envVar: "NODETOOL_SCHEDULER_PATH",
    },
    {
      id: "nodetool-migrate",
      relativePath: `daemon/${executableName("nodetool-migrate", platform)}`,
      kind: "binary",
      required: true,
      executable: true,
      expectedFormat: format,
      envVar: null,
    },
    {
      id: "daemon-descriptors",
      relativePath: "daemon/modules/descriptors.json",
      kind: "file",
      required: true,
      executable: false,
      expectedFormat: null,
      envVar: null,
    },
    {
      id: "daemon-migrate-bin",
      relativePath: "daemon/modules/migrate.bin",
      kind: "file",
      required: true,
      executable: false,
      expectedFormat: null,
      envVar: null,
    },
    {
      id: "nodetool-realtime",
      relativePath: `daemon/${executableName("nodetool-realtime", platform)}`,
      kind: "binary",
      required: requireRealtime,
      executable: true,
      expectedFormat: format,
      envVar: "NODETOOL_REALTIME_PATH",
    },
    {
      id: "nodetool-graph-runner",
      relativePath: `native-runtime/${executableName("nodetool-graph-runner", platform)}`,
      kind: "binary",
      required: requireGraphRunner,
      executable: true,
      expectedFormat: format,
      envVar: "NODETOOL_GRAPH_RUNNER_PATH",
    },
    {
      id: "vst-host",
      relativePath: `vst-host/${executableName("NodeToolVstHost", platform)}`,
      kind: "binary",
      required: requireVstHost,
      executable: true,
      expectedFormat: format,
      envVar: null,
    },
    {
      id: "account-helper",
      relativePath: `account-helper/${executableName("nodetool-account-helper", platform)}`,
      kind: "binary",
      required: requireAccountHelper,
      executable: true,
      expectedFormat: format,
      envVar: null,
    },
    {
      id: "backend",
      relativePath: "backend/server.mjs",
      kind: "file",
      required: true,
      executable: false,
      expectedFormat: null,
      envVar: null,
    },
  ];

  return entries.map((entry) =>
    Object.freeze({
      ...entry,
      path: joinRelative(entry.relativePath),
    })
  );
}

/**
 * Verify presence, non-empty size, POSIX executable bits, and binary container
 * format (`macho` | `elf` | `pe`) for every entry in the Electron native manifest.
 *
 * @param {string} resourcesDir
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {boolean} [options.requireRealtime=false]
 * @param {boolean} [options.requireGraphRunner=false]
 * @param {boolean} [options.requireVstHost=false]
 * @param {boolean} [options.requireAccountHelper=false]
 * @param {Array<object>} [options.entries]
 * @returns {{ ok: boolean, checked: Array<object>, missing: Array<object>, nonExecutable: Array<object>, errors: Array<string> }}
 */
export function verifyElectronNativeManifest(resourcesDir, options = {}) {
  const platform = options.platform ?? process.platform;
  const entries =
    options.entries ??
    getExpectedElectronNativeEntries({
      platform,
      resourcesDir,
      requireRealtime: options.requireRealtime,
      requireGraphRunner: options.requireGraphRunner,
      requireVstHost: options.requireVstHost,
      requireAccountHelper: options.requireAccountHelper,
    });

  const checked = [];
  const missing = [];
  const nonExecutable = [];
  const errors = [];

  for (const entry of entries) {
    const filePath = entry.path ?? path.join(resourcesDir, ...entry.relativePath.split("/"));
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      missing.push({
        id: entry.id,
        relativePath: entry.relativePath,
        path: filePath,
        required: entry.required,
      });
      if (entry.required) {
        errors.push(`Missing required Electron resource: ${entry.relativePath} (${filePath})`);
      }
      continue;
    }

    if (!stat.isFile()) {
      errors.push(`Expected file at ${entry.relativePath} (${filePath})`);
      continue;
    }

    if (stat.size === 0) {
      errors.push(`Empty file at ${entry.relativePath} (${filePath})`);
    }

    let isExecutable = true;
    if (entry.executable && platform !== "win32") {
      try {
        fs.accessSync(filePath, fs.constants.X_OK);
      } catch {
        isExecutable = false;
        nonExecutable.push({
          id: entry.id,
          relativePath: entry.relativePath,
          path: filePath,
          required: entry.required,
        });
        errors.push(`Not executable: ${entry.relativePath} (${filePath})`);
      }
    }

    let format = null;
    if (entry.expectedFormat) {
      try {
        format = detectBinaryFormat(filePath);
      } catch (err) {
        format = "unknown";
        errors.push(
          `Failed to read binary header for ${entry.relativePath}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (format !== entry.expectedFormat) {
        errors.push(
          `Unexpected binary format for ${entry.relativePath}: expected ${entry.expectedFormat}, found ${format}`
        );
      }
    }

    checked.push({
      id: entry.id,
      relativePath: entry.relativePath,
      path: filePath,
      required: entry.required,
      present: true,
      size: stat.size,
      executable: isExecutable,
      format,
    });
  }

  return {
    ok: errors.length === 0,
    checked,
    missing,
    nonExecutable,
    errors,
  };
}
