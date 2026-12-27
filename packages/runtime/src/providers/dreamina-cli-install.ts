/**
 * Checksum-verified installer for Dreamina's official `dreamina-canvas` CLI.
 *
 * Downloads the standalone platform binary directly from Dreamina's CDN into
 * NodeTool's own application data directory (`<dataDir>/bin/dreamina/`),
 * verifies its SHA-256 against `payload.sha256`, confirms the binary runs
 * `version --format json`, and publishes it atomically. Never runs the remote
 * shell installer and never modifies shell profiles or `~/.agents/skills`.
 */
import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { access, chmod, mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { createLogger, importNodeBuiltin } from "@nodetool-ai/config";
import { dreaminaCliEnv, getDreaminaManagedBinaryPath } from "./dreamina-cli.js";

export { getDreaminaManagedBinaryPath };

const log = createLogger("nodetool.runtime.providers.dreamina-install");

const RELEASE_HOST = "dreamina.capcut.com";
const CDN_HOST_SUFFIX = ".capcutstatic.com";
const INSTALL_SCRIPT_URL = `https://${RELEASE_HOST}/canvas-cli/install.sh`;
const INSTALL_PATH_PREFIX = "/canvas-cli/install/";
const MAX_REDIRECTS = 5;
const INSTALL_TIMEOUT_MS = 5 * 60_000;
const VERSION_TIMEOUT_MS = 15_000;

export interface DreaminaPlatformInfo {
  readonly platformKey: string;
  readonly artifactName: string;
  readonly binaryName: string;
}

export interface DreaminaInstallResult {
  readonly binaryPath: string;
  readonly version: string | null;
}

export interface InstallDreaminaCliOptions {
  signal?: AbortSignal;
  /** Re-download even when NodeTool's managed binary is already present. */
  force?: boolean;
  fetchImpl?: typeof fetch;
  /** Override version verification in unit tests. */
  verifyBinary?: (binaryPath: string, signal: AbortSignal) => Promise<string | null>;
}

/** Map Node's platform and architecture to Dreamina's published CLI artifact names. */
export function getDreaminaPlatform(
  platform: string = typeof process !== "undefined" ? process.platform : "linux",
  arch: string = typeof process !== "undefined" ? process.arch : "x64"
): DreaminaPlatformInfo {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    const platformKey = arch === "arm64" ? "darwin_arm64" : "darwin_amd64";
    return { platformKey, artifactName: `dreamina-canvas_${platformKey}`, binaryName: "dreamina-canvas" };
  }
  if (platform === "linux" && (arch === "arm64" || arch === "x64")) {
    const platformKey = arch === "arm64" ? "linux_arm64" : "linux_amd64";
    return { platformKey, artifactName: `dreamina-canvas_${platformKey}`, binaryName: "dreamina-canvas" };
  }
  if (platform === "win32" && arch === "x64") {
    return {
      platformKey: "windows_amd64",
      artifactName: "dreamina-canvas_windows_amd64.exe",
      binaryName: "dreamina-canvas.exe"
    };
  }
  throw new Error(
    `Dreamina CLI installation supports macOS (Intel and Apple Silicon), Linux (x64 and ARM64), and Windows (x64), not ${platform}/${arch}`
  );
}

/**
 * Extract and strictly validate the official release base URL published inside
 * Dreamina's `install.sh`. Only `https://dreamina.capcut.com/canvas-cli/install/<id>`
 * is accepted.
 */
export function parseDownloadBaseFromInstallScript(scriptText: string): string {
  const match = /^\s*DEFAULT_DOWNLOAD_BASE=["']([^"'\r\n]+)["']\s*$/m.exec(scriptText);
  if (!match) {
    throw new Error("Could not find Dreamina CLI release location in the official installer metadata");
  }
  let parsed: URL;
  try {
    parsed = new URL(match[1]);
  } catch {
    throw new Error("Dreamina CLI release metadata contained an invalid URL");
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== RELEASE_HOST ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !normalizedPath.startsWith(INSTALL_PATH_PREFIX) ||
    normalizedPath.length <= INSTALL_PATH_PREFIX.length ||
    normalizedPath.includes("..")
  ) {
    throw new Error(`Refusing unexpected Dreamina CLI release URL: ${parsed.origin}${parsed.pathname}`);
  }
  const releaseSegment = normalizedPath.slice(INSTALL_PATH_PREFIX.length);
  if (!/^[a-zA-Z0-9._-]+$/.test(releaseSegment)) {
    throw new Error(`Refusing unexpected Dreamina CLI release path: ${normalizedPath}`);
  }
  return `${parsed.origin}${normalizedPath}`;
}

