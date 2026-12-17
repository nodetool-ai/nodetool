#!/usr/bin/env node
/**
 * Per-package code health for packages/*: cyclomatic complexity, test
 * coverage, CRAP scores, and anti-slop lint findings, rendered as a static
 * dashboard. `.github/workflows/code-health.yml` runs it nightly and publishes
 * the page under docs.nodetool.ai/code-health/.
 *
 *   node scripts/code-health.mjs coverage [--shard 1/3] [--packages a,b]
 *       Run each package's Vitest suite with V8 coverage and keep its LCOV,
 *       rewritten to repository-relative paths, in .code-health/coverage/.
 *   node scripts/code-health.mjs report [--out <dir>] [--history <file>]
 *       Measure every package, read the LCOV and test results the coverage
 *       step left, and write index.html, data.json, history.json and
 *       summary.md to <dir> (default .code-health/site).
 *
 * Complexity and function spans come from scripts/crap-score.mjs, so a number
 * here matches `npm run crap` for the same function.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { crapScore, functionsInSource, isCppFile, parseLcov, percentForSpan, selectFiles } from "./crap-score.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORK_DIR = join(repoRoot, ".code-health");
const ANTI_SLOP_CONFIG = ".oxlintrc.anti-slop.json";
const HISTORY_LIMIT = 180;
const PACKAGE_TEST_TIMEOUT_MS = 25 * 60 * 1000;
/** Suites with wall-clock budgets that the quality gate also runs one file at a time. */
const SERIAL_PACKAGES = new Set(["game-runtime", "game-renderer", "cli-game"]);

export const COMPLEX_CC = 10;
export const CRAP_THRESHOLD = 30;

// ---------------------------------------------------------------------------
// Packages

/** Every packages/<name> with a package.json and a src/ directory, sorted by name. */
export function listPackages(root = repoRoot) {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(root, "packages", name, "package.json")) && existsSync(join(root, "packages", name, "src")))
    .sort();
}

function sourceFiles(name, root = repoRoot) {
  return selectFiles({ root, positionals: [`packages/${name}/src`], changed: false }).filter((file) => !isCppFile(file));
}

/**
 * Split packages into `count` shards of similar size, weighted by source file
 * count. Largest first into the lightest shard, so the result is stable for a
 * given tree and no shard collects every big suite.
 */
export function assignShards(weights, count) {
  const shards = Array.from({ length: count }, () => ({ weight: 0, names: [] }));
  const ordered = [...weights].sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
  for (const { name, weight } of ordered) {
    const lightest = shards.reduce((best, shard) => (shard.weight < best.weight ? shard : best), shards[0]);
    lightest.weight += Math.max(1, weight);
    lightest.names.push(name);
  }
  return shards.map((shard) => shard.names.sort());
}

export function parseShard(value) {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? "");
  if (!match || Number(match[1]) < 1 || Number(match[1]) > Number(match[2])) {
    throw new Error(`--shard must look like 1/3, got ${value}`);
  }
  return { index: Number(match[1]), count: Number(match[2]) };
}

// ---------------------------------------------------------------------------
// Coverage step

/** Rewrite `SF:` paths in an LCOV report to repository-relative POSIX paths. */
export function relativizeLcov(text, packageDir, root = repoRoot) {
  return text.replace(/^SF:(.+)$/gm, (_, file) => {
    const absolute = resolve(packageDir, file.trim());
    return `SF:${relative(root, absolute).split(sep).join("/")}`;
  });
}

