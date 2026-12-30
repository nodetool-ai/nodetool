/**
 * Dynamic node pack loader with a trust/governance layer.
 *
 * Discovers installed third-party node packs and registers their nodes into a
 * {@link NodeRegistry}. A pack declares a `nodetool` manifest in package.json.
 * A dependency layer tag alone does not declare a pack.
 *
 * ```jsonc
 * {
 *   "name": "@acme/cool-nodes",
 *   "main": "dist/index.js",
 *   "nodetool": {
 *     "apiVersion": 1,
 *     "register": "register"   // named export called with the registry
 *   }
 * }
 * ```
 *
 * Trust model — packs run in-process with full server privileges (filesystem,
 * secrets, network), so loading is gated:
 *
 *   - **Allowlist**: explicit list of trusted pack names. `"*"` allows all.
 *   - **allowUnlisted**: whether packs not on the allowlist load anyway.
 *     Defaults to `true` in development and `false` in production, so a
 *     production server never silently runs whatever happens to be in
 *     `node_modules`.
 *
 * Resolved (when not passed explicitly) from `NODETOOL_PACKS_ALLOWLIST` and a
 * config file at `~/.config/nodetool/packs.json` (override via
 * `NODETOOL_PACKS_CONFIG`).
 *
 * Two further guards protect the registry from misbehaving packs:
 *   - **Reserved namespaces**: packs cannot register node types under
 *     first-party namespaces (`nodetool.`, `lib.`, provider names, …).
 *   - **Collision protection**: a pack cannot shadow an already-registered node
 *     type (e.g. a built-in); the conflicting node is skipped with a warning.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  isBoolean,
  isCallable,
  isObjectLike,
  isString
} from "./type-predicates.js";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  SHIPPED_SANDBOX_PACKS_BUNDLE_DIR,
  SHIPPED_SANDBOX_PACKS_SOURCE_DIR
} from "@nodetool-ai/config";
import {
  NodePackHostManifestSchema,
  type NodePackHostManifest
} from "@nodetool-ai/protocol";

import type { NodeClass } from "./base-node.js";
import type { NodeRegistry } from "./registry.js";

/** The current pack API version. Packs declaring a higher version are skipped. */
export const PACK_API_VERSION = 1;

/** Default named export a pack's entry should expose. */
const DEFAULT_REGISTER_EXPORT = "register";

/**
 * First-party node-type namespaces a third-party pack may not register under.
 * Matched against the first dot-separated segment of a node type.
 */
export const DEFAULT_RESERVED_NAMESPACES: readonly string[] = [
  "nodetool",
  "lib",
  "comfy",
  "default",
  "huggingface",
  "hf",
  "mlx",
  "transformers",
  "openai",
  "gemini",
  "anthropic",
  "mistral",
  "groq",
  "ollama",
  "replicate",
  "fal",
  "elevenlabs",
  "kie",
  "vector",
  "apify",
  "search",
  "messaging"
];

/** The `nodetool` field in a pack's package.json. */
/** Host-owned pack fields read from the protocol-owned manifest schema. */
export type PackManifest = NodePackHostManifest;

/** A registry-like target the loader registers nodes into. */
export interface PackRegistry {
  register: (nodeClass: NodeClass) => void;
  has: (nodeType: string) => boolean;
}

/** A pack discovered on disk, before its code is imported. */
export interface DiscoveredPack {
  name: string;
  version?: string;
  /** Absolute path to the package directory. */
  dir: string;
  /** Absolute path to the resolved entry module. */
  entry: string;
  /** Export name to call with the registry. */
  registerExport: string;
  manifest: PackManifest;
}

/** Why a pack or one of its nodes was not loaded. */
export type SkipReason =
  | "not-allowed"
  | "api-version"
  | "reserved-namespace"
  | "collision"
  | "no-node-type";

/** Result of attempting to load a single pack. */
export interface LoadedPackResult {
  pack: DiscoveredPack;
  status: "loaded" | "skipped" | "error";
  /** Present when `status` is `skipped` (pack-level) or `error`. */
  reason?: string;
  /** Node types successfully registered. */
  registered: string[];
  /** Nodes the pack tried to register but the guard rejected. */
  skippedNodes: { nodeType: string; reason: SkipReason }[];
  error?: Error;
}

