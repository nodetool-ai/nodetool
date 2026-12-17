import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ctestRegex,
  filterTests,
  parseShardSpec,
  partitionTests,
  usesOnlyTarget
} from "../scripts/partition-ctest-shard.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/partition-ctest-shard.mjs", import.meta.url));

function makeTest(name, { labels = [], runSerial = false, resourceLock = [], timeout = 0, command = [] } = {}) {
  const properties = [];
  if (labels.length > 0) properties.push({ name: "LABELS", value: labels });
  if (runSerial) properties.push({ name: "RUN_SERIAL", value: true });
  if (resourceLock.length > 0) properties.push({ name: "RESOURCE_LOCK", value: resourceLock });
  if (timeout > 0) properties.push({ name: "TIMEOUT", value: timeout });
  return { name, command, properties };
}

test("parseShardSpec accepts valid 1-based shards and rejects invalid input", () => {
  assert.deepEqual(parseShardSpec("1/1"), { index: 1, total: 1 });
  assert.deepEqual(parseShardSpec("1/2"), { index: 1, total: 2 });
  assert.deepEqual(parseShardSpec("2/2"), { index: 2, total: 2 });
  assert.deepEqual(parseShardSpec("3/4"), { index: 3, total: 4 });

  for (const bad of ["", "0/2", "3/2", "1/0", "-1/2", "1.5/2", "abc", "1/2/3", "1/", "/2"]) {
    assert.throws(() => parseShardSpec(bad), /--shard/);
  }
});

test("partitionTests is complete, disjoint, deterministic, and balanced across shards", () => {
  const suite = [
    ...Array.from({ length: 19 }, (_, i) =>
      makeTest(`tst_timeline_perf_${String(i).padStart(2, "0")}`, { labels: ["perf"], runSerial: true, timeout: 360 })
    ),
    makeTest("export_range_bitrate", { runSerial: true }),
    makeTest("tst_libraryscrub", { runSerial: true }),
    makeTest("tst_stepsequencerui", { runSerial: true }),
    ...Array.from({ length: 10 }, (_, i) =>
      makeTest(`tst_sidecar_${i}`, { labels: ["loopback"], resourceLock: ["nt_sidecar"], timeout: 120 })
    ),
    ...Array.from({ length: 120 }, (_, i) => makeTest(`tst_unit_${String(i).padStart(3, "0")}`)),
    makeTest("tst_special+regex.name[1]")
  ];

  for (const total of [1, 2, 3, 4]) {
    const shards = Array.from({ length: total }, (_, idx) => partitionTests(suite, idx + 1, total));
    const seen = new Set();
    for (const shard of shards) {
      for (const entry of shard) {
        assert.equal(seen.has(entry.name), false, `duplicate test ${entry.name} for total=${total}`);
        seen.add(entry.name);
      }
    }
    assert.equal(seen.size, suite.length, `missing tests for total=${total}`);

    // Total counts, RUN_SERIAL counts, perf counts, and RESOURCE_LOCK counts each differ by at most 1.
    const counts = shards.map((s) => s.length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `unbalanced totals: ${counts}`);

    const serialCounts = shards.map((s) => s.filter((t) => t.properties.some((p) => p.name === "RUN_SERIAL")).length);
    assert.ok(Math.max(...serialCounts) - Math.min(...serialCounts) <= 1, `unbalanced RUN_SERIAL: ${serialCounts}`);

    const perfCounts = shards.map((s) =>
      s.filter((t) => t.properties.some((p) => p.name === "LABELS" && p.value.includes("perf"))).length
    );
    assert.ok(Math.max(...perfCounts) - Math.min(...perfCounts) <= 1, `unbalanced perf: ${perfCounts}`);

    const lockCounts = shards.map((s) =>
      s.filter((t) => t.properties.some((p) => p.name === "RESOURCE_LOCK")).length
    );
    assert.ok(Math.max(...lockCounts) - Math.min(...lockCounts) <= 1, `unbalanced RESOURCE_LOCK: ${lockCounts}`);

    // Determinism: reversed registration order produces identical shards.
    const reversed = [...suite].reverse();
    for (let shardIdx = 1; shardIdx <= total; shardIdx++) {
      assert.deepEqual(
        partitionTests(reversed, shardIdx, total).map((t) => t.name),
        shards[shardIdx - 1].map((t) => t.name)
      );
    }
  }
});