/** Parse the expected 64-character lowercase SHA-256 hex digest for `artifactName` from `payload.sha256`. */
export function parseSha256ForArtifact(checksumText: string, artifactName: string): string {
  let matched: string | null = null;
  for (const rawLine of checksumText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 2) continue;
    const [digest, filename] = parts;
    if (filename !== artifactName) continue;
    if (!/^[0-9a-fA-F]{64}$/.test(digest)) {
      throw new Error(`Invalid SHA-256 checksum entry for ${artifactName}`);
    }
    if (matched !== null) {
      throw new Error(`Duplicate SHA-256 checksum entry for ${artifactName}`);
    }
    matched = digest.toLowerCase();
  }
  if (!matched) {
    throw new Error(`Missing SHA-256 checksum entry for ${artifactName}`);
  }
  return matched;
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function assertAllowedDownloadUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Dreamina CLI download redirected to an invalid URL");
  }
  const hostAllowed =
    parsed.hostname === RELEASE_HOST ||
    (parsed.hostname.endsWith(CDN_HOST_SUFFIX) &&
      parsed.hostname.length > CDN_HOST_SUFFIX.length);
  if (
    parsed.protocol !== "https:" ||
    !hostAllowed ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error(`Refusing Dreamina CLI redirect to unexpected host: ${parsed.origin}`);
  }
  return parsed.toString();
}

async function fetchOfficial(
  fetchImpl: typeof fetch,
  initialUrl: string,
  signal: AbortSignal
): Promise<Response> {
  let currentUrl = assertAllowedDownloadUrl(initialUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, { signal, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Dreamina CLI download returned redirect HTTP ${response.status} without Location`);
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error("Dreamina CLI download exceeded maximum redirects");
      }
      currentUrl = assertAllowedDownloadUrl(new URL(location, currentUrl).toString());
      continue;
    }
    if (!response.ok) {
      throw new Error(`Dreamina CLI download failed (${currentUrl}): HTTP ${response.status}`);
    }
    return response;
  }
  throw new Error("Dreamina CLI download exceeded maximum redirects");
}

async function readBinaryVersion(binaryPath: string, signal: AbortSignal): Promise<string | null> {
  const cp = await importNodeBuiltin<typeof import("node:child_process")>("node:child_process");
  if (!cp) {
    throw new Error("Installing the Dreamina CLI requires Node.js");
  }
  return new Promise((resolve, reject) => {
    const child = cp.spawn(binaryPath, ["version", "--non-interactive", "--format", "json"], {
      env: dreaminaCliEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: VERSION_TIMEOUT_MS,
      signal
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 65_536) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 65_536) stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Downloaded Dreamina CLI failed version verification (exit ${code}): ${stderr.trim().slice(-240)}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as { ok?: boolean; data?: { version?: string } };
        if (parsed.ok !== true) {
          reject(new Error("Downloaded Dreamina CLI returned a non-ok version response"));
          return;
        }
        resolve(typeof parsed.data?.version === "string" ? parsed.data.version : null);
      } catch (error) {
        reject(new Error("Downloaded Dreamina CLI returned invalid JSON for version", { cause: error }));
      }
    });
  });
}

/**
 * Download, verify, and install the official `dreamina-canvas` executable into
 * NodeTool's application data directory.
 */
export async function installDreaminaCli(
  options: InstallDreaminaCliOptions = {}
): Promise<DreaminaInstallResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const verify = options.verifyBinary ?? readBinaryVersion;
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(INSTALL_TIMEOUT_MS)])
    : AbortSignal.timeout(INSTALL_TIMEOUT_MS);
  signal.throwIfAborted();

  const { artifactName, binaryName } = getDreaminaPlatform();
  const targetPath = getDreaminaManagedBinaryPath();
  if (!options.force && (await isExecutableFile(targetPath))) {
    try {
      const version = await verify(targetPath, signal);
      signal.throwIfAborted();
      return { binaryPath: targetPath, version };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      log.warn("Existing managed Dreamina CLI failed verification, re-downloading", {
        targetPath,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  const scriptResponse = await fetchOfficial(fetchImpl, INSTALL_SCRIPT_URL, signal);
  const downloadBase = parseDownloadBaseFromInstallScript(await scriptResponse.text());

  const checksumResponse = await fetchOfficial(fetchImpl, `${downloadBase}/payload.sha256`, signal);
  const expectedSha256 = parseSha256ForArtifact(await checksumResponse.text(), artifactName);

  const installDir = dirname(targetPath);
  await mkdir(installDir, { recursive: true });
  const stagingDir = await mkdtemp(join(installDir, ".install-"));
  try {
    const stagedBinary = join(stagingDir, binaryName);
    const binaryResponse = await fetchOfficial(fetchImpl, `${downloadBase}/${artifactName}`, signal);
    if (!binaryResponse.body) {
      throw new Error("Dreamina CLI download returned no body");
    }
    await pipeline(
      Readable.fromWeb(binaryResponse.body as unknown as WebReadableStream<Uint8Array>),
      createWriteStream(stagedBinary, { flags: "wx", mode: 0o600 }),
      { signal }
    );

    const fileInfo = await stat(stagedBinary);
    if (fileInfo.size === 0) {
      throw new Error("Downloaded Dreamina CLI binary is empty");
    }
    const hash = createHash("sha256");
    await pipeline(createReadStream(stagedBinary), hash, { signal });
    const actualSha256 = hash.digest("hex");
    if (actualSha256 !== expectedSha256) {
      throw new Error("Dreamina CLI SHA-256 checksum mismatch");
    }

    if (typeof process === "undefined" || process.platform !== "win32") {
      await chmod(stagedBinary, 0o755);
    }
    const version = await verify(stagedBinary, signal);
    signal.throwIfAborted();
    await rename(stagedBinary, targetPath);
    return { binaryPath: targetPath, version };
  } finally {
    await rm(stagingDir, { recursive: true, force: true });
  }
}
