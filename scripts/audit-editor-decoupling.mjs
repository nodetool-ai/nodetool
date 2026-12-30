#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  collectModuleDependencies,
  createModuleResolver,
  discoverBrowserPackages,
  fromRoot,
  inspectFileDecoupling,
  isEmotionModule,
  isMuiCoreModule,
  isMuiIconModule,
  listDirectorySourceFiles,
  listPackageSourceFiles,
  packageName,
  packagesByLayer,
  parseSourceFile,
  parseTsConfig,
  readMuiReexportSymbols,
  slash
} from "./lib/editor-ast.mjs";
import { checkF3ExportParity, isReservedF1Library, matchingExport, webAliasPattern } from "./lib/editor-packages.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE_PATH = "scripts/editor-architecture-baseline.json";

export const RATCHET_DIMENSIONS = [
  "muiCoreBindings",
  "muiIconBindings",
  "emotionImports",
  "emotionPragmas",
  "sxDynamic",
  "sxStatic",
  "muiClassSelectors",
  "muiSlotProps",
  "rawBarrelImports",
  "staticInlineStyles",
  "rawPortals",
  "legacyUiImports",
  "webOnlyAliasRefs",
  "crossEditorHost",
  "creativeCanvasHostRefs"
];

const DIMENSION_SET = new Set(RATCHET_DIMENSIONS);

function isNormalizedRelPath(path) {
  return typeof path === "string" &&
    path.length > 0 &&
    !path.includes("\\") &&
    !path.startsWith("./") &&
    !path.startsWith("/") &&
    !path.includes("//");
}

function addCount(files, relPath, dimension, delta) {
  if (!delta) { return; }
  const row = files[relPath] ?? (files[relPath] = {});
  row[dimension] = (row[dimension] ?? 0) + delta;
}

function sortBaseline(baseline) {
  const sortedFiles = {};
  for (const file of Object.keys(baseline.files).sort()) {
    const row = baseline.files[file];
    const sortedRow = {};
    for (const dim of Object.keys(row).sort()) {
      if (row[dim] > 0) { sortedRow[dim] = row[dim]; }
    }
    if (Object.keys(sortedRow).length > 0) {
      sortedFiles[file] = sortedRow;
    }
  }
  return {
    version: 1,
    files: sortedFiles,
    tsconfigEmotion: [...new Set(baseline.tsconfigEmotion)].sort()
  };
}

export function validateBaseline(baseline, label = "baseline") {
  if (!baseline || typeof baseline !== "object" || Array.isArray(baseline)) {
    throw new Error(`Invalid ${label}: expected object`);
  }
  const topKeys = Object.keys(baseline);
  for (const key of topKeys) {
    if (key !== "version" && key !== "files" && key !== "tsconfigEmotion") {
      throw new Error(`Invalid ${label}: unknown top-level key "${key}"`);
    }
  }
  if (baseline.version !== 1) {
    throw new Error(`Invalid ${label}: expected version 1`);
  }
  if (!baseline.files || typeof baseline.files !== "object" || Array.isArray(baseline.files)) {
    throw new Error(`Invalid ${label}: expected files object`);
  }
  for (const [file, row] of Object.entries(baseline.files)) {
    if (!isNormalizedRelPath(file)) {
      throw new Error(`Invalid ${label}: unnormalized path "${file}"`);
    }
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length === 0) {
      throw new Error(`Invalid ${label}: empty or invalid row for "${file}"`);
    }
    for (const [dim, count] of Object.entries(row)) {
      if (!DIMENSION_SET.has(dim)) {
        throw new Error(`Invalid ${label}: unknown dimension "${dim}" on "${file}"`);
      }
      if (!Number.isSafeInteger(count) || count < 1) {
        throw new Error(`Invalid ${label}: expected positive integer for "${file}" "${dim}", got ${count}`);
      }
    }
  }
  if (!Array.isArray(baseline.tsconfigEmotion)) {
    throw new Error(`Invalid ${label}: expected tsconfigEmotion array`);
  }
  const seenConfigs = new Set();
  for (const cfg of baseline.tsconfigEmotion) {
    if (!isNormalizedRelPath(cfg)) {
      throw new Error(`Invalid ${label}: unnormalized tsconfigEmotion path "${cfg}"`);
    }
    if (seenConfigs.has(cfg)) {
      throw new Error(`Invalid ${label}: duplicate tsconfigEmotion entry "${cfg}"`);
    }
    seenConfigs.add(cfg);
  }
}

