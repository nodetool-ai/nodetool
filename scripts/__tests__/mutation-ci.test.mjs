import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import yaml from "js-yaml";
import { belongsToShard } from "../../packages/mutator/dist/shards.js";
import { aggregate, createJobs, createPlan, executeJob, executePartition, createPartitions, mutantWorkers, resolveBase, TARGETS } from "../mutation-ci.mjs";

const helper = fileURLToPath(new URL("../mutation-ci.mjs", import.meta.url));
let resultDirectory;
let root;
let plan;
let outputs;
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const put = (path, value) => writeFileSync(path, `${JSON.stringify(value)}\n`);

function git(...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "mutation-ci-"));
  for (const target of TARGETS) {
    mkdirSync(join(root, target), { recursive: true });
    writeFileSync(join(root, target, ".keep"), "");
  }
  writeFileSync(join(root, ".gitignore"), "/.metrics/\n/target/\n");
  writeFileSync(join(root, "packages/agents/package.json"), JSON.stringify({ name: "agents", type: "module", scripts: { test: "node tests/run.mjs" } }));
  mkdirSync(join(root, "packages/agents/tests"));
  writeFileSync(join(root, "packages/agents/src/math.mjs"), "export const previous = true;\n");
  writeFileSync(join(root, "packages/agents/src/batch.mjs"), "export const previous = true;\n");
  writeFileSync(join(root, "packages/agents/tests/run.mjs"), "import { existsSync } from 'node:fs';\nimport { positive, double, triple } from '../src/math.mjs';\nimport * as batch from '../src/batch.mjs';\nif (existsSync(new URL('../../../.metrics/fail-baseline', import.meta.url))) process.exit(1);\nif (!positive(5) || positive(-5) || double(3) !== 6 || triple(3) !== 9 || !Object.values(batch).every((fn) => fn())) process.exit(1);\n");
  writeFileSync(join(root, "packages/agents/src/kept logic.mjs"), "export function retained(n) { return n + 10; }\n");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "packages/agents/src/math.mjs"), "export function positive(n) { return n > 0; }\nexport function double(n) { return n * 2; }\nexport function triple(n) { return n * 3; }\n");
  writeFileSync(join(root, "packages/agents/src/batch.mjs"), Array.from({ length: 17 }, (_, index) => `export function ready${index}() { return true; }`).join("\n"));
  writeFileSync(join(root, "packages/agents/src/kept logic.mjs"), "// Documentation changed outside the retained function.\nexport function retained(n) { return n + 10; }\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "add functions");
  plan = createPlan(root, base);
  expect(plan.version).toBe(3);
  expect(plan.jobs).toEqual(plan.partitions.map(({ id }) => ({ id, partitions: [id] })));
  expect(plan.partitions.length).toBeGreaterThan(3);
  expect(plan.selectedIds).toHaveLength(21);
  const batch = plan.partitions.filter((partition) => partition.file.endsWith("batch.mjs"));
  expect(batch.length).toBeGreaterThan(1);
  expect(batch.every((partition) => partition.shard.count === batch.length)).toBe(true);
  const path = join(root, ".metrics/plan.json");
  mkdirSync(dirname(path), { recursive: true });
  put(path, plan);
  resultDirectory = join(root, ".metrics/results");
  outputs = plan.partitions.map(({ id }) => join(resultDirectory, `mutation-result-partition-${id}`));
  for (const job of plan.jobs) {
    execFileSync(process.execPath, [helper, "run-job", path, String(job.id), resultDirectory], { cwd: root, encoding: "utf8" });
  }
}, 180_000);

function changeReceipt(index, mutate, check) {
  const path = join(outputs[index], "receipt.json");
  const before = readFileSync(path, "utf8");
  try {
    const receipt = JSON.parse(before);
    mutate(receipt);
    put(path, receipt);
    check();
  } finally {
    writeFileSync(path, before);
  }
}

