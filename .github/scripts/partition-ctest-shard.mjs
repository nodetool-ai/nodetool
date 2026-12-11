#!/usr/bin/env node
/**
 * Deterministically partition a CTest suite across parallel CI shards and
 * optionally check whether a labeled slice only invokes a single built target.
 *
 * Shard mode:
 *   node .github/scripts/partition-ctest-shard.mjs \
 *     --build native/timeline/build-ci \
 *     [--label <regex>] [--exclude-label <regex>] [--filter <regex>] \
 *     --shard <index>/<total> [--github-output]
 *
 * Target-check mode:
 *   node .github/scripts/partition-ctest-shard.mjs \
 *     --build native/timeline/build-ci \
 *     [--label <regex>] [--exclude-label <regex>] \
 *     --check-only-target nodetool-timeline [--github-output]
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Parse a 1-based `<index>/<total>` shard specification. */
export function parseShardSpec(spec) {
  if (typeof spec !== "string" || !/^\d+\/\d+$/.test(spec)) {
    throw new Error(`Invalid --shard specification ${JSON.stringify(spec)}: expected <index>/<total>`);
  }
  const [indexText, totalText] = spec.split("/");
  const index = Number(indexText);
  const total = Number(totalText);
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Out-of-range --shard specification ${JSON.stringify(spec)}: require 1 <= index <= total`);
  }
  return { index, total };
}

/** Escape a literal test name for a CTest `-R` regular expression. */
export function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Build an exact-match CTest `-R` regular expression, or "" for an empty set. */
export function ctestRegex(names) {
  if (names.length === 0) return "";
  return `^(${names.map(escapeRegex).join("|")})$`;
}

/** Read one named property from a `ctest --show-only=json-v1` test entry. */
export function extractProperty(test, name) {
  const properties = test?.properties ?? [];
  return properties.find((prop) => prop.name === name)?.value;
}

/** Return a test's labels as a string array. */
export function testLabels(test) {
  const value = extractProperty(test, "LABELS");
  return Array.isArray(value) ? value : [];
}

/**
 * Filter raw CTest test entries using CTest's `-L`, `-LE`, and `-R` semantics
 * directly on each test's own labels and name (without fixture expansion).
 */
export function filterTests(tests, { label = "", excludeLabel = "", filter = "" } = {}) {
  const includeLabelRe = label ? new RegExp(label) : null;
  const excludeLabelRe = excludeLabel ? new RegExp(excludeLabel) : null;
  const nameFilterRe = filter ? new RegExp(filter) : null;

  return tests.filter((test) => {
    const labels = testLabels(test);
    if (includeLabelRe && !labels.some((entry) => includeLabelRe.test(entry))) {
      return false;
    }
    if (excludeLabelRe && labels.some((entry) => excludeLabelRe.test(entry))) {
      return false;
    }
    if (nameFilterRe && !nameFilterRe.test(test.name)) {
      return false;
    }
    return true;
  });
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function shardSortRank(test) {
  const runSerial = extractProperty(test, "RUN_SERIAL") === true;
  const resourceLock = extractProperty(test, "RESOURCE_LOCK");
  const locks = Array.isArray(resourceLock) ? [...resourceLock].sort(compareStrings) : [];
  const labels = testLabels(test);
  const isPerf = labels.includes("perf");
  const rawTimeout = extractProperty(test, "TIMEOUT");
  const timeout = typeof rawTimeout === "number" && Number.isFinite(rawTimeout) ? rawTimeout : 0;

  if (runSerial) {
    return { tier: 0, perfRank: isPerf ? 0 : 1, timeout, lockKey: "", name: test.name };
  }
  if (locks.length > 0) {
    return { tier: 1, perfRank: 1, timeout, lockKey: locks.join(","), name: test.name };
  }
  return { tier: 2, perfRank: 1, timeout: 0, lockKey: "", name: test.name };
}

/**
 * Deterministically order tests so round-robin sharding splits serial tests,
 * resource-locked tests, and parallel tests evenly across shards.
 */
export function sortForBalancedSharding(tests) {
  return [...tests].sort((left, right) => {
    const a = shardSortRank(left);
    const b = shardSortRank(right);
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 0) {
      if (a.perfRank !== b.perfRank) return a.perfRank - b.perfRank;
      if (a.timeout !== b.timeout) return b.timeout - a.timeout;
    }
    if (a.tier === 1 && a.lockKey !== b.lockKey) {
      return compareStrings(a.lockKey, b.lockKey);
    }
    return compareStrings(a.name, b.name);
  });
}

/**
 * Partition `tests` deterministically into `total` disjoint, complete shards
 * and return the slice belonging to 1-based `index`.
 */
export function partitionTests(tests, index, total) {
  parseShardSpec(`${index}/${total}`);
  const ordered = sortForBalancedSharding(tests);
  return ordered.filter((_, position) => (position % total) + 1 === index);
}

/**
 * Return true iff `tests` is non-empty, references at least one path inside
 * `buildDir`, and every build-directory path referenced across all test
 * commands is `<buildDir>/<targetName>`.
 */
export function usesOnlyTarget(tests, buildDir, targetName) {
  if (!Array.isArray(tests) || tests.length === 0) return false;
  const resolvedBuild = resolve(buildDir);
  const expectedTarget = resolve(resolvedBuild, targetName);
  let sawTarget = false;

  for (const test of tests) {
    const command = Array.isArray(test?.command) ? test.command : [];
    for (const arg of command) {
      if (typeof arg !== "string" || arg.length === 0) continue;
      if (!isAbsolute(arg)) continue;
      const resolvedArg = resolve(arg);
      const rel = relative(resolvedBuild, resolvedArg);
      const insideBuild = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
      if (!insideBuild) continue;
      if (resolvedArg !== expectedTarget) {
        return false;
      }
      sawTarget = true;
    }
  }
  return sawTarget;
}

/** Query all registered tests from a configured CTest build directory. */
export function listTests(buildDir) {
  const result = spawnSync("ctest", ["--test-dir", buildDir, "--show-only=json-v1"], {
    encoding: "utf8",
    maxBuffer: 1 << 28
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`ctest --show-only=json-v1 failed in ${buildDir}: ${result.stderr.trim()}`);
  }
  const parsed = JSON.parse(result.stdout);
  return parsed.tests ?? [];
}

function parseArgs(argv) {
  const opts = {
    build: null,
    label: "",
    excludeLabel: "",
    filter: "",
    shard: null,
    checkOnlyTarget: null,
    githubOutput: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextValue = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} requires a value`);
      return value;
    };
    if (arg === "--build") opts.build = resolve(nextValue());
    else if (arg === "--label") opts.label = nextValue();
    else if (arg === "--exclude-label") opts.excludeLabel = nextValue();
    else if (arg === "--filter") opts.filter = nextValue();
    else if (arg === "--shard") opts.shard = nextValue();
    else if (arg === "--check-only-target") opts.checkOnlyTarget = nextValue();
    else if (arg === "--github-output") opts.githubOutput = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.build) throw new Error("--build is required");
  if ((opts.shard === null) === (opts.checkOnlyTarget === null)) {
    throw new Error("Specify exactly one of --shard or --check-only-target");
  }
  return opts;
}

