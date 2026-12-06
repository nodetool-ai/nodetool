import { readFileSync } from "node:fs";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

const workflow = yaml.load(
  readFileSync(new URL("../../.github/workflows/native-graph-runner.yml", import.meta.url), "utf8"),
);
const build = workflow.jobs.build;
const select = build.steps.find((step) => step.id === "select");

describe("native graph runner workflow", () => {
  it("selects affected tests on pull requests and pushes, diffing a push against its before commit", () => {
    expect(select).toBeDefined();
    expect(select.if).toBe("github.event_name == 'pull_request' || github.event_name == 'push'");
    expect(select["continue-on-error"]).toBe(true);
    expect(select.env.PUSH_BEFORE).toBe("${{ github.event.before }}");
    expect(select.run).toContain('base="$PUSH_BEFORE"');
    expect(select.run).toContain('--base "$base"');
    const test = build.steps.find((step) => step.name === "Test");
    expect(test.if).toBe("steps.select.outputs.run != 'false'");
  });

  it("runs every test nightly, only when main changed a watched path", () => {
    expect(workflow.on.schedule).toHaveLength(1);
    const watched = workflow.jobs.changes.steps[0].env.WATCHED_PATHS.split(/\s+/).filter(Boolean);
    for (const path of workflow.on.push.paths) {
      expect(watched.some((dir) => path === dir || path.startsWith(`${dir}/`))).toBe(true);
    }
    expect(build.needs).toContain("changes");
    expect(build.if).toBe("needs.changes.outputs.run == 'true'");
    expect(workflow.jobs["ci-image"].if).toBe("needs.changes.outputs.run == 'true'");
  });

  it("keeps the event in the concurrency group so push and nightly runs never replace each other", () => {
    expect(workflow.concurrency.group).toContain("${{ github.event_name }}");
  });

  it("runs pull requests and pushes for native paths and contract files, not whole backend packages", () => {
    for (const event of ["pull_request", "push"]) {
      const paths = workflow.on[event].paths;
      expect(paths).toContain("native/host/**");
      expect(paths).toContain("packages/runtime-core/tests/host-contract/**");
      expect(paths).toContain("packages/models/src/schema/**");
      expect(paths.filter((path) => /^packages\/[^/]+\/\*\*$/.test(path))).toEqual([]);
    }
  });

  it("watches the backend packages the runner bundles or starts in the nightly run", () => {
    const watched = workflow.jobs.changes.steps[0].env.WATCHED_PATHS.split(/\s+/).filter(Boolean);
    for (const path of [
      "packages/sdk",
      "packages/runtime-core",
      "packages/protocol",
      "packages/document-services",
      "packages/websocket/src/trpc"
    ]) {
      expect(watched).toContain(path);
    }
  });

  it("builds, tests, and lints native/host across matrix legs with Qt 6.12", () => {
    const qtStep = build.steps.find((step) => step.id === "editor_qt");
    expect(qtStep).toBeDefined();
    expect(qtStep.if).not.toContain("matrix.name == 'Release'");
    expect(qtStep.run).toContain("qtwebsockets");
    expect(qtStep.run).toContain("QT_PREFIX=");

    const hostStep = build.steps.find((step) => step.name === "Build and test native/host (NodeTool.Host)");
    expect(hostStep).toBeDefined();
    expect(hostStep.if).not.toContain("matrix.name == 'Release'");
    expect(hostStep.run).toContain("cmake -S native/host -B native/host/build");
    expect(hostStep.run).toContain("--target host-tests");
    expect(hostStep.run).toContain("ctest --test-dir native/host/build --output-on-failure --timeout 300");

    const hostLint = build.steps.find((step) => step.name === "Lint changed native/host C++ (clang-tidy, clazy)");
    expect(hostLint).toBeDefined();
    expect(hostLint.run).toContain("node scripts/native-lint.mjs --build native/host/build --require-clazy --base HEAD^1");
    expect(hostLint.run).toContain("--paths native/host/");
  });
});
