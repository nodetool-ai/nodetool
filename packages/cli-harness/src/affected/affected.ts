/**
 * Maps a set of changed files to the minimal set of workspaces a coding agent
 * needs to rebuild / typecheck / test — and the exact commands to do it.
 *
 * The monorepo build is dependency-ordered and slow (1–2 min full). Most edits
 * touch one package; this works out the downstream closure of dependents so an
 * agent runs `--workspace=<pkg>` checks instead of the whole tree, and only
 * triggers `npm run build:packages` when a decorator package (which loads from
 * dist/) is in the affected set.
 *
 * Pure and registry-free so it can be unit-tested with a synthetic graph.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Packages whose nodes load from compiled dist/ (decorators) — see AGENTS.md. */
export const DECORATOR_PACKAGES: ReadonlySet<string> = new Set([
  "@nodetool-ai/node-sdk",
  "@nodetool-ai/base-nodes",
  "@nodetool-ai/fal-nodes",
  "@nodetool-ai/replicate-nodes",
  "@nodetool-ai/elevenlabs-nodes"
]);

export interface PackageInfo {
  /** Package name, e.g. "@nodetool-ai/cli". */
  name: string;
  /** Repo-relative directory, e.g. "packages/cli". */
  dir: string;
  /** Internal `@nodetool-ai/*` dependencies declared in package.json. */
  internalDeps: string[];
  /** Extra repo-relative dirs this workspace owns — see EXTRA_WORKSPACE_PATHS. */
  ownedPaths?: string[];
}

/**
 * Directories that belong to a workspace without living inside it.
 *
 * `reliability/journeys/` holds the journey manifests, fixtures, and goldens
 * the reliability harness runs; editing one changes what
 * `nodetool reliability run` does, but the files sit outside
 * `reliability/harness/`, so a path-prefix match alone reports them as
 * belonging to no workspace. `packages/system-skills/` and
 * `packages/sandbox-packs/` are not workspaces either, for the same reason.
 * Turbo cannot see this ownership: each owner's `test` inputs in turbo.json
 * list the directory, and `scripts/ci-plan.mjs` drops `--affected` for it.
 */
export const EXTRA_WORKSPACE_PATHS: Readonly<
  Record<string, readonly string[]>
> = {
  "@nodetool-ai/reliability-harness": ["reliability/journeys"],
  // Shipped skills, loaded by `agents` (src/system-skills.ts).
  "@nodetool-ai/agents": ["packages/system-skills"],
  // Guest packs, loaded by node-sdk's pack loader and so by everything above it.
  "@nodetool-ai/node-sdk": ["packages/sandbox-packs"]
};

/**
 * Mobile is deliberately not a root workspace, so its dependency on NodeTool
 * packages is absent from its package.json — see MOBILE_DEPS in
 * scripts/test-affected.mjs, which this mirrors.
 */
const MOBILE_DEPS = ["@nodetool-ai/protocol", "@nodetool-ai/app-runtime"];

/**
 * The workspace graph as `computeAffected` wants it, read from the root
 * `package.json` and each workspace manifest — the same reading as
 * `readPackages` in scripts/test-affected.mjs. Only `node:fs`/`node:path`, so
 * the gate planner stays cheap to load.
 */
export function readWorkspacePackages(repoRoot: string): PackageInfo[] {
  const rootPkg = JSON.parse(
    readFileSync(join(repoRoot, "package.json"), "utf8")
  ) as { workspaces?: unknown };
  const rawEntries = Array.isArray(rootPkg.workspaces)
    ? rootPkg.workspaces.filter((entry): entry is string => typeof entry === "string")
    : [];
  const dirs: string[] = [];
  for (const entry of rawEntries) {
    const pattern = entry.replace(/\/$/, "");
    if (!pattern.endsWith("/*")) {
      dirs.push(pattern);
      continue;
    }
    const parent = pattern.slice(0, -2);
    const parentPath = join(repoRoot, parent);
    if (!existsSync(parentPath)) continue;
    for (const child of readdirSync(parentPath, { withFileTypes: true })) {
      if (child.isDirectory()) dirs.push(`${parent}/${child.name}`);
    }
  }
  const packages: PackageInfo[] = [];
  for (const dir of dirs) {
    const manifest = join(repoRoot, dir, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (!pkg.name) continue;
      const deps = {
        ...(pkg.dependencies ?? {}),
        ...(pkg.devDependencies ?? {})
      };
      const owned = EXTRA_WORKSPACE_PATHS[pkg.name];
      const info: PackageInfo = {
        name: pkg.name,
        dir,
        internalDeps: Object.keys(deps).filter((d) =>
          d.startsWith("@nodetool-ai/")
        )
      };
      if (owned) info.ownedPaths = [...owned];
      packages.push(info);
    } catch {
      // A malformed package.json shouldn't abort the whole mapping.
    }
  }
  if (!packages.some((pkg) => pkg.dir === "mobile")) {
    packages.push({ name: "mobile", dir: "mobile", internalDeps: MOBILE_DEPS });
  }
  return packages;
}