describe("mutation CI exact union", { timeout: 60_000 }, () => {
  it("combines actual independent shard outcomes and honest partial scores", () => {
    const result = aggregate(root, plan, outputs);
    expect(result.score).toContain("86.36%** | **19 / 22**");
    expect(result.survivors).toHaveLength(2);
    const receipts = outputs.map((output) => json(join(output, "receipt.json")));
    for (const [index, output] of outputs.entries()) {
      const rawJournal = readFileSync(join(output, "completed.ndjson"), "utf8");
      const journal = rawJournal.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      expect(journal).toEqual(receipts[index].completed);
      if (receipts[index].assignedIds.length === 0) {
        expect(rawJournal).toBe("");
      }
    }
    const assigned = receipts.flatMap((receipt) => receipt.assignedIds);
    expect(receipts.some((receipt) => receipt.assignedIds.length > 0)).toBe(true);
    expect(receipts.some((receipt) => receipt.assignedIds.length === 0)).toBe(true);
    expect(assigned).toHaveLength(21);
    expect(new Set(assigned).size).toBe(21);
    expect(assigned.sort()).toEqual([...plan.selectedIds].sort());
    expect(receipts.flatMap((receipt) => receipt.completed).map((item) => item.id).sort()).toEqual(assigned);
    expect(receipts.flatMap((receipt) => receipt.completed).filter((item) => item.outcome === "killed")).toHaveLength(19);
    expect(receipts.flatMap((receipt) => receipt.completed).filter((item) => item.outcome === "survived")).toHaveLength(2);
  });

  it("rejects missing, repeated, cancelled, and failed shards", () => {
    expect(() => aggregate(root, plan, outputs.slice(1))).toThrow(/Missing/);
    expect(() => aggregate(root, plan, [...outputs.slice(0, -1), outputs[0]])).toThrow(/duplicate|indices/);
    for (const mutate of [
      (receipt) => { receipt.complete = false; },
      (receipt) => { receipt.code = 1; },
      (receipt) => { receipt.version = 2; },
      (receipt) => { receipt.plan.base = "0".repeat(40); },
      (receipt) => { receipt.partition.shard.count += 1; },
      (receipt) => { receipt.partition.shard.index = 0; },
      (receipt) => { receipt.partition.id = 99; },
      (receipt) => { receipt.partition.shard.index = 1.5; },
      (receipt) => { receipt.partition.shard.index = "1"; }
    ]) {
      changeReceipt(0, mutate, () => expect(() => aggregate(root, plan, outputs)).toThrow());
    }
  });

  it("skips a partition whose baseline failed and reports the rest", async () => {
    const index = plan.partitions.findIndex((partition) => partition.assignedIds.length > 0);
    const partition = plan.partitions[index];
    const marker = join(root, ".metrics/fail-baseline");
    const output = join(root, ".metrics/baseline-failed/partition");
    writeFileSync(marker, "");
    try {
      await executePartition(root, plan, partition.id, output);
    } finally {
      rmSync(marker);
    }
    const receipt = json(join(output, "receipt.json"));
    expect(receipt).toMatchObject({ version: 3, code: 2, complete: true, completed: [], assignedIds: partition.assignedIds });
    expect(readFileSync(join(output, "completed.ndjson"), "utf8")).toBe("");
    const withSkip = outputs.map((item, offset) => (offset === index ? output : item));
    const full = aggregate(root, plan, outputs);
    const result = aggregate(root, plan, withSkip);
    expect(result.skipped).toEqual([{ partition: partition.id, file: partition.file, ids: partition.assignedIds }]);
    expect(result.snapshots.length).toBeLessThan(full.snapshots.length);
    expect(full.skipped).toEqual([]);
    // A baseline failure that claims completed mutants is not a skip.
    const path = join(output, "receipt.json");
    const before = readFileSync(path, "utf8");
    try {
      put(path, { ...receipt, completed: [{ id: partition.assignedIds[0], outcome: "killed" }] });
      writeFileSync(join(output, "completed.ndjson"), `${JSON.stringify({ id: partition.assignedIds[0], outcome: "killed" })}\n`);
      expect(() => aggregate(root, plan, withSkip)).toThrow(/failed baseline/);
    } finally {
      writeFileSync(path, before);
      writeFileSync(join(output, "completed.ndjson"), "");
    }
  });

  it("lists skipped partitions in the public CLI report", async () => {
    const results = join(root, ".metrics/baseline-failed-cli");
    const index = plan.partitions.findIndex((partition) => partition.assignedIds.length > 0);
    const partition = plan.partitions[index];
    cpSync(resultDirectory, results, { recursive: true });
    const target = join(results, `mutation-result-partition-${partition.id}`);
    rmSync(target, { recursive: true });
    const marker = join(root, ".metrics/fail-baseline");
    writeFileSync(marker, "");
    try {
      await executePartition(root, plan, partition.id, target);
    } finally {
      rmSync(marker);
    }
    const report = execFileSync(process.execPath, [helper, "aggregate", join(root, ".metrics/plan.json"), results], { cwd: root, encoding: "utf8" });
    expect(report).toContain("1 partitions were skipped because their baseline tests failed");
    expect(report).toContain(`- ${partition.file} (partition ${partition.id}, ${partition.assignedIds.length} mutants)`);
    expect(report).toContain("::warning::Some partitions were skipped");
  });

  it("rejects invalid partition and job requests before executing mutations", async () => {
    for (const id of [0, 99, 1.5, "1", NaN, Infinity, { index: 1, count: 8 }]) {
      await expect(executePartition(root, plan, id, join(root, ".metrics/invalid-partition"))).rejects.toThrow();
      await expect(executeJob(root, plan, id, join(root, ".metrics/invalid-job"))).rejects.toThrow(/job ID/);
    }
  });

  it("requires exactly the planned result directories at the public CLI", () => {
    const path = join(root, ".metrics/plan.json");
    const result = execFileSync(process.execPath, [helper, "aggregate", path, resultDirectory], { cwd: root, encoding: "utf8" });
    expect(result).toContain("86.36%** | **19 / 22**");
    for (const args of [[path], [path, resultDirectory, outputs[0]]]) {
      const invalid = spawnSync(process.execPath, [helper, "aggregate", ...args], { cwd: root, encoding: "utf8" });
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("Usage: mutation-ci.mjs aggregate");
    }
    const unknown = join(resultDirectory, "unknown-partition");
    renameSync(outputs[0], unknown);
    try {
      const invalid = spawnSync(process.execPath, [helper, "aggregate", path, resultDirectory], { cwd: root, encoding: "utf8" });
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain("unexpected partition result directories");
    } finally {
      renameSync(unknown, outputs[0]);
    }
  });

  it.each(["missing", "truncated", "duplicate", "changed outcome"])("rejects a %s completion journal", (damage) => {
    const output = outputs.find((directory) => json(join(directory, "receipt.json")).completed.length > 0);
    expect(output).toBeDefined();
    const path = join(output, "completed.ndjson");
    const before = readFileSync(path, "utf8");
    const entries = before.trim().split("\n");
    try {
      if (damage === "missing") {
        renameSync(path, `${path}.held`);
      } else if (damage === "truncated") {
        writeFileSync(path, entries.slice(1).join("\n") + "\n");
      } else if (damage === "duplicate") {
        writeFileSync(path, before + entries[0] + "\n");
      } else {
        const entry = JSON.parse(entries[0]);
        entry.outcome = entry.outcome === "killed" ? "survived" : "killed";
        writeFileSync(path, [JSON.stringify(entry), ...entries.slice(1)].join("\n") + "\n");
      }
      expect(() => aggregate(root, plan, outputs)).toThrow(/journal|ENOENT/);
    } finally {
      if (damage === "missing") {
        renameSync(`${path}.held`, path);
      } else {
        writeFileSync(path, before);
      }
    }
    expect(aggregate(root, plan, outputs).score).toContain("86.36%** | **19 / 22**");
  });

  it("rejects omitted, duplicate, unexpected, and fabricated terminal outcomes", () => {
    const index = outputs.findIndex((output) => json(join(output, "receipt.json")).completed.length > 0);
    for (const mutate of [
      (receipt) => { receipt.completed.pop(); },
      (receipt) => { receipt.completed.push(receipt.completed[0]); },
      (receipt) => { receipt.completed[0].id = "unexpected"; },
      (receipt) => { receipt.completed[0].outcome = "uncovered"; },
      (receipt) => { receipt.assignedIds = []; }
    ]) {
      changeReceipt(index, mutate, () => expect(() => aggregate(root, plan, outputs)).toThrow());
    }
  });

  it("recomputes the frozen Git selection and rejects jointly trimmed plans and receipts", () => {
    const reduced = structuredClone(plan);
    reduced.selectedIds = [];
    reduced.files = [];
    const paths = outputs.map((output) => join(output, "receipt.json"));
    const receiptsBefore = paths.map((path) => readFileSync(path, "utf8"));
    try {
      for (const [index, path] of paths.entries()) {
        const receipt = JSON.parse(receiptsBefore[index]);
        receipt.plan = reduced;
        receipt.assignedIds = [];
        receipt.completed = [];
        put(path, receipt);
      }
      expect(() => aggregate(root, reduced, outputs)).toThrow(/Frozen/);
    } finally {
      for (const [index, path] of paths.entries()) {
        writeFileSync(path, receiptsBefore[index]);
      }
    }
    const source = join(root, plan.files[0].file);
    const before = readFileSync(source, "utf8");
    try {
      writeFileSync(source, `${before}\n`);
      expect(() => aggregate(root, plan, outputs)).toThrow(/clean/);
    } finally {
      writeFileSync(source, before);
    }
  });

  it("rejects source pins, commands, files, and partition tampering", { timeout: 120_000 }, async () => {
    for (const alter of [
      (value) => { value.head = "0".repeat(40); },
      (value) => { value.tree = "0".repeat(40); },
      (value) => { value.files[0].sourceHash = "0".repeat(64); },
      (value) => { value.files[0].command += " --bail=1"; },
      (value) => { value.files.pop(); },
      (value) => { value.files.push(value.files[0]); },
      (value) => { value.partitions.pop(); },
      (value) => { value.partitions.push(value.partitions[0]); },
      (value) => { value.partitions[0].file = "packages/agents/src/unknown.mjs"; },
      (value) => { value.jobs.pop(); },
      (value) => { value.jobs[0].partitions = []; },
      (value) => { value.jobs[1].partitions.push(value.jobs[0].partitions[0]); }
    ]) {
      const invalid = structuredClone(plan);
      alter(invalid);
      expect(() => aggregate(root, invalid, outputs)).toThrow(/Frozen/);
      await expect(executePartition(root, invalid, 1, join(root, ".metrics/rejected-plan"))).rejects.toThrow(/Frozen/);
      await expect(executeJob(root, invalid, 1, join(root, ".metrics/rejected-job"))).rejects.toThrow(/Frozen/);
    }
  });

  it("runs and aggregates a validated no-op when the complete selection is empty", async () => {
    const empty = createPlan(root, plan.head);
    expect(empty.files).toEqual([]);
    expect(empty.selectedIds).toEqual([]);
    expect(empty.partitions).toEqual([{ id: 1, file: null, shard: null, assignedIds: [] }]);
    expect(empty.jobs).toEqual([{ id: 1, partitions: [1] }]);
    const results = join(root, ".metrics/empty-results");
    await executeJob(root, empty, 1, results);
    const output = join(results, "mutation-result-partition-1");
    expect(json(join(output, "receipt.json"))).toMatchObject({ code: 0, complete: true, completed: [] });
    const result = aggregate(root, empty, [output]);
    expect(result.snapshots).toEqual([]);
    expect(result.survivors).toEqual([]);
  });

  it("exports exactly the descriptor IDs as a nonempty GitHub matrix, including no-op plans", () => {
    for (const [label, base] of [["normal", plan.base], ["empty", plan.head]]) {
      const output = join(root, `.metrics/${label}-github-output`);
      const file = join(root, `.metrics/${label}-cli-plan.json`);
      execFileSync(process.execPath, [helper, "plan", base, file], {
        cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output }
      });
      const values = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator), line.slice(separator + 1)];
      }));
      expect(values.head).toBe(plan.head);
      expect(JSON.parse(values.matrix)).toEqual({ job: json(file).jobs.map((item) => item.id) });
      expect(JSON.parse(values.matrix).job.length).toBeGreaterThan(0);
    }
  });

  it("rejects altered partial snapshot outcomes and tallies", () => {
    const index = outputs.findIndex((output) => json(join(output, "receipt.json")).completed.length > 0);
    expect(index).toBeGreaterThanOrEqual(0);
    const receipt = json(join(outputs[index], "receipt.json"));
    const result = aggregate(root, plan, outputs);
    expect(result.snapshots.length).toBeGreaterThan(0);
    expect(result.snapshots.flatMap((item) => item.forms).some((form) => form.file === "packages/agents/src/kept logic.mjs" && form.sites === 1)).toBe(true);
    const snapshot = join(outputs[index], `metrics/${receipt.partition.file.replaceAll("/", ".").replace(/\.mjs$/, "")}.json`);
    const before = readFileSync(snapshot, "utf8");
    try {
      const data = JSON.parse(before);
      data.forms[0].survived += 1;
      put(snapshot, data);
      expect(() => aggregate(root, plan, outputs)).toThrow(/tallies/);
      put(snapshot, { ...JSON.parse(before), outcomes: { unexpected: "killed" } });
      expect(() => aggregate(root, plan, outputs)).toThrow(/outcomes/);
    } finally {
      writeFileSync(snapshot, before);
    }
    expect(receipt.complete).toBe(true);
  });
});