function editorHostOwner(relPath) {
  if (!relPath.startsWith("web/src/editor_host/")) { return undefined; }
  const rest = relPath.slice("web/src/editor_host/".length);
  const slashIdx = rest.indexOf("/");
  if (slashIdx === -1) { return undefined; }
  return rest.slice(0, slashIdx).toLowerCase();
}

function isWebOnlyAliasSpecifier(packages, spec) {
  const name = packageName(spec);
  const pkg = packages.get(name);
  if (pkg?.layer !== "F3") { return false; }
  if (!spec.startsWith(name + "/")) { return false; }
  const subpath = "." + spec.slice(name.length);
  const exportsMap = pkg.manifest.exports;
  if (!exportsMap || typeof exportsMap !== "object") { return false; }
  const key = matchingExport(exportsMap, subpath);
  return Boolean(key && webAliasPattern(key, exportsMap[key]));
}

function scanUiDeclarationLeaks(root, packages) {
  const uiPkg = [...packages.values()].find((pkg) => pkg.layer === "F1");
  if (!uiPkg) { return { built: false, total: 0, files: {} }; }
  const distDir = join(root, uiPkg.dir, "dist");
  if (!existsSync(distDir)) { return { built: false, total: 0, files: {} }; }
  const dtsFiles = ts.sys.readDirectory(distDir, [".d.ts"], ["**/node_modules/**"]).sort();
  const legacyFile = slash(join(uiPkg.dir, "dist/legacy.d.ts"));
  const legacyPrefix = slash(join(uiPkg.dir, "dist/legacy/"));
  const files = {};
  let total = 0;
  for (const absPath of dtsFiles) {
    const rel = fromRoot(root, absPath);
    if (rel === legacyFile || rel.startsWith(legacyPrefix)) { continue; }
    const sf = parseSourceFile(absPath);
    const deps = collectModuleDependencies(sf, { includeMocks: false });
    let count = 0;
    for (const dep of deps) {
      if (isMuiCoreModule(dep.specifier) || isMuiIconModule(dep.specifier) || isEmotionModule(dep.specifier)) {
        count++;
      }
    }
    if (count > 0) {
      files[rel] = count;
      total += count;
    }
  }
  return { built: true, total, files };
}

