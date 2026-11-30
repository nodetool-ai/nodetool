import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, run, selectFiles } from "../packages/mutator/dist/cli.js";
import { selectFileSites, tallyForms } from "../packages/mutator/dist/engine.js";
import { formsChangedSince } from "../packages/mutator/dist/git.js";
import { defaultTestCommand, expandCommand, packageDirOf, relativeKey } from "../packages/mutator/dist/project.js";
import { belongsToShard, shardHash } from "../packages/mutator/dist/shards.js";
import { SnapshotStore } from "../packages/mutator/dist/snapshot.js";
import { loadSnapshots, scoreTable, survivors } from "./mutation-score.mjs";

export const TARGETS = ["agents", "auth", "config", "kernel", "mutator", "node-sdk", "runtime", "security", "storage"]
  .map((name) => `packages/${name}/src`);
// GitHub rejects a matrix of more than 256 jobs.
const MAX_MATRIX_JOBS = 256;
// The mutator exits 2 when the unmutated tests already fail.
const BASELINE_FAILED = 2;
// One `vitest related` run over an agents file peaks near 6.5 GB. Four of
// them in parallel exhausted a 16 GB runner, which then shut down. Half
// the workers take twice as long.
const AGENT_SUITE_BYTES = 7 * 1024 ** 3;
export function mutantWorkers(file, memory = totalmem()) {
  return file.startsWith("packages/agents/") ? Math.max(1, Math.floor(memory / AGENT_SUITE_BYTES)) : null;
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
}
function unique(ids, label) {
  assert(Array.isArray(ids) && ids.every((id) => typeof id === "string"), `${label}: expected string IDs`);
  assert.equal(new Set(ids).size, ids.length, `${label}: duplicate IDs`);
  return [...ids].sort();
}
// CI completed bridge buckets of up to 19 sites, but a second broad baseline
// exceeded the job budget. Leave margin with 16 agent sites per baseline;
// the other current targets have much smaller related-test sets.
const siteLimit = (file) => (file.startsWith("packages/agents/") ? 16 : 64);

/** One canonical file per partition avoids repeating broad baselines for later files. */
export function createPartitions(files) {
  unique(files.map((file) => file.file), "canonical files");
  unique(files.flatMap((file) => file.selectedIds), "canonical selection");
  const partitions = [];
  for (const file of files) {
    const limit = siteLimit(file.file);
    // Hash once: a large file can try hundreds of counts.
    const hashes = file.selectedIds.map(shardHash);
    let count = Math.max(1, Math.ceil(file.selectedIds.length / limit));
    let buckets;
    for (;;) {
      assert(count <= Math.max(1, file.selectedIds.length), "Hash buckets cannot split the selected sites");
      buckets = Array.from({ length: count }, (_, offset) => ({ file: file.file, shard: { index: offset + 1, count }, assignedIds: [] }));
      file.selectedIds.forEach((id, offset) => buckets[hashes[offset] % count].assignedIds.push(id));
      if (buckets.every((bucket) => bucket.assignedIds.length <= limit)) {
        break;
      }
      count += 1;
    }
    for (const bucket of buckets) {
      // Empty selected buckets still own unchanged/uncovered form sites.
      partitions.push({ id: partitions.length + 1, ...bucket });
    }
  }
  return partitions.length > 0 ? partitions : [{ id: 1, file: null, shard: null, assignedIds: [] }];
}

/**
 * Each partition gets its own matrix job while they fit. A larger selection,
 * such as the backlog after failed days, runs several partitions in turn in
 * each of 256 jobs. Partitions go heaviest first to the job with the least
 * work, measured as each partition's share of one job's site budget.
 */
