import { createHash } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeGameDocument, type NativeGameDocument } from "@nodetool-ai/protocol/native-game";

export type NativeExportTarget = "desktop" | "web" | "ios" | "android" | "server";

export interface ExportFileDigest {
  readonly path: string;
  readonly size: number;
  readonly digest: string;
}

export interface StagedAssetSummary {
  readonly id: string;
  readonly path: string;
  readonly size: number;
  readonly digest: string;
}

export interface StagedContentBundle {
  readonly document: NativeGameDocument;
  readonly documentBytes: Buffer;
  readonly documentDigest: string;
  readonly assetsManifestBytes: Buffer;
  readonly assetManifestDigest: string;
  readonly assetBytes: number;
  readonly assets: readonly StagedAssetSummary[];
  readonly stagedAssetFiles: ReadonlyMap<string, Buffer>;
}

export interface LicenseCheckResult {
  readonly noticesText: string;
  readonly noticesDigest: string;
  readonly verifiedLicenses: readonly string[];
}

export interface AppMetadata {
  readonly name: string;
  readonly slug: string;
  readonly identifier: string;
  readonly version: string;
}

const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
const MAX_ASSET_COUNT = 4096;
const MAX_SINGLE_ASSET_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 256 * 1024 * 1024;

export const REQUIRED_DEPENDENCY_LICENSES = [
  "Luau-LICENSE",
  "Lua-LICENSE",
  "Jolt-LICENSE",
  "nlohmann-json-LICENSE",
  "NodeTool-LICENSE"
] as const;

const JAVA_RESERVED = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const",
  "continue", "default", "do", "double", "else", "enum", "extends", "false", "final", "finally", "float",
  "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
  "null", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super",
  "switch", "synchronized", "this", "throw", "throws", "transient", "true", "try", "void", "volatile", "while"
]);

