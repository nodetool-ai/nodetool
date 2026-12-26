import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { istanbulLines, parseLcov, readCoverageDir } from "../src/coverage.js";

describe("parseLcov", () => {
  it("collects hit lines and resolves relative paths", () => {
    const map = parseLcov("SF:src/a.ts\nDA:1,1\nDA:2,0\nDA:3,5\nend_of_record\n", "/pkg");
    expect([...(map.get(resolve("/pkg/src/a.ts")) ?? [])]).toEqual([1, 3]);
  });

  it("merges duplicate SF records and normalizes absolute paths", () => {
    const first = `${resolve("/pkg/src")}/../src/a.ts`;
    const second = `${resolve("/pkg/src")}//a.ts`;
    const lcov = [
      `SF:${first}`,
      "DA:1,1",
      "DA:2,0",
      "end_of_record",
      `SF:${second}`,
      "DA:1,0",
      "DA:4,2",
      "end_of_record",
      "SF:src/a.ts",
      "DA:6,1",
      "end_of_record"
    ].join("\n");
    const map = parseLcov(lcov, "/pkg");
    expect([...(map.get(resolve("/pkg/src/a.ts")) ?? [])].sort((a, b) => a - b)).toEqual([1, 4, 6]);
  });
});

describe("istanbulLines", () => {
  it("lets the smallest statement decide a line", () => {
    const lines = istanbulLines({
      statementMap: {
        "0": { start: { line: 1 }, end: { line: 5 } },
        "1": { start: { line: 3 }, end: { line: 3 } }
      },
      s: { "0": 1, "1": 0 }
    });
    expect([...lines].sort()).toEqual([1, 2, 4, 5]);
  });
});

describe("readCoverageDir", () => {
  it("prefers coverage-final.json and returns null without a report", () => {
    const dir = mkdtempSync(join(tmpdir(), "mutator-cov-"));
    expect(readCoverageDir(join(dir, "coverage"), dir)).toBeNull();
    mkdirSync(join(dir, "coverage"));
    const file = join(dir, "src", "a.ts");
    writeFileSync(
      join(dir, "coverage", "coverage-final.json"),
      JSON.stringify({ [file]: { path: file, statementMap: { "0": { start: { line: 2 }, end: { line: 2 } } }, s: { "0": 3 } } })
    );
    expect([...(readCoverageDir(join(dir, "coverage"), dir)?.get(file) ?? [])]).toEqual([2]);
  });
});