export function createJobs(partitions, maxJobs = MAX_MATRIX_JOBS) {
  if (partitions.length <= maxJobs) {
    return partitions.map(({ id }) => ({ id, partitions: [id] }));
  }
  const load = (partition) => (partition.file === null ? 0 : partition.assignedIds.length / siteLimit(partition.file));
  const jobs = Array.from({ length: maxJobs }, (_, offset) => ({ id: offset + 1, partitions: [], load: 0 }));
  const heaviestFirst = [...partitions].sort((a, b) => load(b) - load(a) || a.id - b.id);
  for (const partition of heaviestFirst) {
    let target = jobs[0];
    for (const job of jobs) {
      if (job.load < target.load || (job.load === target.load && job.partitions.length < target.partitions.length)) {
        target = job;
      }
    }
    target.partitions.push(partition.id);
    target.load += load(partition);
  }
  return jobs.map(({ id, partitions: ids }) => ({ id, partitions: ids.sort((a, b) => a - b) }));
}

function jobOf(plan, id) {
  assert(Number.isSafeInteger(id) && id >= 1, "Invalid job ID");
  const job = plan.jobs.find((item) => item.id === id);
  assert(job, "Unknown job ID");
  return job;
}
function partitionOf(plan, id) {
  assert(Number.isSafeInteger(id) && id >= 1, "Invalid partition ID");
  const partition = plan.partitions.find((item) => item.id === id);
  assert(partition, "Unknown partition ID");
  return partition;
}
function selectionContext(root, base) {
  const empty = join(root, ".metrics", "mutation-ci-empty-history");
  assert(!existsSync(empty), "CI mutation selection requires an absent history directory");
  return {
    root, store: new SnapshotStore(root, empty), coveredLines: null, mutateAll: false, lines: null,
    changedForms: (path, source) => formsChangedSince(root, base, path, relativeKey(root, path), source)
  };
}

/**
 * The scheduled run mutates what reached main since the last successful
 * scheduled run. A previous head that is no longer an ancestor of HEAD (or
 * no previous run at all) falls back to the last first-parent commit made
 * before `since`, so a run covers at least that window.
 *
 * A base a person requested on dispatch is `required`: when it does not
 * resolve to an ancestor of HEAD the run fails. Falling back would mutate a
 * window nobody asked for and record a green run that skips the backlog.
 */
export function resolveBase(root, previous, since = "24 hours ago", { required = false } = {}) {
  if (previous) {
    const ancestor = spawnSync("git", ["-C", root, "merge-base", "--is-ancestor", previous, "HEAD"]);
    if (ancestor.status === 0) {
      return git(root, "rev-parse", "--verify", `${previous}^{commit}`);
    }
  }
  assert(!required || !previous, `Requested base ${JSON.stringify(previous)} is not a commit that HEAD descends from`);
  const before = git(root, "rev-list", "-1", "--first-parent", `--before=${since}`, "HEAD");
  return before || git(root, "rev-list", "--max-parents=0", "--first-parent", "HEAD");
}

/** Freeze the actual canonical selection, not an independently approximated list. */
export function createPlan(root, base) {
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all"), "", "Mutation source checkout must be clean");
  const head = git(root, "rev-parse", "HEAD");
  const baseCommit = git(root, "rev-parse", "--verify", `${base}^{commit}`);
  const mergeBase = git(root, "merge-base", head, baseCommit);
  const argv = ["--base", baseCommit, "--no-coverage", ...TARGETS];
  const options = parseArgs(argv, root);
  assert.notEqual(options, "help");
  const context = selectionContext(root, mergeBase);
  const files = selectFiles(options, root).map((path) => {
    const file = relativeKey(root, path);
    const source = readFileSync(path, "utf8");
    const priorSourceHash = git(root, "ls-tree", "--name-only", mergeBase, "--", file) === ""
      ? null : hash(execFileSync("git", ["-C", root, "show", `${mergeBase}:${file}`], { maxBuffer: 64 * 1024 * 1024 }));
    const selected = selectFileSites(path, source, context);
    const packageDir = packageDirOf(path, root);
    return {
      file, sourceHash: hash(source), priorSourceHash,
      command: expandCommand(defaultTestCommand(packageDir), path, packageDir),
      selectedIds: selected.selected.map((site) => site.mutationId)
    };
  });
  const selectedIds = files.flatMap((file) => file.selectedIds);
  unique(selectedIds, "canonical selection");
  const partitions = createPartitions(files);
  return { version: 3, head, tree: git(root, "rev-parse", "HEAD^{tree}"), base: baseCommit, mergeBase, argv, files, selectedIds, partitions, jobs: createJobs(partitions) };
}