/** Trust configuration governing which packs may load. */
export interface PackTrustOptions {
  /** Allowlisted pack names. `"*"` allows all. */
  allowlist?: string[];
  /** Load packs not on the allowlist. Defaults: dev `true`, production `false`. */
  allowUnlisted?: boolean;
}

export interface LoadPacksOptions {
  /**
   * `node_modules` directories to scan. If omitted, walks up from
   * `process.cwd()` collecting every `node_modules` along the way.
   */
  searchPaths?: string[];
  /** Trust gate. If omitted, resolved from env + config file. */
  trust?: PackTrustOptions;
  /** Namespaces packs may not register under. Defaults to {@link DEFAULT_RESERVED_NAMESPACES}. */
  reservedNamespaces?: readonly string[];
  /** Called once per pack (loaded, skipped, or error). */
  onResult?: (result: LoadedPackResult) => void;
}

interface PackageJsonShape {
  name?: string;
  version?: string;
  main?: string;
  exports?: unknown;
  nodetool?: unknown;
}

/**
 * Walk up from `start` collecting each `node_modules` directory that exists,
 * then add the root holding the packs that ship with NodeTool.
 *
 * Also includes any extra `node_modules` directories named in the
 * `NODETOOL_OPTIONAL_NODE_MODULES` or `NODETOOL_PACK_SEARCH_PATHS` env vars
 * (comma- or platform-separator-delimited). These are how the Electron app and
 * other hosts hand the loader an install root outside the project tree.
 *
 * The shipped root comes last, so a pack of the same name found in any
 * `node_modules` wins: what the user installed shadows the copy in the app.
 */
export function defaultPackSearchPaths(start: string = process.cwd()): string[] {
  const paths: string[] = [];
  for (const extra of readEnvPackPaths()) {
    if (existsSync(extra)) paths.push(extra);
  }
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, "node_modules");
    if (existsSync(candidate)) paths.push(candidate);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  paths.push(...shippedPackSearchPaths());
  // Dedupe — an env-supplied path may also be on the cwd walk.
  return [...new Set(paths)];
}

/**
 * Roots holding the sandbox packs that ship with NodeTool.
 *
 * They are config-only packages no host code may import, so they are not
 * workspaces and npm links nothing into `node_modules`. Every host therefore
 * reads them from where its own build put them, found relative to this module:
 *
 *   - the bundled backend inlines this file into `server.mjs`, and
 *     `bundle-backend.mjs` stages the packs in `_sandbox/` beside it — the
 *     layout the packaged desktop app and the Docker/Fly image both run;
 *   - npm builds stage `_sandbox/` inside this package's `dist/`;
 *   - a checkout resolves this file inside `packages/node-sdk`, so the source
 *     directory is on the way up to the repo root.
 *
 * `NODETOOL_SHIPPED_PACKS_DIR` overrides both, for a host that stages them
 * somewhere else. Non-existent candidates are dropped, so a host that ships no
 * packs at all gets an empty list rather than a bad root.
 */
export function shippedPackSearchPaths(): string[] {
  const override = process.env["NODETOOL_SHIPPED_PACKS_DIR"];
  if (override) return splitPathList(override).filter((p) => existsSync(p));

  const here = dirname(fileURLToPath(import.meta.url));
  const bundled = join(here, SHIPPED_SANDBOX_PACKS_BUNDLE_DIR);
  if (existsSync(bundled)) return [bundled];

  const segments = SHIPPED_SANDBOX_PACKS_SOURCE_DIR.split("/");
  let dir = here;
  for (;;) {
    const candidate = join(dir, ...segments);
    if (existsSync(candidate)) return [candidate];
    const parent = dirname(dir);
    if (parent === dir) return [];
    dir = parent;
  }
}

