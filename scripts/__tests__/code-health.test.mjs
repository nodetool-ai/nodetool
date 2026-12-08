import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

import {
  appendHistory,
  assignShards,
  coverageTotals,
  grade,
  groupAntiSlop,
  healthScore,
  listPackages,
  parseShard,
  relativizeLcov,
  renderDashboard,
  repoTotals
} from "../code-health.mjs";
import { parseLcov } from "../crap-score.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("assignShards", () => {
  it("places every package exactly once and balances by weight", () => {
    const weights = [
      { name: "a", weight: 100 },
      { name: "b", weight: 60 },
      { name: "c", weight: 50 },
      { name: "d", weight: 10 },
      { name: "e", weight: 0 }
    ];
    const shards = assignShards(weights, 2);
    expect(shards.flat().sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(shards).toEqual([["a", "d", "e"], ["b", "c"]]);
  });

  it("covers the real package list with no package in two shards", () => {
    const names = listPackages(root);
    expect(names.length).toBeGreaterThan(0);
    const shards = assignShards(names.map((name) => ({ name, weight: name.length })), 3);
    expect(shards.flat().sort()).toEqual(names);
  });
});

describe("parseShard", () => {
  it("accepts i/n and rejects an index past the count", () => {
    expect(parseShard("2/3")).toEqual({ index: 2, count: 3 });
    expect(() => parseShard("4/3")).toThrow(/--shard/);
    expect(() => parseShard("0/3")).toThrow(/--shard/);
  });
});

describe("relativizeLcov", () => {
  it("rewrites SF paths relative to the repository root", () => {
    const text = "TN:\nSF:src/a.ts\nDA:1,1\nend_of_record\nSF:/repo/packages/x/src/b.ts\nend_of_record\n";
    expect(relativizeLcov(text, "/repo/packages/x", "/repo")).toBe(
      "TN:\nSF:packages/x/src/a.ts\nDA:1,1\nend_of_record\nSF:packages/x/src/b.ts\nend_of_record\n"
    );
  });
});

describe("coverageTotals", () => {
  it("sums lines and branches only for the files asked about", () => {
    const records = parseLcov(
      [
        "SF:/r/a.ts", "DA:1,1", "DA:2,0", "BRDA:1,0,0,1", "BRDA:1,0,1,0", "end_of_record",
        "SF:/r/b.ts", "DA:1,5", "end_of_record"
      ].join("\n")
    );
    expect(coverageTotals(records, ["/r/a.ts"])).toEqual({ lines: 2, linesHit: 1, branches: 2, branchesHit: 1 });
    expect(coverageTotals(records, ["/r/a.ts", "/r/b.ts", "/r/missing.ts"]).linesHit).toBe(2);
  });
});

describe("groupAntiSlop", () => {
  it("counts only anti-slop codes under packages/*/src", () => {
    const report = {
      diagnostics: [
        { code: "anti-slop(no-runtime-typeof)", filename: "packages/a/src/x.ts" },
        { code: "anti-slop(no-runtime-typeof)", filename: "packages/a/src/y.ts" },
        { code: "anti-slop(no-unknown-returns)", filename: "packages/b/src/z.ts" },
        { code: "eslint(no-unused-vars)", filename: "packages/a/src/x.ts" },
        { code: "anti-slop(no-runtime-typeof)", filename: "web/src/x.ts" }
      ]
    };
    const grouped = groupAntiSlop(report, "/repo");
    expect(Object.fromEntries(grouped)).toEqual({
      a: { "no-runtime-typeof": 2 },
      b: { "no-unknown-returns": 1 }
    });
  });
});

describe("healthScore", () => {
  it("weights coverage, simple functions and anti-slop density", () => {
    expect(healthScore({ lineCoverage: 100, simpleShare: 100, slopPerKloc: 0 })).toBe(100);
    expect(healthScore({ lineCoverage: null, simpleShare: 100, slopPerKloc: 0 })).toBe(60);
    expect(healthScore({ lineCoverage: 50, simpleShare: 90, slopPerKloc: 10 })).toBe(62);
    expect(healthScore({ lineCoverage: 0, simpleShare: 0, slopPerKloc: 40 })).toBe(0);
  });

  it("maps scores to grades at the documented bounds", () => {
    expect([85, 84, 70, 55, 40, 39].map(grade)).toEqual(["A", "B", "B", "C", "D", "F"]);
  });
});

function pkg(name, overrides = {}) {
  return {
    name,
    sloc: 1000,
    files: 10,
    functions: 10,
    score: 50,
    complexity: { total: 30, complex: 1 },
    coverage: { lines: 50, linesFound: 100, linesHit: 50, branchesFound: 10, branchesHit: 5 },
    crap: { over: 0 },
    slop: { total: 2, rules: { "no-runtime-typeof": 2 } },
    tests: { status: "pass" },
    ...overrides
  };
}

describe("repoTotals", () => {
  it("pools hits rather than averaging package percentages", () => {
    const totals = repoTotals([
      pkg("a"),
      pkg("b", { coverage: { lines: 100, linesFound: 300, linesHit: 300, branchesFound: 0, branchesHit: 0 } }),
      pkg("c", { coverage: { lines: null, linesFound: 0, linesHit: 0, branchesFound: 0, branchesHit: 0 }, tests: { status: "fail" } })
    ]);
    expect(totals.lineCoverage).toBe(87.5);
    expect(totals.untested).toBe(1);
    expect(totals.failing).toBe(1);
    expect(totals.slopRules).toEqual({ "no-runtime-typeof": 6 });
    expect(totals.meanComplexity).toBe(3);
  });
});