export function auditEditorDecoupling(root = repoRoot) {
  const packages = discoverBrowserPackages(root);
  const muiReexportSymbols = readMuiReexportSymbols(root);
  const files = {};
  const tsconfigEmotion = [];
  const violations = [];
  let inspectedFiles = 0;

  // 1. Scan F2 and F3 packages (manifests, production sources + tsconfigEmotion)
  const uiEditorPackages = packagesByLayer(root, ["F2", "F3"]);
  for (const pkg of uiEditorPackages) {
    const manifestRel = slash(join(pkg.dir, "package.json"));
    const declaredDeps = new Set([
      ...Object.keys(pkg.manifest.dependencies ?? {}),
      ...Object.keys(pkg.manifest.optionalDependencies ?? {}),
      ...Object.keys(pkg.manifest.peerDependencies ?? {})
    ]);
    for (const dep of declaredDeps) {
      if (dep === "@nodetool-ai/ui-mui-compat") {
        violations.push(`${manifestRel}: F5-only compatibility package declared in ${pkg.layer} (${dep})`);
      } else if (isReservedF1Library(dep)) {
        violations.push(`${manifestRel}: F1-only UI/icon/positioning library declared in ${pkg.layer} (${dep})`);
      }
    }
    if (pkg.layer === "F3") {
      for (const message of checkF3ExportParity(pkg.manifest)) {
        violations.push(`${manifestRel}: ${message}`);
      }
    }

    const tsconfigRel = slash(join(pkg.dir, "tsconfig.json"));
    const parsedConfig = parseTsConfig(join(root, tsconfigRel));
    if (parsedConfig?.options?.jsxImportSource === "@emotion/react") {
      tsconfigEmotion.push(tsconfigRel);
    }
    const sources = listPackageSourceFiles(root, pkg.dir, { includeTests: false });
    for (const source of sources) {
      const rel = fromRoot(root, source);
      const { metrics } = inspectFileDecoupling(source, { muiReexportSymbols });
      inspectedFiles++;
      if (metrics.reservedF1Imports > 0) {
        violations.push(`${rel}: F1-only UI/icon/positioning library imported in ${pkg.layer} (${metrics.reservedF1Imports})`);
      }
      for (const dim of RATCHET_DIMENSIONS) {
        if (metrics[dim]) { addCount(files, rel, dim, metrics[dim]); }
      }
    }
  }

  // 2. Scan web/src/editor_host/** (framework/styling + direct & transitive cross-editor-host edges)
  const hasWeb = existsSync(join(root, "web"));
  const webResolver = hasWeb ? createModuleResolver(root, "web") : undefined;
  const hostFiles = listDirectorySourceFiles(root, "web/src/editor_host", { includeTests: false });

  const hostDepsByFile = new Map();
  for (const source of hostFiles) {
    const rel = fromRoot(root, source);
    const { metrics, dependencies } = inspectFileDecoupling(source, { muiReexportSymbols });
    inspectedFiles++;
    for (const dim of RATCHET_DIMENSIONS) {
      if (metrics[dim]) { addCount(files, rel, dim, metrics[dim]); }
    }
    const resolvedTargets = dependencies.map((dep) => ({
      specifier: dep.specifier,
      target: webResolver.lookup(source, dep.specifier)
    }));
    hostDepsByFile.set(rel, resolvedTargets);
  }

  // Compute transitive editor ownership for root-level web/src/editor_host/* adapters
  // with cycle protection so multi-hop chains (sketch/A -> bridge -> again -> timeline/B)
  // are detected without infinite recursion on cyclic adapters.
  const rootAdapterOwnersCache = new Map();
  const resolveRootAdapterOwners = (start) => {
    if (rootAdapterOwnersCache.has(start)) { return rootAdapterOwnersCache.get(start); }
    const owners = new Set();
    const visited = new Set([start]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const current = queue[i];
      for (const { target } of hostDepsByFile.get(current) ?? []) {
        const targetOwner = editorHostOwner(target);
        if (targetOwner) {
          owners.add(targetOwner);
        } else if (hostDepsByFile.has(target) && !visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }
    }
    rootAdapterOwnersCache.set(start, owners);
    return owners;
  };

  for (const [rel, resolvedTargets] of hostDepsByFile) {
    const owner = editorHostOwner(rel);
    if (!owner) { continue; }
    for (const { target } of resolvedTargets) {
      const targetOwner = editorHostOwner(target);
      if (targetOwner && targetOwner !== owner) {
        addCount(files, rel, "crossEditorHost", 1);
      } else if (!targetOwner && hostDepsByFile.has(target)) {
        const bridged = resolveRootAdapterOwners(target);
        if ([...bridged].some((other) => other !== owner)) {
          addCount(files, rel, "crossEditorHost", 1);
        }
      }
    }
  }

  // 3. Scan web/src/components/creative_canvas/** -> web/src/editor_host/*
  const creativeCanvasFiles = listDirectorySourceFiles(
    root,
    "web/src/components/creative_canvas",
    { includeTests: false }
  );
  for (const source of creativeCanvasFiles) {
    const rel = fromRoot(root, source);
    const sf = parseSourceFile(source);
    const deps = collectModuleDependencies(sf, { includeMocks: false });
    inspectedFiles++;
    for (const dep of deps) {
      const target = webResolver.lookup(source, dep.specifier);
      if (target.startsWith("web/src/editor_host/")) {
        addCount(files, rel, "creativeCanvasHostRefs", 1);
      }
    }
  }

  // 4. Shim-independent F3 web-only wildcard alias scan across web/src (prod + tests/mocks/stories) & web/tests
  const f3WithAliases = [...packages.values()].filter(({ layer, manifest }) =>
    layer === "F3" &&
    manifest.exports &&
    typeof manifest.exports === "object" &&
    Object.entries(manifest.exports).some(([key, entry]) => Boolean(webAliasPattern(key, entry)))
  );
  if (f3WithAliases.length > 0 && hasWeb) {
    const aliasPrefixes = f3WithAliases.map(({ name }) => name + "/");
    const candidateFiles = [
      ...listDirectorySourceFiles(root, "web/src", { includeTests: true }),
      ...listDirectorySourceFiles(root, "web/tests", { includeTests: true })
    ];
    for (const source of candidateFiles) {
      const text = readFileSync(source, "utf8");
      if (!aliasPrefixes.some((prefix) => text.includes(prefix))) { continue; }
      const rel = fromRoot(root, source);
      const sf = parseSourceFile(source, text);
      const deps = collectModuleDependencies(sf, { includeMocks: true });
      for (const dep of deps) {
        if (isWebOnlyAliasSpecifier(packages, dep.specifier)) {
          addCount(files, rel, "webOnlyAliasRefs", 1);
        }
      }
    }
  }

  // 5. Scan emitted packages/ui/dist/**/*.d.ts outside legacy for MUI/Emotion leakage (W0-24)
  const uiDts = scanUiDeclarationLeaks(root, packages);

  const baseline = sortBaseline({ version: 1, files, tsconfigEmotion });
  const totals = Object.fromEntries(RATCHET_DIMENSIONS.map((dim) => [dim, 0]));
  for (const row of Object.values(baseline.files)) {
    for (const [dim, count] of Object.entries(row)) {
      totals[dim] += count;
    }
  }

  return {
    inspectedFiles,
    baseline,
    uiDtsLeakFiles: uiDts.files,
    summary: {
      filesWithEntries: Object.keys(baseline.files).length,
      tsconfigEmotionCount: baseline.tsconfigEmotion.length,
      uiDtsBuilt: uiDts.built,
      uiDtsLeaks: uiDts.total,
      uiDtsLeakFileCount: Object.keys(uiDts.files).length,
      totals
    },
    violations
  };
}

function dimensionTotals(baseline) {
  const totals = Object.fromEntries(RATCHET_DIMENSIONS.map((dim) => [dim, 0]));
  for (const row of Object.values(baseline.files)) {
    for (const [dim, count] of Object.entries(row)) {
      totals[dim] += count;
    }
  }
  return totals;
}

/**
 * Compare `next` against `prev` with:
 * - rename-aware move accounting (`renames`: Map<newPath, oldPath>) when total
 *   repo count for that dimension does not increase
 * - B1 same-file transfer (`muiCoreBindings` -> `legacyUiImports` when sum does not increase)
 * - optional stale-entry checking (`checkStale: true` for current-vs-checked-in)
 */
export function compareBaselines(next, prev, { checkStale = false, renames = new Map() } = {}) {
  validateBaseline(next, "current");
  validateBaseline(prev, "baseline");
  const errors = [];
  const nextTotals = dimensionTotals(next);
  const prevTotals = dimensionTotals(prev);

  // Compute remaining unused budget on renamed source files.
  const renameCredit = new Map();
  for (const [newPath, oldPath] of renames) {
    const oldPrev = prev.files[oldPath];
    if (!oldPrev) { continue; }
    const oldNext = next.files[oldPath] ?? {};
    const credit = {};
    for (const [dim, prevVal] of Object.entries(oldPrev)) {
      const dropped = Math.max(0, prevVal - (oldNext[dim] ?? 0));
      if (dropped > 0 && nextTotals[dim] <= prevTotals[dim]) {
        credit[dim] = dropped;
      }
    }
    if (Object.keys(credit).length > 0) {
      renameCredit.set(newPath, credit);
    }
  }

  for (const [file, row] of Object.entries(next.files)) {
    const prevRow = prev.files[file] ?? {};
    const movedRow = renameCredit.get(file) ?? {};
    const allowedCore = (prevRow.muiCoreBindings ?? 0) + (movedRow.muiCoreBindings ?? 0);
    const allowedLegacy = (prevRow.legacyUiImports ?? 0) + (movedRow.legacyUiImports ?? 0);
    const nextCore = row.muiCoreBindings ?? 0;
    const nextLegacy = row.legacyUiImports ?? 0;

    for (const [dim, count] of Object.entries(row)) {
      const limit = (prevRow[dim] ?? 0) + (movedRow[dim] ?? 0);
      if (count <= limit) { continue; }
      // B1: permit same-file transfer from muiCoreBindings -> legacyUiImports when per-file and repo-wide sums do not increase.
      if (dim === "legacyUiImports" &&
          nextCore <= allowedCore &&
          nextCore + nextLegacy <= allowedCore + allowedLegacy &&
          nextTotals.muiCoreBindings + nextTotals.legacyUiImports <=
            prevTotals.muiCoreBindings + prevTotals.legacyUiImports) {
        continue;
      }
      errors.push(`${file}: ${dim} grew (${count} > ${limit})`);
    }
  }

  const prevTsconfigs = new Set(prev.tsconfigEmotion);
  for (const cfg of next.tsconfigEmotion) {
    if (!prevTsconfigs.has(cfg)) {
      errors.push(`${cfg}: new Emotion jsxImportSource in tsconfig`);
    }
  }

  if (checkStale) {
    for (const [file, prevRow] of Object.entries(prev.files)) {
      const nextRow = next.files[file];
      if (!nextRow) {
        errors.push(`stale baseline entry: ${file} (no remaining entries)`);
        continue;
      }
      for (const [dim, prevCount] of Object.entries(prevRow)) {
        const nextCount = nextRow[dim] ?? 0;
        if (nextCount < prevCount) {
          errors.push(`stale baseline entry: ${file} ${dim} (${nextCount} < ${prevCount})`);
        }
      }
    }
    const nextTsconfigs = new Set(next.tsconfigEmotion);
    for (const cfg of prev.tsconfigEmotion) {
      if (!nextTsconfigs.has(cfg)) {
        errors.push(`stale tsconfigEmotion entry: ${cfg}`);
      }
    }
  }

  return errors;
}

export function detectGitRenames(root, baseRef) {
  const renames = new Map();
  if (!baseRef) { return renames; }
  const mergeBase = spawnSync("git", ["merge-base", "HEAD", baseRef], {
    cwd: root, encoding: "utf8"
  });
  if (mergeBase.status !== 0) { return renames; }
  const sha = mergeBase.stdout.trim();
  const diff = spawnSync(
    "git",
    ["diff", "-M", "--diff-filter=R", "--name-status", "-z", sha],
    { cwd: root, encoding: "utf8" }
  );
  if (diff.status !== 0 || !diff.stdout) { return renames; }
  const tokens = diff.stdout.split("\0");
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    const status = tokens[i];
    const oldPath = tokens[i + 1];
    const newPath = tokens[i + 2];
    if (status.startsWith("R") && oldPath && newPath) {
      renames.set(slash(newPath), slash(oldPath));
    }
  }
  return renames;
}