function verifyPlan(root, plan) {
  assert.equal(plan.version, 3);
  assert.match(plan.base, /^[a-f0-9]{40}$/);
  assert.deepEqual(plan.argv, ["--base", plan.base, "--no-coverage", ...TARGETS]);
  assert.deepEqual(createPlan(root, plan.base), plan, "Frozen source/base selection differs from the plan");
}

export async function executePartition(root, plan, id, output) {
  verifyPlan(root, plan);
  const partition = partitionOf(plan, id);
  assert(!existsSync(output), "Refusing preexisting partition metrics or receipts");
  mkdirSync(output, { recursive: true });
  const journal = join(output, "completed.ndjson");
  writeFileSync(journal, "");
  const metrics = join(output, "metrics");
  mkdirSync(metrics);
  const { assignedIds } = partition;
  const observed = [];
  const completed = [];
  let code = null;
  let complete = false;
  try {
    const file = partition.file === null ? null : plan.files.find((item) => item.file === partition.file);
    const workers = file === null ? null : mutantWorkers(file.file);
    code = file === null ? 0 : await run([
      "--root", root, "--base", plan.base, "--no-coverage", file.file,
      "--shard", `${partition.shard.index}/${partition.shard.count}`, "--metrics-dir", metrics,
      ...(workers === null ? [] : ["--max-workers", String(workers)])
    ], undefined, undefined, {
      selection: (selectedFile, ids) => {
        assert.equal(selectedFile, file.file, "Runtime selected an unexpected source file");
        observed.push(...ids);
      },
      started: (mutationId, timeoutSeconds) => {
        console.log(`Mutation started ${JSON.stringify({ id: mutationId, startedAt: new Date().toISOString(), timeoutSeconds })}`);
      },
      completed: (mutationId, outcome, timedOut) => {
        if (timedOut) console.log(`Mutation timed out ${JSON.stringify({ id: mutationId })}`);
        completed.push({ id: mutationId, outcome });
        appendFileSync(journal, `${JSON.stringify({ id: mutationId, outcome })}\n`);
        console.log(`Partition ${id}/${plan.partitions.length} completed ${completed.length}/${assignedIds.length}`);
      }
    });
    assert.deepEqual(observed, file?.selectedIds ?? [], "Runtime canonical file selection drifted");
    if (code === BASELINE_FAILED) {
      // The file's related tests failed before any mutant ran. Skip this
      // partition so the other partitions of the job and the run still report.
      assert.deepEqual(completed, [], "A failed baseline cannot complete mutants");
      console.log(`::warning::Baseline tests failed for ${file.file}; skipped ${assignedIds.length} mutants.`);
      complete = true;
      return;
    }
    assert([0, 3].includes(code), `Partition did not complete: mutator exit ${code}`);
    assert.deepEqual(unique(completed.map((item) => item.id), "completed"), unique(assignedIds, "assigned"));
    verifyPlan(root, plan);
    complete = true;
  } finally {
    writeJson(join(output, "receipt.json"), { version: 3, plan, partition, assignedIds, completed, code, complete });
  }
}

/** Run each partition of one matrix job into its canonical result directory. */
export async function executeJob(root, plan, id, results) {
  verifyPlan(root, plan);
  for (const partition of jobOf(plan, id).partitions) {
    await executePartition(root, plan, partition, join(results, `mutation-result-partition-${partition}`));
  }
}

function renderedForm(form) {
  return {
    id: form.id, kind: form.private ? "defn-" : "defn", file: form.file, line: form.line,
    "end-line": form.endLine, hash: form.digest, killed: form.killed, survived: form.survived,
    uncovered: form.uncovered, sites: form.sites
  };
}