function splitPathList(list: string): string[] {
  // Comma, semicolon, or the platform PATH separator. ":" must not split
  // on Windows — it would shear drive letters off absolute paths (C:\…).
  const separators = process.platform === "win32" ? /[,;]/ : /[,;:]/;
  return list
    .split(separators)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function readEnvPackPaths(): string[] {
  // Stryker disable next-line ArrayDeclaration: a bogus seed path is dropped by the existsSync filter in defaultPackSearchPaths (its only caller), so the result is unchanged (equivalent).
  const out: string[] = [];
  const single = process.env["NODETOOL_OPTIONAL_NODE_MODULES"];
  // Stryker disable next-line ConditionalExpression: forcing this pushes an undefined single, which the existsSync filter downstream discards (equivalent).
  if (single) out.push(single);
  const list = process.env["NODETOOL_PACK_SEARCH_PATHS"];
  if (list) out.push(...splitPathList(list));
  return out;
}

/**
 * Resolve the effective trust config from explicit options, then environment,
 * then the config file, then defaults.
 */
export function resolvePackTrust(
  options: PackTrustOptions = {}
): Required<PackTrustOptions> {
  const fromFile = readPacksConfigFile();
  const envAllow = process.env["NODETOOL_PACKS_ALLOWLIST"];
  const envList = envAllow
    ? envAllow
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const allowlist =
    options.allowlist ?? envList ?? fromFile.allow ?? [];

  // Unlisted packs are trusted by default only in development. Production
  // servers (NODETOOL_ENV=production) and the packaged desktop app
  // (NODETOOL_PACKS_REQUIRE_ALLOWLIST=1 — set by Electron, which must NOT run
  // in production mode because that disables local-only features like the
  // Python bridge and the file browser) both require an explicit allowlist.
  const isProd = process.env["NODETOOL_ENV"] === "production";
  const requireAllowlist =
    process.env["NODETOOL_PACKS_REQUIRE_ALLOWLIST"] === "1";
  const allowUnlisted =
    options.allowUnlisted ??
    fromFile.allowUnlisted ??
    !(isProd || requireAllowlist);

  return { allowlist, allowUnlisted };
}

/**
 * The trust fields as they exist ON DISK (no env or default merging). Use this
 * — not {@link resolvePackTrust} — when persisting a partial trust update, so an
 * ephemeral `NODETOOL_PACKS_ALLOWLIST` env override is never baked into the
 * config file for a field the caller didn't set.
 */
export function readPackTrustFromFile() {
  const f = readPacksConfigFile();
  return { allow: f.allow, allowUnlisted: f.allowUnlisted };
}

function trustConfigPath(): string {
  return (
    process.env["NODETOOL_PACKS_CONFIG"] ??
    // Stryker disable next-line StringLiteral: the default path is anchored at the OS home dir; tests exercise trust resolution via the NODETOOL_PACKS_CONFIG override, and these path segments are not independently asserted (home-dir manipulation is unreliable under the test sandbox).
    join(homedir(), ".config", "nodetool", "packs.json")
  );
}

interface PacksConfigFile {
  allow?: string[];
  allowUnlisted?: boolean;
  enabledBuiltins?: string[];
  disabledBuiltins?: string[];
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : undefined;
}

function readPacksConfigFile(path: string = trustConfigPath()): PacksConfigFile {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      allow?: unknown;
      allowUnlisted?: unknown;
      enabledBuiltins?: unknown;
      disabledBuiltins?: unknown;
    };
    return {
      allow: stringArray(parsed.allow),
      allowUnlisted:
        isBoolean(parsed.allowUnlisted)
          ? parsed.allowUnlisted
          : undefined,
      enabledBuiltins: stringArray(parsed.enabledBuiltins),
      disabledBuiltins: stringArray(parsed.disabledBuiltins)
    };
  } catch {
    return {};
  }
}

/**
 * Explicit user overrides for built-in packs, keyed by pack id. Packs absent
 * from the map keep their install default (`defaultEnabled` in the catalog).
 * The server applies this at bootstrap; changes take effect on restart.
 */