export function loadBaseBaseline(root, baseRef, relPath = BASELINE_PATH) {
  let mergeBase;
  try {
    mergeBase = execFileSync("git", ["merge-base", "HEAD", baseRef], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  } catch (error) {
    throw new Error(`Failed to resolve merge-base for --base "${baseRef}": ${error.message}`);
  }
  const listed = execFileSync("git", ["ls-tree", "--name-only", mergeBase, "--", relPath], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim();
  if (!listed) { return undefined; }
  const raw = execFileSync("git", ["show", `${mergeBase}:${relPath}`], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  });
  const parsed = JSON.parse(raw);
  validateBaseline(parsed, `base(${baseRef})`);
  return parsed;
}

export function mergeScopedBaseline(existing, fresh, scopePrefix) {
  if (!scopePrefix) { return fresh; }
  const normalized = slash(scopePrefix).replace(/^\.\//, "").replace(/\/$/, "");
  const matchesScope = (file) => file === normalized || file.startsWith(normalized + "/");
  const mergedFiles = {};
  for (const [file, row] of Object.entries(existing.files)) {
    if (!matchesScope(file)) { mergedFiles[file] = row; }
  }
  for (const [file, row] of Object.entries(fresh.files)) {
    if (matchesScope(file)) { mergedFiles[file] = row; }
  }
  const mergedTsconfigs = [
    ...existing.tsconfigEmotion.filter((cfg) => !matchesScope(cfg)),
    ...fresh.tsconfigEmotion.filter((cfg) => matchesScope(cfg))
  ];
  return sortBaseline({ version: 1, files: mergedFiles, tsconfigEmotion: mergedTsconfigs });
}

function printScorecard(report) {
  console.log(`Editor decoupling audit inspected ${report.inspectedFiles} files (${report.summary.filesWithEntries} baselined files)`);
  for (const dim of RATCHET_DIMENSIONS) {
    console.log(`  ${dim}: ${report.summary.totals[dim]}`);
  }
  console.log(`  tsconfigEmotion: ${report.summary.tsconfigEmotionCount} (${report.baseline.tsconfigEmotion.join(", ") || "none"})`);
  const dtsLabel = report.summary.uiDtsBuilt
    ? `${report.summary.uiDtsLeaks} (${report.summary.uiDtsLeakFileCount} files)`
    : "0 (packages/ui/dist not built)";
  console.log(`  uiDtsLeaks: ${dtsLabel}`);
  if (report.violations.length > 0) {
    console.error("Hard violations:");
    for (const v of report.violations) { console.error("  " + v); }
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      json: { type: "boolean" },
      report: { type: "boolean" },
      "check-baseline": { type: "boolean" },
      "update-baseline": { type: "boolean" },
      "bootstrap-baseline": { type: "boolean" },
      base: { type: "string" },
      package: { type: "string" },
      baseline: { type: "string" },
      root: { type: "string" }
    }
  });

  const targetRoot = values.root ? resolve(values.root) : repoRoot;
  const baselineFile = values.baseline ?? BASELINE_PATH;
  const baselineAbs = resolve(targetRoot, baselineFile);

  if (values["bootstrap-baseline"] && values["update-baseline"]) {
    console.error("Cannot combine --bootstrap-baseline and --update-baseline");
    process.exitCode = 1;
    return;
  }

  if (values["bootstrap-baseline"] && existsSync(baselineAbs)) {
    console.error(`Refusing to overwrite existing baseline with --bootstrap-baseline: ${baselineFile} (use --update-baseline)`);
    process.exitCode = 1;
    return;
  }

  const report = auditEditorDecoupling(targetRoot);

  if (values["bootstrap-baseline"] || values["update-baseline"]) {
    if (report.violations.length > 0) {
      for (const v of report.violations) { console.error(v); }
      process.exitCode = 1;
      return;
    }
    let nextBaseline = report.baseline;
    try {
      if (values.package && existsSync(baselineAbs)) {
        const existing = JSON.parse(readFileSync(baselineAbs, "utf8"));
        validateBaseline(existing, baselineFile);
        nextBaseline = mergeScopedBaseline(existing, report.baseline, values.package);
      }
      validateBaseline(nextBaseline, baselineFile);
      if (values.base) {
        const baseBaseline = loadBaseBaseline(targetRoot, values.base, baselineFile);
        if (baseBaseline) {
          const renames = detectGitRenames(targetRoot, values.base);
          const inflation = compareBaselines(nextBaseline, baseBaseline, { checkStale: false, renames });
          if (inflation.length > 0) {
            console.error(inflation.map((msg) => `baseline inflation vs ${values.base}: ${msg}`).join("\n"));
            process.exitCode = 1;
            return;
          }
        }
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
    writeFileSync(baselineAbs, JSON.stringify(nextBaseline, null, 2) + "\n");
    if (values.json) {
      console.log(JSON.stringify({ ...report, baseline: nextBaseline }, null, 2));
    } else {
      console.log(`Wrote ${baselineFile} (${Object.keys(nextBaseline.files).length} files)`);
    }
    return;
  }

  // Run baseline & merge-base validation BEFORE formatting --json output (W0-3).
  const runCheck = Boolean(values["check-baseline"] || values.base);
  const errors = [...report.violations];
  if (runCheck) {
    if (!existsSync(baselineAbs)) {
      errors.push(`Missing baseline file: ${baselineFile}`);
    } else {
      try {
        const checkedIn = JSON.parse(readFileSync(baselineAbs, "utf8"));
        const renames = values.base ? detectGitRenames(targetRoot, values.base) : new Map();
        errors.push(...compareBaselines(report.baseline, checkedIn, { checkStale: true }));
        if (values.base) {
          const baseBaseline = loadBaseBaseline(targetRoot, values.base, baselineFile);
          if (baseBaseline) {
            errors.push(
              ...compareBaselines(checkedIn, baseBaseline, { checkStale: false, renames })
                .map((msg) => `baseline inflation vs ${values.base}: ${msg}`)
            );
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  }

  if (values.json) {
    const payload = runCheck ? { ...report, errors } : report;
    console.log(JSON.stringify(payload, null, 2));
    if (errors.length > 0) { process.exitCode = 1; }
    return;
  }

  if (runCheck) {
    if (values.report) { printScorecard(report); }
    if (errors.length > 0) {
      console.error(errors.join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`Editor decoupling baseline passed (${report.summary.filesWithEntries} baselined files, 0 regressions)`);
    }
    return;
  }

  printScorecard(report);
  if (errors.length > 0) { process.exitCode = 1; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
