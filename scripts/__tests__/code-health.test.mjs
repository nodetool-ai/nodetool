import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
});