/** Validate every execution before rendering any global score. */
export function aggregate(root, plan, outputs) {
  verifyPlan(root, plan);
  assert.equal(outputs.length, plan.partitions.length, "Missing or extra partition result directories");
  const indices = [];
  const allAssigned = [];
  const allCompleted = [];
  const snapshots = [];
  const skipped = [];
  for (const output of outputs) {
    const receipt = readJson(join(output, "receipt.json"));
    assert.equal(receipt.version, 3);
    assert.equal(receipt.complete, true, "Partition is incomplete");
    assert([0, 3, BASELINE_FAILED].includes(receipt.code), "Partition execution failed");
    assert.deepEqual(receipt.plan, plan, "Partition plan/pins do not match");
    const partition = partitionOf(plan, receipt.partition.id);
    assert.deepEqual(receipt.partition, partition, "Partition descriptor differs from the frozen plan");
    indices.push(partition.id);
    const expectedIds = partition.assignedIds;
    assert.deepEqual(receipt.assignedIds, expectedIds, "Assignment differs from canonical partition");
    const journal = readFileSync(join(output, "completed.ndjson"), "utf8")
      .split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.deepEqual(journal, receipt.completed, "Partition completion journal differs from its receipt");
    allAssigned.push(...receipt.assignedIds);
    if (receipt.code === BASELINE_FAILED) {
      assert.notEqual(partition.file, null, "An empty partition has no baseline");
      assert.deepEqual(receipt.completed, [], "A failed baseline cannot complete mutants");
      skipped.push({ partition: partition.id, file: partition.file, ids: expectedIds });
      continue;
    }
    const completedIds = unique(receipt.completed.map((item) => item.id), "completed");
    assert.deepEqual(completedIds, unique(expectedIds, "assigned"), "Missing or unexpected terminal outcomes");
    for (const { outcome } of receipt.completed) {
      assert(["killed", "survived"].includes(outcome), "Invalid terminal outcome");
    }
    allCompleted.push(...completedIds);
    const partial = loadSnapshots(join(output, "metrics"));
    const outcomes = partial.flatMap((snapshot) => Object.entries(snapshot.outcomes));
    assert.deepEqual(unique(outcomes.map(([id]) => id), "snapshot outcomes"), completedIds, "Snapshot outcomes differ from actual completions");
    assert.deepEqual(Object.fromEntries(outcomes), Object.fromEntries(receipt.completed.map(({ id, outcome }) => [id, outcome])));
    const context = selectionContext(root, plan.mergeBase);
    const expectedForms = [];
    for (const file of plan.files.filter((item) => item.file === partition.file)) {
      const path = join(root, file.file);
      const source = readFileSync(path, "utf8");
      const { found, covered } = selectFileSites(path, source, context);
      const owned = found.filter((site) => belongsToShard(site.mutationId, partition.shard));
      for (const form of tallyForms(source, path, file.file, owned, covered, new Map(outcomes), null)) {
        expectedForms.push([form.namespace, renderedForm(form)]);
      }
    }
    const actualForms = partial.flatMap((snapshot) => snapshot.forms.map((form) => [snapshot.namespace, form]));
    const sorted = (values) => values.map((item) => JSON.stringify(item)).sort();
    assert.deepEqual(sorted(actualForms), sorted(expectedForms), "Partition snapshot tallies differ from actual terminal outcomes");
    snapshots.push(...partial);
  }
  assert.deepEqual(indices.sort((a, b) => a - b), plan.partitions.map((item) => item.id), "Missing or duplicate partition indices");
  assert.deepEqual(unique(allAssigned, "all assignments"), unique(plan.selectedIds, "canonical selection"));
  const skippedIds = new Set(skipped.flatMap((item) => item.ids));
  assert.deepEqual(unique(allCompleted, "all completions"), unique(plan.selectedIds.filter((id) => !skippedIds.has(id)), "canonical selection"));
  return { snapshots, skipped, score: scoreTable(snapshots, []), survivors: survivors(snapshots, [], (file) => readFileSync(join(root, file), "utf8")) };
}

