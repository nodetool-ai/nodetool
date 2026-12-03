import { readFileSync, realpathSync } from "node:fs";
import * as nodeModule from "node:module";
import { createRequire, isBuiltin } from "node:module";
import { basename, dirname, join, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Packs live in their own npm project, so a pack's `import "@nodetool-ai/config"`
 * would load the packs project's copy while the CLI uses its own. Every core
 * package and shared-identity library must exist once per process, so packs
 * resolve them from the CLI. Host code that imports a package only the packs
 * project installed (a runtime library, a full-runtime package) falls back to
 * the packs project.
 */
export interface PackResolution {
  readonly cliRoot: string;
  /**
   * The outermost directory whose `node_modules` hold the CLI's dependencies:
   * the CLI package itself for a global install, the project that lists the
   * CLI for a local one. Lookups for CLI copies never go above it.
   */
  readonly cliBoundary: string;
  readonly projectRoot: string;
  /** NodeTool core version. A CLI copy of an `@nodetool-ai/*` package is used only at this version. */
  readonly coreVersion: string;
  /** Catalog pack and companion package names. The packs project owns these. */
  readonly packNames: readonly string[];
  /** Catalog shared-identity libraries. The CLI's copy wins when it has one at the expected version. */
  readonly sharedNames: readonly string[];
  /** Catalog pin version of each shared library. A shared name without one must match the project's copy. */
  readonly sharedVersions?: Readonly<Record<string, string>>;
}

/** The CLI's copy of a host-shared package, and whether packs may load it. */
export interface HostCopy {
  readonly root: string;
  readonly version: string | null;
  /** The version a pack expects, or null when any version is acceptable. */
  readonly expected: string | null;
  readonly accepted: boolean;
}

interface ResolveContext { readonly conditions?: readonly string[]; readonly parentURL?: string }
interface ResolveResult { readonly url: string; readonly format?: string | null; readonly shortCircuit?: boolean }
type NextResolve = (specifier: string, context?: ResolveContext) => ResolveResult;
interface RegisterHooks {
  (hooks: { resolve: (specifier: string, context: ResolveContext, next: NextResolve) => ResolveResult }): unknown;
}

interface ActiveResolution extends PackResolution {
  readonly packNameSet: ReadonlySet<string>;
  readonly sharedNameSet: ReadonlySet<string>;
  readonly hostCopies: Map<string, HostCopy | null>;
}

let active: ActiveResolution | undefined;
let registered = false;
let resolving = false;

/** The npm package name of a bare specifier, or null for relative, absolute and URL specifiers. */
export function bareSpecifierName(specifier: string): string | null {
  if (specifier === "" || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("\\") ||
    specifier.startsWith("#") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier) || isBuiltin(specifier)) {
    return null;
  }
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) {
    return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  }
  return parts[0] ?? null;
}

/** Whether `path` lies strictly inside `root`. */
export function within(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== "" && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside); // key-boundary-ok: sep anchors the parent path component on this platform.
}

/** Whether a package must come from the CLI when the CLI has it. */
export function isHostShared(name: string, packNames: ReadonlySet<string>, sharedNames: ReadonlySet<string>): boolean {
  return (name.startsWith("@nodetool-ai/") && !packNames.has(name)) || sharedNames.has(name);
}

function parentPath(parentURL: string | undefined): string | null {
  if (!parentURL?.startsWith("file:")) { return null; }
  try { return fileURLToPath(parentURL); } catch { return null; }
}

/** Resolve from another directory for both `import` and `require`. */
function resolveFrom(directory: string, specifier: string, context: ResolveContext, next: NextResolve): ResolveResult {
  const anchor = join(directory, "package.json");
  if (context.conditions?.includes("require")) {
    // CommonJS resolution ignores a replaced parentURL, so resolve the file here.
    return { url: pathToFileURL(createRequire(anchor).resolve(specifier)).href, shortCircuit: true };
  }
  return next(specifier, { ...context, parentURL: pathToFileURL(anchor).href });
}

