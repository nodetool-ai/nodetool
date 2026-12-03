/**
 * Guarded access to registered package runtime assets.
 *
 * Packages ship data files (provider manifests) next to their compiled code
 * and load them at runtime. The file's location differs by deployment:
 *
 * - **dev / npm install**: the file resolves through package exports, e.g.
 *   `@nodetool-ai/kie-nodes/kie-manifest.json` → `<pkg>/dist/kie-manifest.json`.
 * - **packaged Electron app**: esbuild flattens the whole backend into one
 *   `server.mjs`, so `import.meta.url`-relative paths all point at the bundle
 *   root, where `bundle-backend.mjs` stages each file by basename.
 *
 * This module is the single choke point for those loads. Every asset must be
 * declared in `package-asset-registry.ts` — an unregistered ref throws
 * immediately, in dev, with the fix in the message. Resolution outcomes are
 * recorded and queryable via `getPackageAssetResolutions()` for diagnostics.
 */

import { IS_NODE, getNodeBuiltinSync } from "./node-import.js";
import { createLogger } from "./logging.js";
import {
  PACKAGE_RUNTIME_ASSETS,
  findPackageAsset,
  type PackageAssetRef
} from "./package-asset-registry.js";

const log = createLogger("nodetool.config.package-assets");

const nodeModule = getNodeBuiltinSync<typeof import("node:module")>(
  "node:module"
);
const nodeFs = getNodeBuiltinSync<{
  existsSync: (path: string) => boolean;
  readFileSync: (path: string) => Uint8Array;
}>("node:fs");
const nodeUrl = getNodeBuiltinSync<{
  fileURLToPath: (url: URL | string) => string;
}>("node:url");

/** How a requested asset resolved, for startup/health diagnostics. */
export interface PackageAssetResolution {
  pkg: string;
  path: string;
  /** Absolute path the asset resolved to, or null when resolution failed. */
  resolvedPath: string | null;
  /** "package" = via package exports (dev/npm), "importer" = next to the importing module (packaged bundle), "embedded" = registered in memory for non-Node runtimes. */
  via: "package" | "importer" | "embedded" | null;
  error?: string;
}

const resolutions = new Map<string, PackageAssetResolution>();
const embeddedJsonAssets = new Map<string, object>();

/**
 * Register a pre-bundled JSON package asset so non-Node runtimes (browser
 * workers, QuickJS-ng guests) can satisfy {@link loadPackageAssetJson} without
 * filesystem access while keeping the registry check intact.
 */
export function registerPackageAssetJson<T extends object>(
  ref: PackageAssetRef,
  value: T,
  registry: readonly PackageAssetRef[] = PACKAGE_RUNTIME_ASSETS
): void {
  if (!findPackageAsset(ref.pkg, ref.path, registry)) {
    throw new Error(
      `Package asset ${ref.pkg}/${ref.path} is not registered. Add it to ` +
        `PACKAGE_RUNTIME_ASSETS in @nodetool-ai/config/src/package-asset-registry.ts.`
    );
  }
  embeddedJsonAssets.set(`${ref.pkg}/${ref.path}`, value);
}

/** Every asset requested so far and how it resolved. */
export function getPackageAssetResolutions(): PackageAssetResolution[] {
  return [...resolutions.values()];
}

function record(resolution: PackageAssetResolution): void {
  resolutions.set(`${resolution.pkg}/${resolution.path}`, resolution);
}

function basenameOf(assetPath: string): string {
  const parts = assetPath.split("/");
  return parts[parts.length - 1]!;
}

/**
 * Resolve a registered asset to an absolute file path.
 *
 * Tries package-exports resolution first (dev / npm layout), then a file with
 * the asset's basename next to the importing module (the flattened packaged
 * layout — and the dev layout for same-package assets). Throws with both
 * attempted locations when neither exists.
 *
 * @param ref - Registered asset (pkg + dist-relative path).
 * @param importerUrl - The caller's `import.meta.url`. Required: in the
 *   packaged app it points at the bundle root where assets are staged.
 * @param registry - Overridable for tests only.
 */