export interface AffectedResult {
  /** Workspaces directly containing a changed file. */
  changed: string[];
  /** `changed` plus every workspace that transitively depends on them. */
  affected: string[];
  /** Affected decorator packages — these force a `build:packages`. */
  needsBuild: string[];
  /** Changed files that mapped to no known workspace. */
  unmatched: string[];
  /** Suggested commands, ordered (build first, then per-workspace checks). */
  commands: string[];
}

/** A test file, as distinct from a helper or fixture other suites may import. */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Top-level non-package workspaces that consume packages but have no dependents. */
export const TOP_LEVEL_WORKSPACES = ["web", "electron", "mobile"] as const;

function matchWorkspace(
  file: string,
  packages: ReadonlyArray<PackageInfo>
): string | null {
  const norm = file.replace(/^\.\//, "").replace(/\\/g, "/");
  const owned: Array<{ path: string; name: string }> = [];
  for (const pkg of packages) {
    owned.push({ path: pkg.dir, name: pkg.name });
    for (const extra of pkg.ownedPaths ?? []) {
      owned.push({ path: extra, name: pkg.name });
    }
  }
  // Most specific (longest path) first so packages/foo-bar wins over packages/foo.
  owned.sort((a, b) => b.path.length - a.path.length);
  for (const entry of owned) {
    if (norm === entry.path || norm.startsWith(entry.path + "/")) {
      return entry.name;
    }
  }
  for (const top of TOP_LEVEL_WORKSPACES) {
    if (norm === top || norm.startsWith(top + "/")) return top;
  }
  return null;
}

function buildDependents(
  packages: ReadonlyArray<PackageInfo>
): Map<string, string[]> {
  const dependents = new Map<string, string[]>();
  for (const pkg of packages) {
    for (const dep of pkg.internalDeps) {
      const list = dependents.get(dep) ?? [];
      list.push(pkg.name);
      dependents.set(dep, list);
    }
  }
  return dependents;
}

export function computeAffected(
  changedFiles: ReadonlyArray<string>,
  packages: ReadonlyArray<PackageInfo>
): AffectedResult {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const dependents = buildDependents(packages);

  const changed = new Set<string>();
  // Workspaces with a change other packages can observe. A test file under
  // `packages/<pkg>/tests/` is a leaf: no source or other suite imports a
  // `*.test.*` file, so it selects its own package and no dependents.
  const seeds = new Set<string>();
  const unmatched: string[] = [];
  for (const file of changedFiles) {
    const ws = matchWorkspace(file, packages);
    if (!ws) {
      unmatched.push(file);
      continue;
    }
    changed.add(ws);
    const norm = file.replace(/^\.\//, "").replace(/\\/g, "/");
    const dir = byName.get(ws)?.dir;
    const testFile = dir !== undefined && dir.startsWith("packages/") &&
      norm.startsWith(`${dir}/tests/`) && TEST_FILE.test(norm);
    if (!testFile) seeds.add(ws);
  }

  // Downstream closure: a change to X affects X and everything that depends on
  // X (transitively). Top-level workspaces (web/electron) have no dependents.
  const affected = new Set<string>(changed);
  const queue = [...seeds];
  while (queue.length > 0) {
    const name = queue.shift()!;
    for (const dependent of dependents.get(name) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }

  const affectedList = [...affected].sort();
  const needsBuild = affectedList.filter((n) => DECORATOR_PACKAGES.has(n));

  const commands: string[] = [];
  if (needsBuild.length > 0) {
    // build:packages is dependency-ordered; run the whole pass once.
    commands.push("npm run build:packages");
  }
  for (const name of affectedList) {
    const pkg = byName.get(name);
    const dir = pkg?.dir ?? name;
    if (
      TOP_LEVEL_WORKSPACES.includes(
        dir as (typeof TOP_LEVEL_WORKSPACES)[number]
      )
    ) {
      commands.push(`cd ${dir} && npm run typecheck && npm test`);
    } else {
      commands.push(`npm run test --workspace=${dir}`);
    }
  }

  return {
    changed: [...changed].sort(),
    affected: affectedList,
    needsBuild,
    unmatched,
    commands
  };
}
