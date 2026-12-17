import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { afterAll, describe, expect, it } from "vitest";

import { releaseNotes } from "../release-notes.mjs";

const SCRIPT = fileURLToPath(new URL("../release-notes.mjs", import.meta.url));
const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/release.yaml", import.meta.url), "utf8"));

const CHANGELOG = `# Changelog

## [Unreleased]

## [0.8.20] - 2026-12-01

NodeTool 0.8.20 adds things.

### Added

- A feature.

## [0.8.2] - 2026-10-01

### Fixed

- An old bug.
`;

const directory = mkdtempSync(join(tmpdir(), "release-notes-"));
const changelogPath = join(directory, "CHANGELOG.md");
writeFileSync(changelogPath, CHANGELOG);
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function run(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

describe("releaseNotes", () => {
  it("returns the section between its heading and the next one", () => {
    expect(releaseNotes(CHANGELOG, "0.8.20")).toBe("NodeTool 0.8.20 adds things.\n\n### Added\n\n- A feature.");
  });

  it("matches the exact version, so 0.8.2 does not read 0.8.20", () => {
    expect(releaseNotes(CHANGELOG, "0.8.2")).toBe("### Fixed\n\n- An old bug.");
  });

  it("returns an empty string for a version without a section", () => {
    expect(releaseNotes(CHANGELOG, "0.8.21-nightly.20261207.900")).toBe("");
    expect(releaseNotes(CHANGELOG, "Unreleased")).toBe("");
  });

  it("reads a changelog with CRLF line endings", () => {
    expect(releaseNotes(CHANGELOG.replaceAll("\n", "\r\n"), "0.8.2")).toBe("### Fixed\n\n- An old bug.");
  });
});

describe("release-notes CLI", () => {
  it("prints the notes for a version", () => {
    const result = run("0.8.20", changelogPath, "--require");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("NodeTool 0.8.20 adds things.\n\n### Added\n\n- A feature.\n");
  });

  it("fails with --require when the version has no notes", () => {
    const result = run("0.8.21", changelogPath, "--require");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('no notes under "## [0.8.21]"');
  });

  it("prints nothing and succeeds without --require", () => {
    const result = run("0.8.21", changelogPath);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

describe("release workflow notes wiring", () => {
  it("checks a stable release's notes in preflight, before the builds", () => {
    const step = workflow.jobs.preflight.steps.find(candidate => candidate.name === "Check release notes");
    expect(step.if).toBe("steps.meta.outputs.release_channel == 'stable'");
    expect(step.run).toContain('git show "$SOURCE_REF:CHANGELOG.md"');
    expect(step.run).toContain("node scripts/release-notes.mjs");
    expect(step.run).toContain("--require");
  });

  it("publishes the extracted notes as the release body", () => {
    const steps = workflow.jobs["publish-release"].steps;
    const extract = steps.findIndex(candidate => candidate.name === "Extract release notes");
    const publish = steps.findIndex(candidate => candidate.name === "Publish release");
    expect(extract).toBeGreaterThan(-1);
    expect(extract).toBeLessThan(publish);
    expect(steps[extract].run).toContain('node scripts/release-notes.mjs "$VERSION" CHANGELOG.md');
    expect(steps[publish].with.body_path).toBe("${{ runner.temp }}/release-notes.md");
  });
});