export function resolvePackageAssetPath(
  ref: PackageAssetRef,
  importerUrl: string,
  registry: readonly PackageAssetRef[] = PACKAGE_RUNTIME_ASSETS
): string {
  const registered = findPackageAsset(ref.pkg, ref.path, registry);
  if (!registered) {
    throw new Error(
      `Package asset ${ref.pkg}/${ref.path} is not registered. Add it to ` +
        `PACKAGE_RUNTIME_ASSETS in @nodetool-ai/config/src/package-asset-registry.ts ` +
        `so the Electron packaging stages and verifies it.`
    );
  }
  if (!IS_NODE || !nodeModule || !nodeFs || !nodeUrl) {
    throw new Error(
      `Package asset ${ref.pkg}/${ref.path} requested on a non-Node runtime.`
    );
  }

  const req = nodeModule.createRequire(importerUrl);
  const specifier = `${ref.pkg}/${ref.path}`;

  try {
    const resolved = req.resolve(specifier);
    record({ pkg: ref.pkg, path: ref.path, resolvedPath: resolved, via: "package" });
    return resolved;
  } catch {
    // Not resolvable through package exports — try the flattened layout.
  }

  const candidate = nodeUrl.fileURLToPath(
    new URL(basenameOf(ref.path), importerUrl)
  );
  if (nodeFs.existsSync(candidate)) {
    record({ pkg: ref.pkg, path: ref.path, resolvedPath: candidate, via: "importer" });
    return candidate;
  }

  if (registered.optional) {
    const message = `Optional native capability ${ref.pkg}/${ref.path} is unavailable. Stage the matching native build for this platform.`;
    record({ pkg: ref.pkg, path: ref.path, resolvedPath: null, via: null, error: message });
    throw new Error(message);
  }
  const message =
    `Package asset ${ref.pkg}/${ref.path} not found. Tried package ` +
    `resolution of "${specifier}" and "${candidate}" (relative to the ` +
    `importer). In dev, check the owning package's build copies the file ` +
    `into dist/ and its exports map the subpath. In the packaged app, check ` +
    `scripts/bundle-backend.mjs staged it (verify-backend-bundle ` +
    `should have failed the build).`;
  record({ pkg: ref.pkg, path: ref.path, resolvedPath: null, via: null, error: message });
  log.warn(message);
  throw new Error(message);
}

/**
 * Load a registered JSON asset. Loads through `require` rather than an `fs`
 * read: the values flow into provider API requests, and a module load keeps
 * static, trusted data from being modelled as untrusted file input
 * (CodeQL js/file-access-to-http) — and gets caching for free.
 */
export function loadPackageAssetJson<T>(
  ref: PackageAssetRef,
  importerUrl: string,
  registry: readonly PackageAssetRef[] = PACKAGE_RUNTIME_ASSETS
): T {
  const key = `${ref.pkg}/${ref.path}`;
  if (embeddedJsonAssets.has(key)) {
    if (!findPackageAsset(ref.pkg, ref.path, registry)) {
      throw new Error(
        `Package asset ${key} is not registered. Add it to ` +
          `PACKAGE_RUNTIME_ASSETS in @nodetool-ai/config/src/package-asset-registry.ts ` +
          `so the Electron packaging stages and verifies it.`
      );
    }
    record({ pkg: ref.pkg, path: ref.path, resolvedPath: `embedded:${key}`, via: "embedded" });
    // SAFETY: `T` is the shape the caller names for this registered asset;
    // `registerPackageAssetJson` stored the matching JSON value under `key`.
    return embeddedJsonAssets.get(key) as T;
  }
  const resolved = resolvePackageAssetPath(ref, importerUrl, registry);
  const req = nodeModule!.createRequire(importerUrl);
  // SAFETY: `T` is the shape the caller names for this registered asset;
  // `resolvePackageAssetPath` has already checked the ref against the registry,
  // so what `require` returns is that asset's JSON and nothing else.
  return req(resolved) as T;
}

/** Read a registered binary asset in package and flattened bundle layouts. */
export function loadPackageAssetBytes(
  ref: PackageAssetRef,
  importerUrl: string,
  registry: readonly PackageAssetRef[] = PACKAGE_RUNTIME_ASSETS
): Uint8Array {
  const resolved = resolvePackageAssetPath(ref, importerUrl, registry);
  if (!nodeFs) {
    throw new Error("Package binary assets require a Node runtime.");
  }
  return nodeFs.readFileSync(resolved);
}