describe("bounded source partitions", () => {
  it("preserves all captured 926 canonical IDs and commands without repeating source files within jobs", () => {
    const captured = json(new URL("./fixtures/mutation-ci-consolidated-plan.json", import.meta.url));
    const before = structuredClone(captured);
    const partitions = createPartitions(captured.files);
    expect(partitions).toHaveLength(78);
    expect(createJobs(partitions)).toEqual(partitions.map(({ id }) => ({ id, partitions: [id] })));
    expect(captured.selectedIds).toHaveLength(926);
    expect(partitions.flatMap((item) => item.assignedIds).sort()).toEqual([...captured.selectedIds].sort());
    expect(new Set(partitions.flatMap((item) => item.assignedIds)).size).toBe(926);
    for (const file of captured.files) {
      const owned = partitions.filter((item) => item.file === file.file);
      expect(owned).toHaveLength(owned[0].shard.count);
      expect(owned.map((item) => item.shard.index)).toEqual(Array.from({ length: owned.length }, (_, index) => index + 1));
      for (const partition of owned) {
        expect(partition.assignedIds).toEqual(file.selectedIds.filter((id) => belongsToShard(id, partition.shard)));
        expect(partition.assignedIds.length).toBeLessThanOrEqual(file.file.startsWith("packages/agents/") ? 16 : 64);
      }
    }
    expect(captured).toEqual(before);
  });

  it("retains selected-empty hash buckets that can own unchanged form sites", () => {
    const ids = [];
    for (let index = 0; ids.length < 17; index++) {
      const id = `site-${index}`;
      if (belongsToShard(id, { index: 1, count: 2 }) && !belongsToShard(id, { index: 3, count: 3 })) {
        ids.push(id);
      }
    }
    const partitions = createPartitions([{ file: "packages/agents/src/path with spaces.ts", selectedIds: ids }]);
    expect(partitions).toHaveLength(3);
    expect(partitions[2].assignedIds).toEqual([]);
    const foundButUnchanged = Array.from({ length: 30 }, (_, index) => `unchanged-${index}`)
      .find((id) => belongsToShard(id, partitions[2].shard));
    expect(foundButUnchanged).toBeDefined();
    expect(partitions.filter((item) => belongsToShard(foundButUnchanged, item.shard))).toHaveLength(1);
  });

  it("preserves zero-selected files and rejects duplicate manifests", () => {
    expect(createPartitions([{ file: "packages/agents/src/empty.ts", selectedIds: [] }]))
      .toEqual([{ id: 1, file: "packages/agents/src/empty.ts", shard: { index: 1, count: 1 }, assignedIds: [] }]);
    const files = Array.from({ length: 257 }, (_, index) => ({ file: `packages/agents/src/file${index}.ts`, selectedIds: [] }));
    expect(createPartitions(files)).toHaveLength(257);
    expect(() => createPartitions([files[0], files[0]])).toThrow(/duplicate/);
    expect(() => createPartitions([{ ...files[0], selectedIds: ["same", "same"] }])).toThrow(/duplicate/);
  });

  // A failed day widens the next window, so the selection can outgrow one
  // partition per matrix job. Such a plan failed on 2026-11-16 and every day after.
  it("runs every partition of an over-limit selection in at most 256 matrix jobs", () => {
    const ids = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
    const files = [
      ...Array.from({ length: 300 }, (_, index) => ({ file: `packages/agents/src/file${index}.ts`, selectedIds: ids(`agents${index}`, index % 3 === 0 ? 20 : 5) })),
      ...Array.from({ length: 40 }, (_, index) => ({ file: `packages/runtime/src/empty${index}.ts`, selectedIds: [] })),
      { file: "packages/runtime/src/large.ts", selectedIds: ids("runtime", 20000) }
    ];
    const partitions = createPartitions(files);
    expect(partitions.length).toBeGreaterThan(256);
    expect(partitions.flatMap((item) => item.assignedIds).sort()).toEqual(files.flatMap((file) => file.selectedIds).sort());
    const jobs = createJobs(partitions);
    expect(jobs).toHaveLength(256);
    expect(jobs.map((job) => job.id)).toEqual(Array.from({ length: 256 }, (_, index) => index + 1));
    expect(jobs.every((job) => job.partitions.length > 0)).toBe(true);
    expect(jobs.flatMap((job) => job.partitions).sort((a, b) => a - b)).toEqual(partitions.map((item) => item.id));
    expect(createJobs(structuredClone(partitions))).toEqual(jobs);
    // Each job's share of the per-job site budget differs from the lightest
    // job's by at most one partition.
    const budget = (id) => {
      const partition = partitions[id - 1];
      return partition.assignedIds.length / (partition.file.startsWith("packages/agents/") ? 16 : 64);
    };
    const loads = jobs.map((job) => job.partitions.reduce((sum, id) => sum + budget(id), 0));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(Math.max(...partitions.map((item) => budget(item.id))));
    const counts = jobs.map((job) => job.partitions.length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(Math.ceil(partitions.length / 256) + 1);
  });
});

it("pins every CI checkout and preserves complete target, budget, and aggregate contracts", { timeout: 30_000 }, () => {
  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/mutation-changed.yml", import.meta.url), "utf8"));
  expect(workflow.permissions).toEqual({ contents: "read", packages: "read" });
  const jobs = workflow.jobs;
  expect(jobs["mutate-changed"].strategy).toEqual({ "fail-fast": false, "max-parallel": 32, matrix: "${{ fromJSON(needs.plan.outputs.matrix) }}" });
  expect(jobs.plan.outputs.matrix).toBe("${{ steps.plan.outputs.matrix }}");
  const mutateStep = jobs["mutate-changed"].steps.find((step) => step.name === "Mutate every assigned changed-function site");
  expect(mutateStep.env).toEqual({ JOB: "${{ matrix.job }}" });
  expect(mutateStep.run).toBe('node scripts/mutation-ci.mjs run-job .metrics/mutation-ci/plan.json "$JOB" .metrics/mutation-ci/results');
  const uploads = jobs["mutate-changed"].steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
  expect(uploads.map((step) => step.with.name)).toEqual([
    "mutation-evidence-job-${{ matrix.job }}-attempt-${{ github.run_attempt }}",
    "mutation-result-job-${{ matrix.job }}"
  ]);
  expect(uploads.every((step) => step.with.path === ".metrics/mutation-ci/results" && step.if === "always()")).toBe(true);
  const aggregateCommand = jobs["mutation-complete"].steps.find((step) => step.name === "Verify the exact union and report survivors").run;
  expect(aggregateCommand.trim().split(/\s+/)).toEqual([
    "node", "scripts/mutation-ci.mjs", "aggregate", ".metrics/mutation-ci/plan.json",
    ".metrics/mutation-ci/results"
  ]);
  // ci-image calls the reusable image workflow, which sets its own timeout.
  expect(jobs["ci-image"].uses).toBe("./.github/workflows/ci-image.yml");
  for (const [name, job] of Object.entries(jobs)) {
    if (name === "ci-image") { continue; }
    expect(job["timeout-minutes"]).toBe(job === jobs["mutate-changed"] ? 360 : 45);
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout.with["fetch-depth"]).toBe(0);
    expect(checkout.with.filter).toBe("blob:none");
    // The default ref is the run's own commit. An explicit ref from a job
    // output reads to CodeQL as a checkout of untrusted code.
    expect(checkout.with.ref).toBeUndefined();
    for (const artifact of job.steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"))) {
      expect(artifact.with["include-hidden-files"]).toBe(true);
      expect(artifact.with["if-no-files-found"]).toBe("error");
    }
  }
  expect(jobs.plan.steps.find((step) => step.id === "plan").env.BASE).toBe("${{ steps.base.outputs.base }}");
  const baseStep = jobs.plan.steps.find((step) => step.id === "base");
  expect(baseStep.run).toBe('node scripts/mutation-ci.mjs base $REQUIRED "$PREVIOUS"');
  expect(baseStep.env.REQUIRED).toBe("${{ steps.previous.outputs.required }}");
  expect(jobs.plan.permissions).toEqual({ contents: "read", actions: "read", packages: "read" });
  // A successful dispatched run moves the base too, so a dispatch with a
  // recent `base` clears a backlog left by failed days.
  const previous = jobs.plan.steps.find((step) => step.id === "previous").run;
  expect(previous).toContain("--status success");
  expect(previous).not.toContain("--event");
  expect(jobs["mutate-changed"].if).toBe("needs.plan.outputs.mutants != '0'");
  expect(jobs["mutation-complete"].if).toBe("always() && needs.plan.outputs.mutants != '0'");
  expect(jobs["mutation-complete"].needs).toEqual(["ci-image", "plan", "mutate-changed"]);
  const guard = jobs["mutation-complete"].steps[0];
  expect(guard.env).toEqual({ PLAN: "${{ needs.plan.result }}", MUTATIONS: "${{ needs.mutate-changed.result }}" });
  for (const plan of ["success", "failure", "cancelled", "skipped"]) {
    for (const mutations of ["success", "failure", "cancelled", "skipped"]) {
      const result = spawnSync("bash", ["-c", guard.run], { env: { ...process.env, PLAN: plan, MUTATIONS: mutations } });
      expect(result.status === 0).toBe(plan === "success" && mutations === "success");
    }
  }
  expect(TARGETS).toEqual(["agents", "auth", "config", "kernel", "mutator", "node-sdk", "runtime", "security", "storage"].map((name) => `packages/${name}/src`));
  expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
  expect(workflow.on.schedule).toEqual([{ cron: "0 2 * * *" }]);
  expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
});