/**
 * Choose the directory a bare import resolves from. The choice checks package
 * folders on disk instead of trying a resolution and catching its failure:
 * on Node 22, a later `nextResolve` for the same import repeats the first
 * failure, so the hook only calls the resolution it expects to succeed.
 */
function resolveHook(specifier: string, context: ResolveContext, next: NextResolve): ResolveResult {
  const state = active;
  const name = bareSpecifierName(specifier);
  if (!state || resolving || !name) { return next(specifier, context); }
  resolving = true;
  try {
    const parent = parentPath(context.parentURL);
    const directory = parent ? dirname(parent) : process.cwd();
    if (parent && within(state.projectRoot, parent)) {
      if (isHostShared(name, state.packNameSet, state.sharedNameSet)) {
        const host = cachedHostCopy(state, name);
        if (host?.accepted) { return resolveFrom(state.cliRoot, specifier, context, next); }
      }
      // Node's own lookup would continue above the project into any folder's node_modules.
      if (!findPackageRoot(name, directory, state.projectRoot)) { throw escapedResolutionError(name, parent, state); }
      return next(specifier, context);
    }
    const boundary = within(state.cliBoundary, directory) || directory === state.cliBoundary ? state.cliBoundary : undefined;
    if (!findPackageRoot(name, directory, boundary) && findPackageRoot(name, state.projectRoot, state.projectRoot)) {
      return resolveFrom(state.projectRoot, specifier, context, next);
    }
    return next(specifier, context);
  } finally { resolving = false; }
}

/** The CLI root of the active pack resolution, inherited by child processes. */
export const PACKS_CLI_ROOT_ENV = "NODETOOL_PACKS_CLI_ROOT";

/** Route pack and host module resolution for this process. Repeated calls replace the active project. */
export function activatePackResolution(resolution: PackResolution): void {
  const projectRoot = realpathSync(resolution.projectRoot);
  const cliRoot = realpathSync(resolution.cliRoot);
  if (active?.projectRoot === projectRoot && active.cliRoot === cliRoot && active.coreVersion === resolution.coreVersion &&
    active.packNames === resolution.packNames && active.sharedNames === resolution.sharedNames &&
    active.sharedVersions === resolution.sharedVersions) { return; }
  if (!registered) {
    // SAFETY: registerHooks is the synchronous customization API; its absence is checked below.
    const register = (nodeModule as { registerHooks?: RegisterHooks }).registerHooks;
    if (typeof register !== "function") {
      throw new Error(`Installed node packs require Node.js 22.15 or later. This is Node.js ${process.versions.node}.`);
    }
    register({ resolve: resolveHook });
    registered = true;
  }
  active = { ...resolution, projectRoot, cliRoot, cliBoundary: realpathSync(resolution.cliBoundary),
    packNameSet: new Set(resolution.packNames), sharedNameSet: new Set(resolution.sharedNames), hostCopies: new Map() };
  // Features in the project re-detect their host, and some spawn a child that does the same.
  process.env[PACKS_CLI_ROOT_ENV] = cliRoot;
}

/**
 * Ancestor `node_modules` directories searched by ESM resolution from
 * `directory`. With `boundary`, the walk stops at that directory, so a stray
 * `node_modules` in a parent folder such as the home directory is never seen.
 */
function ancestorNodeModules(directory: string, boundary?: string): string[] {
  const roots: string[] = [];
  let current = directory;
  if (boundary !== undefined && current !== boundary && !within(boundary, current)) { return roots; }
  for (;;) {
    if (basename(current) !== "node_modules") {
      roots.push(join(current, "node_modules"));
    }
    const parent = dirname(current);
    if (parent === current || current === boundary) { return roots; }
    current = parent;
  }
}

/**
 * The real root of the package `name` reachable via ancestor `node_modules`
 * from `directory`, or null. `boundary` limits the walk to that directory and
 * its descendants.
 */
export function findPackageRoot(name: string, directory: string, boundary?: string): string | null {
  for (const lookup of ancestorNodeModules(directory, boundary)) {
    const candidate = join(lookup, name);
    try {
      realpathSync(join(candidate, "package.json"));
      return realpathSync(candidate);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) {
        throw error;
      }
    }
  }
  return null;
}