test("Linux label slices partition every non-benchmark test with zero overlap and zero omissions", () => {
  const suite = [
    makeTest("tst_unit_a"),
    makeTest("tst_unit_b", { labels: ["loopback"] }),
    makeTest("tst_perf_scroll", { labels: ["perf"], runSerial: true }),
    makeTest("tst_window", { labels: ["window"] }),
    makeTest("tst_mattecarrier", { labels: ["render"] }),
    makeTest("export_precision", { labels: ["render"], runSerial: true }),
    makeTest("export_golden_1", { labels: ["render", "golden"] }),
    makeTest("export_golden_2", { labels: ["render", "golden"] }),
    makeTest("export_golden_3", { labels: ["render", "golden"] }),
    makeTest("export_golden_4", { labels: ["render", "golden"] }),
    makeTest("bench_autosavehost", { labels: ["benchmark"], runSerial: true })
  ];

  const nonRender = filterTests(suite, { excludeLabel: "render|benchmark" });
  const nonRender1 = partitionTests(nonRender, 1, 2);
  const nonRender2 = partitionTests(nonRender, 2, 2);
  const render = filterTests(suite, { label: "render", excludeLabel: "^golden$" });
  const golden = filterTests(suite, { label: "^golden$" });

  const allExecuted = [...nonRender1, ...nonRender2, ...render, ...golden].map((t) => t.name);
  assert.equal(new Set(allExecuted).size, allExecuted.length, "overlapping Linux shards");
  const expected = suite.filter((t) => !t.properties.some((p) => p.name === "LABELS" && p.value.includes("benchmark")));
  assert.deepEqual(allExecuted.sort(), expected.map((t) => t.name).sort());

  // Affected-test filter narrows cleanly and leaves empty shards with count 0 / empty regex.
  const singleFilter = ctestRegex(["tst_unit_a"]);
  const filteredNonRender = filterTests(suite, { excludeLabel: "render|benchmark", filter: singleFilter });
  assert.deepEqual(partitionTests(filteredNonRender, 1, 2).map((t) => t.name), ["tst_unit_a"]);
  assert.deepEqual(partitionTests(filteredNonRender, 2, 2).map((t) => t.name), []);
  assert.equal(ctestRegex([]), "");
  assert.equal(filterTests(suite, { label: "^golden$", filter: singleFilter }).length, 0);
});

test("usesOnlyTarget allows narrow build only when every golden test solely uses that target", () => {
  const buildDir = "/tmp/timeline-build-ci";
  const goldenOnlyTimeline = [
    makeTest("export_golden_1", {
      labels: ["render", "golden"],
      command: ["/usr/bin/node", "/repo/check-export.mjs", "--shard", "1/4", "--bin", `${buildDir}/nodetool-timeline`]
    }),
    makeTest("export_golden_2", {
      labels: ["render", "golden"],
      command: ["/usr/bin/node", "/repo/check-export.mjs", "--shard", "2/4", "--bin", `${buildDir}/nodetool-timeline`]
    })
  ];
  assert.equal(usesOnlyTarget(goldenOnlyTimeline, buildDir, "nodetool-timeline"), true);

  const goldenWithExtraBinary = [
    ...goldenOnlyTimeline,
    makeTest("export_golden_extra", {
      labels: ["render", "golden"],
      command: [`${buildDir}/tst_extra_golden`]
    })
  ];
  assert.equal(usesOnlyTarget(goldenWithExtraBinary, buildDir, "nodetool-timeline"), false);
  assert.equal(usesOnlyTarget([], buildDir, "nodetool-timeline"), false);
});