async function main(args) {
  const [command, ...rest] = args;
  const root = process.cwd();
  if (command === "base") {
    const required = rest[0] === "--required";
    const previous = required ? rest.slice(1) : rest;
    assert(previous.length <= 1, "Usage: mutation-ci.mjs base [--required] [PREVIOUS_HEAD]");
    const base = resolveBase(root, previous[0] ?? "", undefined, { required });
    if (process.env.GITHUB_OUTPUT) {
      writeFileSync(process.env.GITHUB_OUTPUT, `base=${base}\n`, { flag: "a" });
    }
    console.log(`Mutating changes since ${base}`);
  } else if (command === "plan") {
    assert.equal(rest.length, 2, "Usage: mutation-ci.mjs plan BASE OUTPUT");
    const plan = createPlan(root, rest[0]);
    writeJson(resolve(rest[1]), plan);
    if (process.env.GITHUB_OUTPUT) {
      const matrix = { job: plan.jobs.map((item) => item.id) };
      writeFileSync(process.env.GITHUB_OUTPUT, `head=${plan.head}\nmutants=${plan.selectedIds.length}\nmatrix=${JSON.stringify(matrix)}\n`, { flag: "a" });
    }
    console.log(`Planned ${plan.selectedIds.length} mutants in ${plan.partitions.length} partitions and ${plan.jobs.length} jobs at ${plan.head}, base ${plan.base}`);
  } else if (command === "run-job") {
    assert.equal(rest.length, 3, "Usage: mutation-ci.mjs run-job PLAN JOB_ID RESULTS_DIRECTORY");
    assert.match(rest[1], /^[1-9]\d*$/, "Invalid job ID");
    await executeJob(root, readJson(rest[0]), Number(rest[1]), resolve(rest[2]));
  } else if (command === "aggregate") {
    assert.equal(rest.length, 2, "Usage: mutation-ci.mjs aggregate PLAN RESULTS_DIRECTORY");
    const plan = readJson(rest[0]);
    verifyPlan(root, plan);
    const entries = readdirSync(rest[1], { withFileTypes: true });
    assert(entries.every((entry) => entry.isDirectory()), "Unexpected partition result file");
    const names = plan.partitions.map((item) => `mutation-result-partition-${item.id}`);
    assert.deepEqual(entries.map((entry) => entry.name).sort(), [...names].sort(), "Missing or unexpected partition result directories");
    const result = aggregate(root, plan, names.map((name) => join(rest[1], name)));
    const shown = result.survivors.slice(0, 60);
    const remainder = result.survivors.length > shown.length ? `\n…and ${result.survivors.length - shown.length} more.\n` : "";
    const skippedText = result.skipped.length === 0 ? "" : `\n${result.skipped.length} partitions were skipped because their baseline tests failed:\n\n${result.skipped.map((item) => `- ${item.file} (partition ${item.partition}, ${item.ids.length} mutants)`).join("\n")}\n`;
    const text = `${result.score}\n${result.survivors.length} mutants survived.\n\n${shown.map((item) => `- ${item.file}:${item.line} ${item.mutation}`).join("\n")}\n${remainder}${skippedText}`;
    process.stdout.write(text);
    if (process.env.GITHUB_STEP_SUMMARY) {
      writeFileSync(process.env.GITHUB_STEP_SUMMARY, text, { flag: "a" });
    }
    if (result.survivors.length > 0) {
      console.log("::warning::Mutants survived in changed functions. See the job summary.");
    }
    if (result.skipped.length > 0) {
      console.log("::warning::Some partitions were skipped because their baseline tests failed. See the job summary.");
    }
  } else {
    throw new Error("Expected base, plan, run-job, or aggregate");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2));
}