/** Patterns that must never appear in exported mobile/server project files. */
const FORBIDDEN_CREDENTIAL_PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "Apple Development Team ID", pattern: /DEVELOPMENT_TEAM\s*=\s*"?[A-Z0-9]{10}"?/i },
  { label: "Xcode Provisioning Profile Specifier", pattern: /PROVISIONING_PROFILE_SPECIFIER\s*=\s*"?[^"\s;]+"?/i },
  { label: "Embedded private key block", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "Hardcoded Android keystore password", pattern: /storePassword\s*=\s*"[^"$]+"/i },
  { label: "Hardcoded Android key password", pattern: /keyPassword\s*=\s*"[^"$]+"/i },
  { label: "Hardcoded Android keystore file", pattern: /storeFile\s*=\s*file\(\s*"[^"$]+\.(?:jks|keystore|p12)"\s*\)/i }
];

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isSafeRelativeAssetPath(assetPath: string): boolean {
  return assetPath.length > 0
    && assetPath.length <= 4096
    && !isAbsolute(assetPath)
    && !/[\\:%?#\u0000-\u001f]/u.test(assetPath)
    && assetPath.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function repoRootFromModule(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await lstat(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function resolveCanonicalPath(targetPath: string): Promise<string> {
  const resolved = resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const real = await realpath(cursor);
      return missingSegments.length === 0 ? real : join(real, ...missingSegments.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      const parent = dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      missingSegments.push(relative(parent, cursor));
      cursor = parent;
    }
  }
}

export async function assertNoOutputCollision(
  outputDir: string,
  force = false,
  protectedPaths: readonly (string | undefined)[] = []
): Promise<string> {
  if (outputDir.trim().length === 0) {
    throw new Error("Export destination path is required");
  }
  if (outputDir.split(/[\\/]/).includes("..")) {
    throw new Error(`Unsafe export destination path: ${outputDir}`);
  }
  const resolved = resolve(outputDir);
  const canonicalOutput = await resolveCanonicalPath(resolved);
  if (dirname(canonicalOutput) === canonicalOutput) {
    throw new Error(`Unsafe export destination path: refusing to export to filesystem root (${resolved})`);
  }
  const canonicalCwd = await resolveCanonicalPath(process.cwd());
  if (canonicalOutput === canonicalCwd || isPathInside(canonicalOutput, canonicalCwd)) {
    throw new Error(
      `Unsafe export destination path: destination cannot be the current working directory or its ancestor (${resolved})`
    );
  }
  for (const rawProtected of protectedPaths) {
    if (!rawProtected || rawProtected.trim().length === 0) {
      continue;
    }
    const canonicalProtected = await resolveCanonicalPath(rawProtected);
    if (canonicalOutput === canonicalProtected || isPathInside(canonicalOutput, canonicalProtected)) {
      throw new Error(
        `Unsafe export destination path: destination overlaps or contains required input path (${resolved})`
      );
    }
  }
  if (!force && await pathExists(resolved)) {
    throw new Error(`Export destination already exists: ${resolved}. Pass --force to overwrite.`);
  }
  return resolved;
}

export function validateMultiplayerEndpoint(rawEndpoint: string): { readonly url: string; readonly origin: string } {
  const trimmed = rawEndpoint.trim();
  if (!trimmed || /[\s\u0000-\u001f]/u.test(trimmed)) {
    throw new Error("Invalid --multiplayer-endpoint: URL must not be empty or contain whitespace");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid --multiplayer-endpoint: must be a valid ws:// or wss:// URL");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error(`Invalid --multiplayer-endpoint protocol "${parsed.protocol}": must use ws:// or wss://`);
  }
  if (!parsed.hostname) {
    throw new Error("Invalid --multiplayer-endpoint: hostname is required");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Invalid --multiplayer-endpoint: embedded credentials in URL are forbidden");
  }
  if (trimmed.includes("#") || parsed.hash.length > 0) {
    throw new Error("Invalid --multiplayer-endpoint: URL fragments are not allowed in WebSocket endpoints");
  }
  if (trimmed.includes("?") || parsed.search.length > 0) {
    throw new Error(
      "Invalid --multiplayer-endpoint: query parameters are not allowed in exported endpoints; supply runtime authentication separately"
    );
  }
  return { url: parsed.toString(), origin: `${parsed.protocol}//${parsed.host}` };
}

export function resolveAppMetadata(
  document: NativeGameDocument,
  options: { readonly name?: string; readonly identifier?: string; readonly version?: string } = {}
): AppMetadata {
  const rawName = (options.name ?? document.title ?? "NodeTool Game")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
  const name = rawName || "NodeTool Game";
  const slugBase = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "") || "game";
  const slug = /^[a-z]/.test(slugBase) ? slugBase : `game-${slugBase}`;
  const idSegment = slug.replace(/-/g, "");
  const identifier = options.identifier ?? `ai.nodetool.game.${JAVA_RESERVED.has(idSegment) ? `app${idSegment}` : idSegment}`;
  const segments = identifier.split(".");
  if (
    identifier.length > 128
    || segments.length < 2
    || !segments.every((seg) => /^[A-Za-z][A-Za-z0-9]*$/.test(seg) && !JAVA_RESERVED.has(seg))
  ) {
    throw new Error(
      `Invalid --identifier "${identifier}": must be reverse-DNS with alphanumeric segments starting with a letter (e.g. com.example.mygame)`
    );
  }
  const version = options.version ?? "0.1.0";
  if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.test(version)) {
    throw new Error(`Invalid --app-version "${version}": expected MAJOR.MINOR.PATCH`);
  }
  return { name, slug, identifier, version };
}

export async function validateAndStageContent(
  inputDocument: NativeGameDocument,
  assetsDir: string
): Promise<StagedContentBundle> {
  const document = nativeGameDocument.parse(inputDocument);
  if (
    document.engine !== "native-cpp-1"
    || !((document.schemaVersion === 4 && document.dimension === "3d")
      || (document.schemaVersion === 5 && document.dimension === "2d"))
  ) {
    throw new Error("Expected a validated native-cpp-1 3D (v4) or 2D (v5) game document");
  }
  const canonicalJson = `${JSON.stringify(document, null, 2)}\n`;
  const documentBytes = Buffer.from(canonicalJson, "utf8");
  if (documentBytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new Error(`Native game document exceeds ${MAX_DOCUMENT_BYTES} byte budget`);
  }

  const rawAssets = document.assets ?? [];
  if (rawAssets.length > MAX_ASSET_COUNT) {
    throw new Error(`Native game asset manifest exceeds ${MAX_ASSET_COUNT} entry budget`);
  }

  const assetsRoot = await realpath(resolve(assetsDir));
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const stagedAssetFiles = new Map<string, Buffer>();
  const stagedSummaries: StagedAssetSummary[] = [];
  let assetBytes = 0;

  for (const asset of rawAssets) {
    if (
      seenIds.has(asset.id)
      || seenPaths.has(asset.path)
      || !isSafeRelativeAssetPath(asset.path)
      || !/^[a-f0-9]{64}$/.test(asset.digest)
      || !Number.isSafeInteger(asset.size)
      || asset.size < 0
      || asset.size > MAX_SINGLE_ASSET_BYTES
    ) {
      throw new Error(`Invalid prepared asset entry: ${String(asset.id)}`);
    }
    seenIds.add(asset.id);
    seenPaths.add(asset.path);

    let sourcePath: string;
    try {
      sourcePath = await realpath(resolve(assetsRoot, asset.path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`Prepared asset file missing on disk: ${asset.id} (${asset.path})`);
      }
      throw error;
    }
    const sourceStat = await stat(sourcePath);
    if (!isPathInside(assetsRoot, sourcePath) || !sourceStat.isFile()) {
      throw new Error(`Prepared asset escapes assets directory or is not a file: ${asset.id}`);
    }
    if (sourceStat.size > MAX_SINGLE_ASSET_BYTES) {
      throw new Error(`Prepared asset exceeds ${MAX_SINGLE_ASSET_BYTES} byte budget: ${asset.id}`);
    }
    if (sourceStat.size !== asset.size) {
      throw new Error(`Asset size mismatch for ${asset.id}: expected ${asset.size}, got ${sourceStat.size}`);
    }
    if (assetBytes + sourceStat.size > MAX_TOTAL_ASSET_BYTES) {
      throw new Error(`Prepared assets exceed ${MAX_TOTAL_ASSET_BYTES} byte budget`);
    }
    const bytes = await readFile(sourcePath);
    assetBytes += bytes.byteLength;
    if (assetBytes > MAX_TOTAL_ASSET_BYTES) {
      throw new Error(`Prepared assets exceed ${MAX_TOTAL_ASSET_BYTES} byte budget`);
    }
    if (bytes.byteLength !== asset.size) {
      throw new Error(`Asset size mismatch for ${asset.id}: expected ${asset.size}, got ${bytes.byteLength}`);
    }
    const actualDigest = sha256Hex(bytes);
    if (actualDigest !== asset.digest) {
      throw new Error(`Asset SHA-256 digest mismatch for ${asset.id}: expected ${asset.digest}, got ${actualDigest}`);
    }
    stagedAssetFiles.set(asset.path, bytes);
    stagedSummaries.push({ id: asset.id, path: asset.path, size: bytes.byteLength, digest: actualDigest });
  }

  for (const asset of rawAssets) {
    for (const depId of asset.dependencies ?? []) {
      if (!seenIds.has(depId)) {
        throw new Error(`Missing declared asset dependency "${depId}" referenced by "${asset.id}"`);
      }
    }
  }

  stagedSummaries.sort((a, b) => comparePaths(a.path, b.path));
  const assetsManifestBytes = Buffer.from(`${JSON.stringify(stagedSummaries, null, 2)}\n`, "utf8");
  return {
    document,
    documentBytes,
    documentDigest: sha256Hex(documentBytes),
    assetsManifestBytes,
    assetManifestDigest: sha256Hex(assetsManifestBytes),
    assetBytes,
    assets: stagedSummaries,
    stagedAssetFiles
  };
}

export async function verifyAndLoadDependencyLicenses(noticesPathOverride?: string): Promise<LicenseCheckResult> {
  const candidates = [
    noticesPathOverride,
    join(repoRootFromModule(), "packages", "game-runtime", "scripts", "native-game-notices.txt")
  ].filter((value): value is string => typeof value === "string" && value.length > 0);

  let noticesText = "";
  for (const candidate of candidates) {
    if (await pathExists(candidate)) {
      noticesText = await readFile(candidate, "utf8");
      break;
    }
  }
  if (!noticesText.trim()) {
    throw new Error("Dependency license check failed: native-game-notices.txt is missing");
  }

  const missingLicenses = REQUIRED_DEPENDENCY_LICENSES.filter((marker) => !noticesText.includes(marker));
  if (missingLicenses.length > 0) {
    throw new Error(
      `Dependency license check failed: missing required notices (${missingLicenses.join(", ")})`
    );
  }

  return {
    noticesText,
    noticesDigest: sha256Hex(Buffer.from(noticesText, "utf8")),
    verifiedLicenses: [...REQUIRED_DEPENDENCY_LICENSES]
  };
}

export function assertNoEmbeddedSigningCredentials(files: ReadonlyMap<string, string | Uint8Array>): void {
  for (const [filePath, content] of files) {
    if (/\.(?:p12|mobileprovision|jks|keystore|pem|key)$/i.test(filePath)) {
      throw new Error(`Export safety violation: signing credential file must never be bundled (${filePath})`);
    }
    if (content instanceof Uint8Array) {
      continue;
    }
    for (const rule of FORBIDDEN_CREDENTIAL_PATTERNS) {
      if (rule.pattern.test(content)) {
        throw new Error(
          `Export safety violation: ${rule.label} detected in generated file ${filePath}`
        );
      }
    }
  }
}

export async function collectDirectoryInventory(
  rootDir: string,
  currentDir = rootDir,
  excludePaths: ReadonlySet<string> = new Set()
): Promise<ExportFileDigest[]> {
  const items: ExportFileDigest[] = [];
  for (const entry of await readdir(currentDir, { withFileTypes: true })) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      items.push(...await collectDirectoryInventory(rootDir, fullPath, excludePaths));
    } else if (entry.isFile()) {
      const relPath = relative(rootDir, fullPath).split(sep).join("/");
      if (excludePaths.has(relPath)) {
        continue;
      }
      const bytes = await readFile(fullPath);
      items.push({
        path: relPath,
        size: bytes.byteLength,
        digest: sha256Hex(bytes)
      });
    }
  }
  items.sort((a, b) => comparePaths(a.path, b.path));
  return items;
}