it("diffs against the previous successful head, or the last commit before the window", () => {
  const repo = mkdtempSync(join(tmpdir(), "mutation-base-"));
  const run = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  const commit = (message, date) => {
    writeFileSync(join(repo, "file.txt"), message);
    run("add", ".");
    execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", message], {
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
    });
    return run("rev-parse", "HEAD");
  };
  run("init", "-q");
  const old = commit("old", "2020-01-01T00:00:00Z");
  const yesterday = commit("yesterday", "2020-01-02T00:00:00Z");
  const today = commit("today", "2020-01-03T00:00:00Z");
  const since = "2020-01-02T12:00:00Z";
  expect(resolveBase(repo, old, since)).toBe(old);
  expect(resolveBase(repo, "", since)).toBe(yesterday);
  expect(resolveBase(repo, "0".repeat(40), since)).toBe(yesterday);
  run("checkout", "-q", "-b", "side", old);
  const unrelated = commit("side", "2020-01-04T00:00:00Z");
  run("checkout", "-q", "-");
  expect(run("rev-parse", "HEAD")).toBe(today);
  expect(resolveBase(repo, unrelated, since)).toBe(yesterday);
  expect(resolveBase(repo, "", "2019-01-01T00:00:00Z")).toBe(old);
  // A base a person requested must resolve: no silent fall back to the window.
  expect(resolveBase(repo, old, since, { required: true })).toBe(old);
  expect(resolveBase(repo, "", since, { required: true })).toBe(yesterday);
  expect(() => resolveBase(repo, "0".repeat(40), since, { required: true })).toThrow(/Requested base/);
  expect(() => resolveBase(repo, "not-a-ref", since, { required: true })).toThrow(/Requested base/);
  expect(() => resolveBase(repo, unrelated, since, { required: true })).toThrow(/Requested base/);
  expect(() => resolveBase(repo, "--all", since, { required: true })).toThrow(/Requested base/);
  const output = join(repo, "github-output");
  writeFileSync(output, "");
  execFileSync(process.execPath, [helper, "base", yesterday], { cwd: repo, env: { ...process.env, GITHUB_OUTPUT: output } });
  expect(readFileSync(output, "utf8")).toBe(`base=${yesterday}\n`);
  execFileSync(process.execPath, [helper, "base", "--required", old], { cwd: repo, env: { ...process.env, GITHUB_OUTPUT: output } });
  expect(readFileSync(output, "utf8")).toBe(`base=${yesterday}\nbase=${old}\n`);
  expect(() =>
    execFileSync(process.execPath, [helper, "base", "--required", "not-a-ref"], { cwd: repo, stdio: "pipe", env: { ...process.env, GITHUB_OUTPUT: output } })
  ).toThrow(/Requested base/);
  expect(readFileSync(output, "utf8")).toBe(`base=${yesterday}\nbase=${old}\n`);

  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/mutation-changed.yml", import.meta.url), "utf8"));
  const steps = workflow.jobs.plan.steps;
  expect(steps.find((step) => step.id === "previous").run).toContain('echo "required=--required"');
  expect(steps.find((step) => step.id === "base").run).toContain('mutation-ci.mjs base $REQUIRED "$PREVIOUS"');
});