function runPackageCoverage(name) {
  const packageDir = join(repoRoot, "packages", name);
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  const test = manifest.scripts?.test ?? "";
  if (!/run-vitest|vitest/.test(test)) {
    return { status: "no-tests", durationMs: 0 };
  }
  const reportsDir = join(WORK_DIR, "raw", name);
  rmSync(reportsDir, { recursive: true, force: true });
  const started = Date.now();
  // npm appends these to the end of the test script, which is the Vitest call.
  const result = spawnSync(
    "npm",
    [
      "run", "test", "--silent", "--",
      "--coverage.enabled", "--coverage.provider=v8", "--coverage.reporter=lcov",
      `--coverage.reportsDirectory=${reportsDir}`, "--coverage.include=src/**",
      "--coverage.reportOnFailure", "--passWithNoTests"
    ],
    {
      cwd: packageDir,
      stdio: ["ignore", "inherit", "inherit"],
      timeout: PACKAGE_TEST_TIMEOUT_MS,
      env: { ...process.env, ...(SERIAL_PACKAGES.has(name) ? { NODETOOL_TEST_WORKERS: "1" } : {}) }
    }
  );
  const durationMs = Date.now() - started;
  const lcov = join(reportsDir, "lcov.info");
  if (existsSync(lcov)) {
    writeFileSync(join(WORK_DIR, "coverage", `${name}.lcov`), relativizeLcov(readFileSync(lcov, "utf8"), packageDir));
  }
  const status = result.error?.code === "ETIMEDOUT" ? "timeout" : result.status === 0 ? "pass" : "fail";
  return { status, durationMs };
}

function coverageCommand(args) {
  const shard = args.shard ? parseShard(args.shard) : { index: 1, count: 1 };
  let names = args.packages ? args.packages.split(",").map((name) => name.trim()).filter(Boolean) : listPackages();
  if (!args.packages) {
    const weights = names.map((name) => ({ name, weight: sourceFiles(name).length }));
    names = assignShards(weights, shard.count)[shard.index - 1];
  }
  mkdirSync(join(WORK_DIR, "coverage"), { recursive: true });
  mkdirSync(join(WORK_DIR, "tests"), { recursive: true });
  console.log(`code-health: shard ${shard.index}/${shard.count} runs ${names.length} packages: ${names.join(", ")}`);
  for (const name of names) {
    console.log(`::group::coverage ${name}`);
    const outcome = runPackageCoverage(name);
    console.log("::endgroup::");
    console.log(`code-health: ${name} ${outcome.status} in ${(outcome.durationMs / 1000).toFixed(0)}s`);
    writeFileSync(join(WORK_DIR, "tests", `${name}.json`), `${JSON.stringify(outcome)}\n`);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Anti-slop

/**
 * Count anti-slop findings per package and rule from one oxlint JSON report.
 * oxlint's default rules report through the same channel, so only
 * `anti-slop(<rule>)` codes count, as in scripts/anti-slop-ratchet.mjs.
 */
export function groupAntiSlop(report, root = repoRoot) {
  const byPackage = new Map();
  for (const diagnostic of report.diagnostics ?? []) {
    const rule = /^anti-slop\(([a-z-]+)\)$/.exec(diagnostic.code ?? "")?.[1];
    if (!rule || !diagnostic.filename) {
      continue;
    }
    const path = relative(root, resolve(root, diagnostic.filename)).split(sep).join("/");
    const name = /^packages\/([^/]+)\/src\//.exec(path)?.[1];
    if (!name) {
      continue;
    }
    const rules = byPackage.get(name) ?? {};
    rules[rule] = (rules[rule] ?? 0) + 1;
    byPackage.set(name, rules);
  }
  return byPackage;
}

function measureAntiSlop(names) {
  // Explicit paths: oxlint does not expand a glob passed through execFileSync.
  const paths = names.map((name) => `packages/${name}/src`);
  let stdout;
  try {
    stdout = execFileSync("npx", ["oxlint", "--config", ANTI_SLOP_CONFIG, "--format", "json", ...paths], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024
    });
  } catch (error) {
    // oxlint exits 1 whenever it reports anything.
    stdout = error.stdout;
    if (!stdout) {
      throw new Error(`oxlint produced no output: ${error.stderr?.trim() || error.message}`);
    }
  }
  const report = JSON.parse(stdout);
  if (!report.number_of_files) {
    throw new Error("oxlint linted no files, so every package would read as clean. The invocation is broken.");
  }
  return groupAntiSlop(report);
}

// ---------------------------------------------------------------------------
// Metrics

function nonBlankLines(text) {
  let count = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*")) {
      count += 1;
    }
  }
  return count;
}