export interface StagedExportCommitOptions {
  readonly protectedPaths?: readonly (string | undefined)[];
  readonly createBundleSubdir?: boolean;
  readonly renameFn?: (oldPath: string, newPath: string) => Promise<void>;
}

export async function copyDirectoryIfPresent(sourceDir: string, destinationDir: string): Promise<boolean> {
  if (!await pathExists(sourceDir)) {
    return false;
  }
  await mkdir(dirname(destinationDir), { recursive: true });
  await cp(sourceDir, destinationDir, { recursive: true, force: true });
  return true;
}

export async function commitStagedExport<T>(
  outputDir: string,
  force: boolean,
  populate: (stageDir: string, resolvedOutput: string) => Promise<T>,
  options: StagedExportCommitOptions = {}
): Promise<T> {
  const resolvedOutput = await assertNoOutputCollision(outputDir, force, options.protectedPaths);
  const renameFn = options.renameFn ?? rename;
  await mkdir(dirname(resolvedOutput), { recursive: true });
  const parentReal = await realpath(dirname(resolvedOutput));
  const stageContainer = await mkdtemp(join(parentReal, ".nodetool-native-export-"));
  const stageTarget = options.createBundleSubdir ? join(stageContainer, "bundle") : stageContainer;
  let backupContainer: string | undefined;
  let backupPath: string | undefined;
  try {
    const result = await populate(stageTarget, resolvedOutput);
    if (await pathExists(resolvedOutput)) {
      if (!force) {
        throw new Error(`Export destination appeared during staging: ${resolvedOutput}`);
      }
      backupContainer = await mkdtemp(join(parentReal, ".nodetool-native-export-backup-"));
      backupPath = join(backupContainer, "previous");
      await renameFn(resolvedOutput, backupPath);
    }
    try {
      await renameFn(stageTarget, resolvedOutput);
    } catch (publishError) {
      if (backupPath && await pathExists(backupPath) && !await pathExists(resolvedOutput)) {
        try {
          await renameFn(backupPath, resolvedOutput);
        } catch {
          // Preserve the original publication failure if rollback also fails.
        }
      }
      throw publishError;
    }
    return result;
  } finally {
    if (backupContainer) {
      await rm(backupContainer, { recursive: true, force: true }).catch(() => undefined);
    }
    await rm(stageContainer, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function writeStagedFiles(
  stageDir: string,
  files: ReadonlyMap<string, string | Uint8Array>
): Promise<void> {
  assertNoEmbeddedSigningCredentials(files);
  for (const [relPath, content] of files) {
    const targetPath = join(stageDir, relPath);
    await mkdir(dirname(targetPath), { recursive: true });
    const bytes = content instanceof Uint8Array ? Buffer.from(content) : Buffer.from(content, "utf8");
    await writeFile(targetPath, bytes);
    const written = await readFile(targetPath);
    if (sha256Hex(written) !== sha256Hex(bytes)) {
      throw new Error(`Staging digest verification failed for ${relPath}`);
    }
  }
}

export function buildContentManifest(content: StagedContentBundle, target: NativeExportTarget, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    engine: content.document.engine,
    dimension: content.document.dimension,
    documentSchemaVersion: content.document.schemaVersion,
    target,
    documentId: content.document.id,
    documentDigest: content.documentDigest,
    assetManifestDigest: content.assetManifestDigest,
    assetBytes: content.assetBytes,
    assets: content.assets,
    ...extra
  };
}