test("CLI integrates with real ctest to execute every test once with fixtures intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "ctest-shard-e2e-"));
  const logFile = join(dir, "executed.log");
  const outputFile = join(dir, "github-output.txt");
  const fakeTimelineBin = resolve(dir, "nodetool-timeline");
  try {
    writeFileSync(fakeTimelineBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const recordCmd = (name) => `sh -c "echo ${name} >> '${logFile}'"`;
    writeFileSync(
      join(dir, "CTestTestfile.cmake"),
      [
        `add_test(preferences_setup ${recordCmd("preferences_setup")})`,
        `set_tests_properties(preferences_setup PROPERTIES FIXTURES_SETUP timeline_preferences)`,
        `add_test(tst_alpha ${recordCmd("tst_alpha")})`,
        `set_tests_properties(tst_alpha PROPERTIES FIXTURES_REQUIRED timeline_preferences)`,
        `add_test(tst_beta ${recordCmd("tst_beta")})`,
        `set_tests_properties(tst_beta PROPERTIES RUN_SERIAL TRUE FIXTURES_REQUIRED timeline_preferences)`,
        `add_test(tst_gamma ${recordCmd("tst_gamma")})`,
        `set_tests_properties(tst_gamma PROPERTIES RUN_SERIAL TRUE FIXTURES_REQUIRED timeline_preferences)`,
        `add_test(tst_render_one ${recordCmd("tst_render_one")})`,
        `set_tests_properties(tst_render_one PROPERTIES LABELS render FIXTURES_REQUIRED timeline_preferences)`,
        `add_test(export_golden_1 "${fakeTimelineBin}")`,
        `set_tests_properties(export_golden_1 PROPERTIES LABELS "render;golden" FIXTURES_REQUIRED timeline_preferences)`,
        `add_test(bench_skip ${recordCmd("bench_skip")})`,
        `set_tests_properties(bench_skip PROPERTIES LABELS benchmark)`
      ].join("\n") + "\n"
    );

    const parseKv = (stdout) =>
      Object.fromEntries(stdout.trim().split("\n").map((line) => {
        const eq = line.indexOf("=");
        return [line.slice(0, eq), line.slice(eq + 1)];
      }));

    // Verify target-check mode on real CTest output.
    const targetOut = parseKv(
      execFileSync(process.execPath, [
        SCRIPT, "--build", dir, "--label", "^golden$", "--check-only-target", "nodetool-timeline"
      ], { encoding: "utf8" })
    );
    assert.equal(targetOut.only_target, "true");
    assert.equal(targetOut.matched, "1");

    // Run non-render shard 1/2, non-render shard 2/2, render, and golden through real ctest.
    const runs = [
      ["--exclude-label", "render|benchmark", "--shard", "1/2"],
      ["--exclude-label", "render|benchmark", "--shard", "2/2"],
      ["--label", "render", "--exclude-label", "^golden$", "--shard", "1/1"],
      ["--label", "^golden$", "--shard", "1/1"]
    ];
    for (const extraArgs of runs) {
      const out = parseKv(
        execFileSync(process.execPath, [SCRIPT, "--build", dir, ...extraArgs, "--github-output"], {
          encoding: "utf8",
          env: { ...process.env, GITHUB_OUTPUT: outputFile }
        })
      );
      assert.ok(Number(out.count) > 0, `expected non-empty shard for ${extraArgs.join(" ")}`);
      execFileSync("ctest", ["--test-dir", dir, "--output-on-failure", "-R", out.regex], { encoding: "utf8" });
    }

    const executed = readFileSync(logFile, "utf8").trim().split("\n");
    const nonFixture = executed.filter((name) => name !== "preferences_setup");
    assert.deepEqual(nonFixture.sort(), ["tst_alpha", "tst_beta", "tst_gamma", "tst_render_one"]);
    assert.ok(executed.includes("preferences_setup"), "required fixture setup did not run");
    assert.equal(executed.includes("bench_skip"), false, "benchmark test should be excluded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