it("prepares sandboxed Chromium before mutation baselines execute browser tests", () => {
  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/mutation-changed.yml", import.meta.url), "utf8"));
  const steps = workflow.jobs["mutate-changed"].steps;
  const mutation = steps.findIndex(step => step.name === "Mutate every assigned changed-function site");
  const install = steps.findIndex(step => step.run === "npx playwright install chromium");
  const sandbox = steps.findIndex(step => step.name === "Enable and verify the Chromium sandbox");
  expect(install).toBeGreaterThanOrEqual(0);
  expect(sandbox).toBeGreaterThan(install);
  expect(mutation).toBeGreaterThan(sandbox);
  expect(steps[install].if).toBeUndefined();
  expect(steps[sandbox].if).toBeUndefined();
  expect(steps[sandbox].uses).toBe("./.github/actions/chromium-sandbox");
  // The sandbox needs a non-root, privileged container (docker/ci/README.md).
  expect(workflow.jobs["mutate-changed"].container.options).toBe("--init --user 1001 --privileged");
  const action = yaml.load(readFileSync(new URL("../../.github/actions/chromium-sandbox/action.yml", import.meta.url), "utf8"));
  const sandboxRuns = action.runs.steps.map(step => step.run).join("\n");
  expect(sandboxRuns).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
  expect(sandboxRuns).toContain("chromiumSandbox: true");
  expect(sandboxRuns).toContain("await browser.close()");
  expect(sandboxRuns).not.toContain("--no-sandbox");
});