function packageName(root: string): string | null {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const name = typeof manifest === "object" && manifest !== null && "name" in manifest ? manifest.name : null;
    return typeof name === "string" ? name : null;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") { return null; }
    throw error;
  }
}

/** The `version` field of the package at `root`, or null when it has none. */
export function packageVersion(root: string): string | null {
  const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const version = typeof manifest === "object" && manifest !== null && "version" in manifest ? manifest.version : null;
  return typeof version === "string" ? version : null;
}

/**
 * The CLI's copy of a host-shared package, or null when the CLI tree has none
 * inside its boundary. Packs load it only when its version is the one they
 * expect: the core version for `@nodetool-ai/*`, the catalog pin for a shared
 * library, otherwise the version npm installed in the pack project.
 */
export function hostCopy(name: string, resolution: PackResolution): HostCopy | null {
  const cliRoot = realpathSync(resolution.cliRoot);
  // The CLI package itself sits outside its own node_modules in a global install.
  const root = packageName(cliRoot) === name ? cliRoot : findPackageRoot(name, cliRoot, realpathSync(resolution.cliBoundary));
  if (!root) { return null; }
  const version = packageVersion(root);
  let expected: string | null;
  if (name.startsWith("@nodetool-ai/")) { expected = resolution.coreVersion; }
  else if (resolution.sharedVersions?.[name] !== undefined) { expected = resolution.sharedVersions[name] ?? null; }
  else {
    const projectRoot = realpathSync(resolution.projectRoot);
    const project = findPackageRoot(name, projectRoot, projectRoot);
    expected = project ? packageVersion(project) : null;
  }
  return { root, version, expected, accepted: expected === null || version === expected };
}

function cachedHostCopy(state: ActiveResolution, name: string): HostCopy | null {
  if (!state.hostCopies.has(name)) { state.hostCopies.set(name, hostCopy(name, state)); }
  return state.hostCopies.get(name) ?? null;
}

/** An import from the pack project that neither the project nor a matching CLI copy satisfies. */
function escapedResolutionError(name: string, parent: string, state: ActiveResolution): Error {
  const lines = [`Cannot find package '${name}' imported from ${parent}. The pack project does not contain it.`];
  const host = isHostShared(name, state.packNameSet, state.sharedNameSet) ? cachedHostCopy(state, name) : null;
  if (host && !host.accepted) {
    lines.push(`The CLI's copy at ${host.root} is version ${host.version ?? "unknown"}, expected ${host.expected ?? "any"}.`);
  }
  const outside = findPackageRoot(name, dirname(parent));
  if (outside) {
    lines.push(`Ignored ${outside} (version ${packageVersion(outside) ?? "unknown"}): it is outside the pack project and the CLI install.`);
  }
  lines.push('Run "nodetool packs doctor --repair".');
  return Object.assign(new Error(lines.join("\n")), { code: "ERR_MODULE_NOT_FOUND" });
}

/**
 * The package root a module inside `directory` loads for `name`, applying the
 * same rule as the resolution hook. `require.resolve` bypasses hooks, so
 * verification uses this instead. Null means the import fails.
 */
export function resolvePackDependency(name: string, directory: string, resolution: PackResolution): string | null {
  const projectRoot = realpathSync(resolution.projectRoot);
  const real = realpathSync(directory);
  if (within(projectRoot, real)) {
    if (isHostShared(name, new Set(resolution.packNames), new Set(resolution.sharedNames))) {
      const host = hostCopy(name, resolution);
      if (host?.accepted) { return host.root; }
    }
    return findPackageRoot(name, real, projectRoot);
  }
  const cliBoundary = realpathSync(resolution.cliBoundary);
  const boundary = within(cliBoundary, real) || real === cliBoundary ? cliBoundary : undefined;
  return findPackageRoot(name, real, boundary) ?? findPackageRoot(name, projectRoot, projectRoot);
}