function writeOutputs(entries, githubOutput) {
  const lines = entries.map(([key, value]) => `${key}=${value}`);
  if (githubOutput && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

export function main(argv) {
  const opts = parseArgs(argv);
  const allTests = listTests(opts.build);
  const matched = filterTests(allTests, {
    label: opts.label,
    excludeLabel: opts.excludeLabel,
    filter: opts.filter
  });

  if (opts.checkOnlyTarget !== null) {
    const onlyTarget = usesOnlyTarget(matched, opts.build, opts.checkOnlyTarget);
    writeOutputs(
      [
        ["only_target", String(onlyTarget)],
        ["matched", String(matched.length)]
      ],
      opts.githubOutput
    );
    return 0;
  }

  const { index, total } = parseShardSpec(opts.shard);
  const selected = partitionTests(matched, index, total);
  const names = selected.map((test) => test.name);
  const regex = ctestRegex(names);

  console.error(
    `partition-ctest-shard: shard ${index}/${total} selected ${names.length} of ${matched.length} matching tests (${allTests.length} total registered)`
  );
  writeOutputs(
    [
      ["total", String(matched.length)],
      ["count", String(names.length)],
      ["regex", regex]
    ],
    opts.githubOutput
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`partition-ctest-shard: ${error.message}`);
    process.exitCode = 1;
  }
}