it("merges every job's partition directories into the canonical result directory", () => {
  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/mutation-changed.yml", import.meta.url), "utf8"));
  const steps = workflow.jobs["mutation-complete"].steps;
  const downloads = steps.filter((step) => step.uses?.startsWith("actions/download-artifact@"));
  expect(downloads.map((step) => step.with)).toEqual([
    { name: "mutation-plan", path: ".metrics/mutation-ci" },
    { pattern: "mutation-result-job-*", path: ".metrics/mutation-ci/results", "merge-multiple": true }
  ]);
  expect(downloads.every((step) => step.if === undefined)).toBe(true);
  expect(steps.indexOf(downloads[1])).toBeLessThan(steps.findIndex((step) => step.name === "Verify the exact union and report survivors"));
});

// Container jobs run steps with `sh` unless told otherwise, and dash rejects
// the bash arrays in the mutator step (run 45188483538).
it("runs the weekly mutator steps with bash inside the CI container", () => {
  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/mutation-testing.yaml", import.meta.url), "utf8"));
  const job = workflow.jobs.mutate;
  expect(job.container).toBeDefined();
  expect(job.defaults).toEqual({ run: { shell: "bash" } });
  const scripts = job.steps.filter((step) => step.run !== undefined);
  expect(scripts.map((step) => step.name)).toEqual(["Check whether this leg was requested", "Run nodetool-mutator"]);
  for (const step of scripts) {
    expect(step.shell).toBeUndefined();
    expect(spawnSync("bash", ["-n", "-c", step.run]).status).toBe(0);
  }
});

it("runs as many agents mutants at once as the runner's memory holds", () => {
  const gib = 1024 ** 3;
  expect(mutantWorkers("packages/agents/src/js-sandbox-worker/interpreter.ts", 16 * gib)).toBe(2);
  expect(mutantWorkers("packages/agents/src/tools/x.ts", 4 * gib)).toBe(1);
  expect(mutantWorkers("packages/kernel/src/graph.ts", 16 * gib)).toBeNull();
});