describe("appendHistory", () => {
  const data = (sha) => ({
    generatedAt: "2026-11-28T00:00:00Z",
    commit: sha,
    totals: repoTotals([pkg("a")]),
    packages: [{ name: "a", score: 50, coverage: { lines: 50 }, slop: { total: 2 }, complexity: { mean: 3 } }]
  });

  it("replaces a rerun of the same commit and keeps the newest points", () => {
    let history = appendHistory([], data("1"));
    history = appendHistory(history, data("2"));
    history = appendHistory(history, data("2"));
    expect(history.map((point) => point.sha)).toEqual(["1", "2"]);
    expect(appendHistory(history, data("3"), 2).map((point) => point.sha)).toEqual(["2", "3"]);
  });
});

describe("renderDashboard", () => {
  it("inlines the data into the shipped template and escapes closing tags", () => {
    const template = readFileSync(join(root, "scripts/code-health/dashboard.html"), "utf8");
    expect(template).toContain("/*__CODE_HEALTH_DATA__*/null");
    const html = renderDashboard(template, { name: "</script><b>" }, []);
    expect(html).not.toContain("/*__CODE_HEALTH_DATA__*/");
    expect(html).not.toContain("</script><b>");
    expect(html).toContain("\\u003c/script>");
  });

  it("preserves replacement special sequences like $' and $$ literally (CHN-25)", () => {
    const template = "<script>const PAYLOAD = /*__CODE_HEALTH_DATA__*/null;</script><footer>END</footer>";
    const html = renderDashboard(template, { file: "a$'b$$c$&d.cpp" }, []);
    expect(html).toBe('<script>const PAYLOAD = {"data":{"file":"a$\'b$$c$&d.cpp"},"history":[]};</script><footer>END</footer>');
  });
});

describe("the workflows' dashboard lookup", () => {
  // A fake `gh`: `run list` prints the completed runs newest first, and
  // `run download` succeeds only for the runs that uploaded a dashboard.
  const fakeGh = `#!/bin/bash
echo "$*" >> "$GH_CALLS"
if [ "$1 $2" = "run list" ]; then
  case "$*" in *"--status success"*) echo 100; exit 0;; esac
  printf '%s\\n' $GH_RUNS
  exit 0
fi
if [ "$1 $2" = "run download" ]; then
  dest=""
  while [ $# -gt 0 ]; do if [ "$1" = "-D" ]; then dest="$2"; fi; shift; done
  run=$(sed -n 's/^run download \\([0-9]*\\) .*/\\1/p' "$GH_CALLS" | tail -1)
  case " $GH_WITH_ARTIFACT " in
    *" $run "*) mkdir -p "$dest"; echo "[\\"$run\\"]" > "$dest/history.json"; echo s > "$dest/summary.md"; exit 0;;
  esac
  echo "no artifact" >&2
  exit 1
fi
exit 1
`;

  function runStep(file, job, stepName, env) {
    const workflow = yaml.load(readFileSync(join(root, ".github/workflows", file), "utf8"));
    const step = workflow.jobs[job].steps.find((candidate) => candidate.name === stepName);
    const dir = mkdtempSync(join(tmpdir(), "code-health-lookup-"));
    try {
      writeFileSync(join(dir, "gh"), fakeGh, { mode: 0o755 });
      mkdirSync(join(dir, "work"));
      const stdout = execFileSync("bash", ["-eo", "pipefail", "-c", step.run], {
        cwd: join(dir, "work"),
        encoding: "utf8",
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          GH_CALLS: join(dir, "calls"),
          GITHUB_REPOSITORY: "o/r",
          RUNNER_TEMP: join(dir, "temp"),
          ...env
        }
      });
      return { stdout, calls: readFileSync(join(dir, "calls"), "utf8") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("reads the history from the latest run with a dashboard, green or not", () => {
    // 300 is this run, 200 failed a shard but reported, 150 was cancelled, 100 was green.
    const { stdout, calls } = runStep("code-health.yml", "report", "Fetch the previous history", {
      GITHUB_RUN_ID: "300",
      GH_RUNS: "300 200 150 100",
      GH_WITH_ARTIFACT: "200 100"
    });
    expect(stdout).toContain("Read history from run 200.");
    expect(calls).not.toContain("--status success");
    expect(calls).not.toContain("run download 300");
  });

  it("skips runs without a dashboard and starts a new history when none has one", () => {
    const skipped = runStep("code-health.yml", "report", "Fetch the previous history", {
      GITHUB_RUN_ID: "300",
      GH_RUNS: "300 250 200",
      GH_WITH_ARTIFACT: "200"
    });
    expect(skipped.stdout).toContain("Read history from run 200.");
    const none = runStep("code-health.yml", "report", "Fetch the previous history", {
      GITHUB_RUN_ID: "300",
      GH_RUNS: "300 250",
      GH_WITH_ARTIFACT: ""
    });
    expect(none.stdout).toContain("starting a new one");
  });

  it("publishes the docs with the latest dashboard, or the one a dispatch names", () => {
    const latest = runStep("jekyll.yml", "build", "Add the code-health dashboard", {
      REQUESTED_RUN_ID: "",
      GH_RUNS: "250 200 100",
      GH_WITH_ARTIFACT: "200 100"
    });
    expect(latest.stdout).toContain("from run 200.");
    const named = runStep("jekyll.yml", "build", "Add the code-health dashboard", {
      REQUESTED_RUN_ID: "100",
      GH_RUNS: "250 200 100",
      GH_WITH_ARTIFACT: "200 100"
    });
    expect(named.stdout).toContain("from run 100.");
  });
});