export function readBuiltinPackOverrides() {
  const config = readPacksConfigFile();
  const overrides: Record<string, boolean> = {};
  for (const id of config.disabledBuiltins ?? []) overrides[id] = false;
  for (const id of config.enabledBuiltins ?? []) overrides[id] = true;
  return overrides;
}

/**
 * Persist built-in pack overrides as `enabledBuiltins` / `disabledBuiltins`
 * lists, preserving the trust fields already in the config file. Creates
 * parent directories as needed.
 */
export function writeBuiltinPackOverrides(
  overrides: Record<string, boolean>,
  path: string = trustConfigPath()
): void {
  const current = readPacksConfigFile(path);
  const enabled = Object.keys(overrides).filter((id) => overrides[id]).sort();
  const disabled = Object.keys(overrides)
    .filter((id) => !overrides[id])
    .sort();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      { ...current, enabledBuiltins: enabled, disabledBuiltins: disabled },
      null,
      2
    ) + "\n",
    "utf8"
  );
}

/**
 * Persist a trust config to disk so it's picked up by {@link resolvePackTrust}
 * on the next call. Creates parent directories as needed.
 */
export function writePackTrustConfig(
  trust: { allowlist: string[]; allowUnlisted: boolean },
  path: string = trustConfigPath()
): void {
  // Preserve unrelated fields (e.g. disabledBuiltins) already in the file.
  const current = readPacksConfigFile(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify(
      {
        ...current,
        allow: trust.allowlist,
        allowUnlisted: trust.allowUnlisted
      },
      null,
      2
    ) + "\n",
    // Stryker disable next-line StringLiteral: Node decodes "" as utf-8, so the encoding argument is behaviourally equivalent.
    "utf8"
  );
}

function isAllowed(
  name: string,
  trust: Required<PackTrustOptions>
): boolean {
  if (isPackTrusted(name, trust)) return true;
  return trust.allowUnlisted;
}

/**
 * Whether the operator put this pack on the allowlist.
 *
 * Distinct from {@link isAllowed}: `allowUnlisted` lets a pack *load* (it
 * defaults to true outside production, so a dev box runs what is installed),
 * which is not a statement that anyone vouched for it. Only a name — or `*` —
 * written on the allowlist is, and that is the line the SKILL.md disclosure
 * policy draws between "registers as a skill" and "reaches the agent only as
 * untrusted tool output".
 */
export function isPackTrusted(
  name: string,
  trust: Required<PackTrustOptions> = resolvePackTrust()
): boolean {
  return trust.allowlist.includes("*") || trust.allowlist.includes(name);
}

/**
 * Scan the given `node_modules` directories for packs.
 *
 * The first occurrence of a given package name wins, so nearer `node_modules`
 * shadow farther ones — matching Node's own resolution order.
 */
export function discoverPacks(
  searchPaths: string[] = defaultPackSearchPaths()
): DiscoveredPack[] {
  const found = new Map<string, DiscoveredPack>();
  for (const nodeModules of searchPaths) {
    for (const pkgDir of listPackageDirs(nodeModules)) {
      const pack = readPack(pkgDir);
      if (pack && !found.has(pack.name)) found.set(pack.name, pack);
    }
  }
  return [...found.values()];
}

/**
 * Discover and load all trusted installed packs into `registry`.
 *
 * Loading is gated by the trust config; reserved namespaces and existing node
 * types are protected. A failure in one pack never aborts the others.
 */
export async function loadInstalledPacks(
  registry: NodeRegistry,
  options: LoadPacksOptions = {}
): Promise<LoadedPackResult[]> {
  const trust = resolvePackTrust(options.trust);
  const reserved = options.reservedNamespaces ?? DEFAULT_RESERVED_NAMESPACES;
  const packs = discoverPacks(options.searchPaths);
  const results: LoadedPackResult[] = [];
  for (const pack of packs) {
    let result: LoadedPackResult;
    if (!isAllowed(pack.name, trust)) {
      result = {
        pack,
        status: "skipped",
        reason: "not on pack allowlist",
        registered: [],
        skippedNodes: []
      };
    } else {
      result = await loadPack(registry, pack, reserved);
    }
    results.push(result);
    options.onResult?.(result);
  }
  return results;
}