function percentile(sorted, p) {
  if (sorted.length === 0) {
    return 0;
  }
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function round1(value) {
  return value === null ? null : Math.round(value * 10) / 10;
}

/** Line and branch totals over the LCOV records of `files` (absolute paths). */
export function coverageTotals(records, files) {
  let lines = 0;
  let linesHit = 0;
  let branches = 0;
  let branchesHit = 0;
  for (const file of files) {
    const record = records.get(file);
    if (!record) {
      continue;
    }
    for (const hit of record.lines.values()) {
      lines += 1;
      linesHit += hit;
    }
    for (const onLine of record.branches.values()) {
      for (const hit of onLine.values()) {
        branches += 1;
        branchesHit += hit;
      }
    }
  }
  return { lines, linesHit, branches, branchesHit };
}

/**
 * Health score, 0–100: 40% line coverage, 30% the share of functions at or
 * below CC 10, 30% anti-slop density (0 findings per 1k lines scores 100,
 * 20 or more scores 0). A package without tests scores 0 on coverage.
 */
export function healthScore({ lineCoverage, simpleShare, slopPerKloc }) {
  const coverage = lineCoverage ?? 0;
  const slop = Math.max(0, 100 * (1 - slopPerKloc / 20));
  return Math.round(0.4 * coverage + 0.3 * simpleShare + 0.3 * slop);
}

export function grade(score) {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  if (score >= 40) return "D";
  return "F";
}

function readTestOutcome(name) {
  const path = join(WORK_DIR, "tests", `${name}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { status: "not-run", durationMs: 0 };
}

function readCoverage() {
  const dir = join(WORK_DIR, "coverage");
  const records = new Map();
  if (!existsSync(dir)) {
    return records;
  }
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".lcov")) {
      continue;
    }
    for (const [file, record] of parseLcov(readFileSync(join(dir, entry), "utf8"))) {
      records.set(resolve(repoRoot, file), record);
    }
  }
  return records;
}

function measurePackage(name, records, slop) {
  const files = sourceFiles(name);
  const manifest = JSON.parse(readFileSync(join(repoRoot, "packages", name, "package.json"), "utf8"));
  const tests = readTestOutcome(name);
  const hasCoverage = files.some((file) => records.has(file));
  let sloc = 0;
  const functions = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    sloc += nonBlankLines(source);
    const path = relative(repoRoot, file).split(sep).join("/");
    const record = records.get(file);
    for (const fn of functionsInSource(source, path)) {
      const coverage = hasCoverage ? (record ? percentForSpan(record, fn.line, fn.endLine) : 0) : null;
      functions.push({ ...fn, coverage, crap: crapScore(fn.complexity, coverage) });
    }
  }
  const complexities = functions.map((fn) => fn.complexity).sort((a, b) => a - b);
  const complex = complexities.filter((cc) => cc > COMPLEX_CC).length;
  const totals = coverageTotals(records, files);
  const lineCoverage = hasCoverage && totals.lines > 0 ? (100 * totals.linesHit) / totals.lines : null;
  const branchCoverage = hasCoverage && totals.branches > 0 ? (100 * totals.branchesHit) / totals.branches : null;
  const slopRules = slop.get(name) ?? {};
  const slopTotal = Object.values(slopRules).reduce((sum, count) => sum + count, 0);
  const slopPerKloc = sloc > 0 ? (1000 * slopTotal) / sloc : 0;
  const simpleShare = functions.length > 0 ? (100 * (functions.length - complex)) / functions.length : 100;
  const score = healthScore({ lineCoverage, simpleShare, slopPerKloc });
  const pick = ({ name: fn, file, line, complexity, coverage, crap }) => ({
    name: fn, file, line, complexity, coverage: round1(coverage), crap: round1(crap)
  });
  return {
    name,
    npm: manifest.name ?? name,
    private: manifest.private === true,
    files: files.length,
    sloc,
    functions: functions.length,
    complexity: {
      mean: round1(complexities.reduce((sum, cc) => sum + cc, 0) / Math.max(1, complexities.length)),
      p90: percentile(complexities, 90),
      max: complexities.at(-1) ?? 0,
      complex,
      simpleShare: round1(simpleShare),
      total: complexities.reduce((sum, cc) => sum + cc, 0)
    },
    coverage: {
      lines: round1(lineCoverage),
      branches: round1(branchCoverage),
      linesFound: totals.lines,
      linesHit: totals.linesHit,
      branchesFound: totals.branches,
      branchesHit: totals.branchesHit
    },
    crap: {
      over: functions.filter((fn) => fn.crap !== null && fn.crap > CRAP_THRESHOLD).length,
      worst: functions.filter((fn) => fn.crap !== null).sort((a, b) => b.crap - a.crap).slice(0, 8).map(pick)
    },
    mostComplex: [...functions].sort((a, b) => b.complexity - a.complexity).slice(0, 8).map(pick),
    slop: { total: slopTotal, perKloc: round1(slopPerKloc), rules: slopRules },
    tests,
    score,
    grade: grade(score)
  };
}

export function repoTotals(packages) {
  const sum = (pick) => packages.reduce((total, pkg) => total + pick(pkg), 0);
  const linesFound = sum((pkg) => pkg.coverage.linesFound);
  const branchesFound = sum((pkg) => pkg.coverage.branchesFound);
  const functions = sum((pkg) => pkg.functions);
  const slopRules = {};
  for (const pkg of packages) {
    for (const [rule, count] of Object.entries(pkg.slop.rules)) {
      slopRules[rule] = (slopRules[rule] ?? 0) + count;
    }
  }
  return {
    packages: packages.length,
    files: sum((pkg) => pkg.files),
    sloc: sum((pkg) => pkg.sloc),
    functions,
    meanComplexity: round1(sum((pkg) => pkg.complexity.total) / Math.max(1, functions)),
    complex: sum((pkg) => pkg.complexity.complex),
    crapOver: sum((pkg) => pkg.crap.over),
    lineCoverage: linesFound > 0 ? round1((100 * sum((pkg) => pkg.coverage.linesHit)) / linesFound) : null,
    branchCoverage: branchesFound > 0 ? round1((100 * sum((pkg) => pkg.coverage.branchesHit)) / branchesFound) : null,
    slop: sum((pkg) => pkg.slop.total),
    slopRules,
    untested: packages.filter((pkg) => pkg.coverage.lines === null).length,
    failing: packages.filter((pkg) => pkg.tests.status === "fail" || pkg.tests.status === "timeout").length,
    score: Math.round(sum((pkg) => pkg.score * Math.max(1, pkg.sloc)) / Math.max(1, sum((pkg) => Math.max(1, pkg.sloc))))
  };
}

/** Append this run to the history, one point per commit, newest last. */
export function appendHistory(history, data, limit = HISTORY_LIMIT) {
  const point = {
    date: data.generatedAt,
    sha: data.commit,
    totals: {
      score: data.totals.score,
      lineCoverage: data.totals.lineCoverage,
      branchCoverage: data.totals.branchCoverage,
      meanComplexity: data.totals.meanComplexity,
      complex: data.totals.complex,
      slop: data.totals.slop,
      sloc: data.totals.sloc
    },
    packages: Object.fromEntries(
      data.packages.map((pkg) => [pkg.name, { score: pkg.score, lines: pkg.coverage.lines, slop: pkg.slop.total, cc: pkg.complexity.mean }])
    )
  };
  const kept = (Array.isArray(history) ? history : []).filter((entry) => entry.sha !== point.sha);
  return [...kept, point].slice(-limit);
}

// ---------------------------------------------------------------------------
// Output

function fmt(value, suffix = "") {
  return value === null || value === undefined ? "–" : `${value}${suffix}`;
}

function delta(current, previous, suffix = "") {
  if (current === null || previous === null || previous === undefined) {
    return "";
  }
  const diff = Math.round((current - previous) * 10) / 10;
  return diff === 0 ? " (±0)" : ` (${diff > 0 ? "+" : ""}${diff}${suffix})`;
}

export function summaryMarkdown(data, previous, pagesUrl) {
  const t = data.totals;
  const p = previous?.totals ?? {};
  const lines = [
    `## Code health: packages/*`,
    "",
    pagesUrl ? `Dashboard: ${pagesUrl}` : "",
    "",
    `| metric | value |`,
    `|---|---:|`,
    `| Health score (SLOC-weighted) | ${t.score}${delta(t.score, p.score)} |`,
    `| Line coverage | ${fmt(t.lineCoverage, "%")}${delta(t.lineCoverage, p.lineCoverage, " pt")} |`,
    `| Branch coverage | ${fmt(t.branchCoverage, "%")}${delta(t.branchCoverage, p.branchCoverage, " pt")} |`,
    `| Mean cyclomatic complexity | ${t.meanComplexity}${delta(t.meanComplexity, p.meanComplexity)} |`,
    `| Functions with CC > ${COMPLEX_CC} | ${t.complex}${delta(t.complex, p.complex)} |`,
    `| Functions with CRAP > ${CRAP_THRESHOLD} | ${t.crapOver} |`,
    `| Anti-slop findings | ${t.slop}${delta(t.slop, p.slop)} |`,
    `| Packages without coverage | ${t.untested} of ${t.packages} |`,
    `| Packages with failing tests | ${t.failing} |`,
    "",
    `### Lowest scores`,
    "",
    `| package | grade | score | line cov | mean CC | CC > ${COMPLEX_CC} | anti-slop |`,
    `|---|:-:|---:|---:|---:|---:|---:|`
  ];
  const row = (pkg) =>
    `| \`${pkg.name}\` | ${pkg.grade} | ${pkg.score} | ${fmt(pkg.coverage.lines, "%")} | ${pkg.complexity.mean} | ${pkg.complexity.complex} | ${pkg.slop.total} |`;
  const ordered = [...data.packages].sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  lines.push(...ordered.slice(0, 10).map(row));
  lines.push("", `<details><summary>All ${data.packages.length} packages</summary>`, "");
  lines.push(`| package | grade | score | line cov | mean CC | CC > ${COMPLEX_CC} | anti-slop |`, `|---|:-:|---:|---:|---:|---:|---:|`);
  lines.push(...[...data.packages].sort((a, b) => a.name.localeCompare(b.name)).map(row));
  lines.push("", "</details>", "");
  return lines.filter((line, index, all) => !(line === "" && all[index - 1] === "")).join("\n");
}

/** Inline the data into the template. `<` is escaped so no value can close the script element. */
export function renderDashboard(template, data, history) {
  const json = JSON.stringify({ data, history })
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return template.replace("/*__CODE_HEALTH_DATA__*/null", () => json);
}

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function reportCommand(args) {
  const out = resolve(repoRoot, args.out ?? join(WORK_DIR, "site"));
  const names = listPackages();
  const records = readCoverage();
  const slop = measureAntiSlop(names);
  const packages = names.map((name) => measurePackage(name, records, slop));
  const data = {
    generatedAt: new Date().toISOString(),
    commit: process.env.GITHUB_SHA ?? git(["rev-parse", "HEAD"]),
    repository: process.env.GITHUB_REPOSITORY ?? "nodetool-ai/nodetool",
    runUrl: process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null,
    thresholds: { complex: COMPLEX_CC, crap: CRAP_THRESHOLD },
    totals: repoTotals(packages),
    packages
  };
  const previousHistory = args.history && existsSync(args.history) ? JSON.parse(readFileSync(args.history, "utf8")) : [];
  const previous = previousHistory.filter((entry) => entry.sha !== data.commit).at(-1) ?? null;
  const history = appendHistory(previousHistory, data);
  const template = readFileSync(join(repoRoot, "scripts", "code-health", "dashboard.html"), "utf8");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "index.html"), renderDashboard(template, data, history));
  writeFileSync(join(out, "data.json"), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(out, "history.json"), `${JSON.stringify(history)}\n`);
  writeFileSync(join(out, "summary.md"), summaryMarkdown(data, previous, args.pagesUrl ?? null));
  console.log(
    `code-health: ${packages.length} packages, ${data.totals.functions} functions, ` +
      `line coverage ${fmt(data.totals.lineCoverage, "%")}, ${data.totals.slop} anti-slop findings. Wrote ${relative(repoRoot, out) || out}/`
  );
  return 0;
}

// ---------------------------------------------------------------------------
// CLI

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const args = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    const key = { "--shard": "shard", "--packages": "packages", "--out": "out", "--history": "history", "--pages-url": "pagesUrl" }[flag];
    if (!key || rest[i + 1] === undefined) {
      throw new Error(`Unknown or incomplete option: ${flag}`);
    }
    args[key] = rest[i + 1];
    i += 1;
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.command === "coverage") {
    return coverageCommand(args);
  }
  if (args.command === "report") {
    return reportCommand(args);
  }
  console.error("Usage: node scripts/code-health.mjs coverage [--shard i/n] [--packages a,b] | report [--out dir] [--history file] [--pages-url url]");
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`code-health: ${error.message}`);
    process.exitCode = 1;
  }
}