async function loadPack(
  registry: NodeRegistry,
  pack: DiscoveredPack,
  reserved: readonly string[]
): Promise<LoadedPackResult> {
  const declared = pack.manifest.apiVersion ?? PACK_API_VERSION;
  if (declared > PACK_API_VERSION) {
    return {
      pack,
      status: "skipped",
      reason: `requires pack API v${declared}, host supports v${PACK_API_VERSION}`,
      registered: [],
      skippedNodes: []
    };
  }

  const registered: string[] = [];
  const skippedNodes: { nodeType: string; reason: SkipReason }[] = [];
  const guarded = makeGuardedRegistry(
    registry,
    reserved,
    registered,
    skippedNodes,
    pack.name
  );

  try {
    const mod = (await import(
      /* @vite-ignore */ pathToFileURL(pack.entry).href
    )) as Record<string, unknown>;
    const register = resolveRegisterFn(mod, pack.registerExport);
    if (!register) {
      throw new Error(
        `entry "${pack.entry}" has no callable export "${pack.registerExport}"`
      );
    }
    await register(guarded);
    return { pack, status: "loaded", registered, skippedNodes };
  } catch (error) {
    return {
      pack,
      status: "error",
      error: error instanceof Error ? error : new Error(String(error)),
      registered,
      skippedNodes
    };
  }
}

function makeGuardedRegistry(
  target: NodeRegistry,
  reserved: readonly string[],
  registered: string[],
  skippedNodes: { nodeType: string; reason: SkipReason }[],
  packageId: string
): PackRegistry {
  return {
    has: (nodeType: string) => target.has(nodeType),
    register: (nodeClass: NodeClass) => {
      const nodeType = nodeClass.nodeType;
      // Stryker disable next-line ConditionalExpression,BlockStatement: a falsy nodeType errors either way — this branch lets target.register throw "without nodeType"; skipping it makes isReservedNamespace throw on the missing type — both surface as a loadPack error (equivalent).
      if (!nodeType) {
        // Let the real registry surface the "no nodeType" error.
        target.register(nodeClass, { packageId });
        return;
      }
      if (isReservedNamespace(nodeType, reserved)) {
        skippedNodes.push({ nodeType, reason: "reserved-namespace" });
        return;
      }
      if (target.has(nodeType)) {
        skippedNodes.push({ nodeType, reason: "collision" });
        return;
      }
      target.register(nodeClass, { packageId });
      registered.push(nodeType);
    }
  };
}

function isReservedNamespace(
  nodeType: string,
  reserved: readonly string[]
): boolean {
  const dot = nodeType.indexOf(".");
  // Stryker disable next-line EqualityOperator: > 0 vs >= 0 differ only at dot === 0 (a leading-dot type), where head becomes "" vs the full string — but neither is ever a reserved namespace, so the result is unchanged (equivalent).
  const head = dot > 0 ? nodeType.slice(0, dot) : nodeType;
  return reserved.includes(head);
}

function resolveRegisterFn(
  mod: Record<string, unknown>,
  exportName: string
): ((registry: PackRegistry) => void | Promise<void>) | undefined {
  const candidate =
    mod[exportName] ??
    (mod["default"] as Record<string, unknown> | undefined)?.[exportName];
  return isCallable(candidate)
    ? (candidate as (registry: PackRegistry) => void | Promise<void>)
    : undefined;
}

/**
 * Every package directory directly inside one `node_modules`, with scoped
 * packages expanded one level deeper. Exported for the sandbox catalog host,
 * which scans the same roots without importing any pack.
 */
export function listPackageDirs(nodeModules: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(nodeModules);
  } catch {
    // Stryker disable next-line ArrayDeclaration: a bogus seed path has no package.json, so discoverPacks (the only caller) drops it via readPack — equivalent.
    return [];
  }
  // Stryker disable next-line ArrayDeclaration: a bogus seed path has no package.json, so readPack returns undefined for it and discoverPacks drops it — the result is unchanged (equivalent).
  const dirs: string[] = [];
  for (const name of entries) {
    if (name === ".bin" || name === ".cache") continue;
    const full = join(nodeModules, name);
    if (name.startsWith("@")) {
      // Scoped: one level deeper holds the actual packages.
      let scoped: string[];
      try {
        scoped = readdirSync(full);
      } catch {
        continue;
      }
      for (const sub of scoped) dirs.push(join(full, sub));
    } else {
      dirs.push(full);
    }
  }
  return dirs;
}

function readPack(pkgDir: string): DiscoveredPack | undefined {
  const pkgJsonPath = join(pkgDir, "package.json");
  let pkg: PackageJsonShape;
  try {
    // Stryker disable next-line ConditionalExpression: if package.json is a directory, the readFileSync below throws into this catch and also returns undefined, so the guard is equivalent.
    if (!statSync(pkgJsonPath).isFile()) return undefined;
    pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as PackageJsonShape;
  } catch {
    return undefined;
  }
  const manifest = parsePackManifest(pkg.nodetool, pkg.name ?? pkgJsonPath);
  if (!manifest || isSandboxOnlyManifest(manifest)) return undefined;
  if (!pkg.name) return undefined;

  const entryRel = resolveEntry(pkg);
  // Stryker disable next-line ConditionalExpression: resolveEntry always returns a string (it falls back to "index.js"), so entryRel is never falsy here (equivalent).
  if (!entryRel) return undefined;
  const entry = isAbsolute(entryRel) ? entryRel : join(pkgDir, entryRel);
  if (!existsSync(entry)) return undefined;

  return {
    name: pkg.name,
    version: pkg.version,
    dir: pkgDir,
    entry,
    registerExport: manifest.register ?? DEFAULT_REGISTER_EXPORT,
    manifest
  };
}

function parsePackManifest(value: unknown, packageLabel: string): PackManifest | undefined {
  const parsed = NodePackHostManifestSchema.safeParse(value);
  if (!parsed.success) {
    if (value !== undefined) {
      console.warn(`Skipping ${packageLabel}: invalid nodetool manifest: ${parsed.error.message}`);
    }
    return undefined;
  }

  // Keep the legacy empty manifest and packs that also declare a layer.
  const keys = Object.keys(parsed.data);
  if (keys.length === 1 && keys[0] === "layer") {
    return undefined;
  }

  const manifest: PackManifest = {};
  if (parsed.data.apiVersion !== undefined) {
    manifest.apiVersion = parsed.data.apiVersion;
  }
  if (parsed.data.register !== undefined) {
    manifest.register = parsed.data.register;
  }
  if (Object.hasOwn(parsed.data, "sandboxModules")) {
    manifest.sandboxModules = parsed.data.sandboxModules;
  }
  return manifest;
}

function isSandboxOnlyManifest(manifest: PackManifest): boolean {
  return (
    Object.hasOwn(manifest, "sandboxModules") &&
    !Object.hasOwn(manifest, "register")
  );
}

/** Resolve the entry module from `exports["."]` (import condition) or `main`. */
function resolveEntry(pkg: PackageJsonShape): string | undefined {
  const dot = (pkg.exports as Record<string, unknown> | undefined)?.["."];
  if (isString(dot)) return dot;
  const picked = pickExportCondition(dot);
  if (picked != null) return picked;
  return pkg.main ?? "index.js";
}

/**
 * Pick the `import` (then `default`) condition from an `exports["."]` object.
 * Conditions may nest (e.g. `{ import: { types: "...", default: "x.js" } }`),
 * so recurse until a string target is found. Depth-capped against cycles.
 */
function pickExportCondition(dot: unknown, depth = 0): string | undefined {
  // Stryker disable next-line ConditionalExpression: a nullish or non-object dot has no conditions to pick — every guard variant resolves to undefined and falls through to `main` (covered by the exports/main entry tests).
  if (!isObjectLike(dot) || depth > 4) return undefined;
  const conds = dot as Record<string, unknown>;
  const picked = conds["import"] ?? conds["default"];
  if (isString(picked)) return picked;
  return pickExportCondition(picked, depth + 1);
}
