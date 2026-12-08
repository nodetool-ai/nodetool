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
      if (path.startsWith("!")) continue;
      expect(watched.some((dir) => path === dir || path.startsWith(`${dir}/`))).toBe(true);
    }
    expect(build.needs).toContain("changes");
    expect(build.if).toContain("needs.changes.outputs.run == 'true'");
    expect(workflow.jobs["ci-image"].if).toBe("needs.changes.outputs.run == 'true'");
  });

  it("keeps the event in the concurrency group so push and nightly runs never replace each other", () => {
    expect(workflow.concurrency.group).toContain("${{ github.event_name }}");
  });

  it("runs pull requests and pushes for native paths and contract files, not whole backend packages", () => {
    for (const event of ["pull_request", "push"]) {
      const paths = workflow.on[event].paths;
      for (const path of [
        "native/account/**",
        "native/core/**",
        "native/net/**",
        "native/qt-bridge/**",
        "native/app-host/**",
        "native/datastore/**",
        "native/server-session/**",
        "native/media-store/**",
        "native/documents/**",
        "native/rows/**",
        "native/protocol/**",
        "native/providers/**",
        "native/secrets/**",
        "native/settings/**",
        "native/legacy-server-client/**"
      ]) {
        expect(paths).toContain(path);
      }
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

  it("installs Qt 6.12 for the build job and does not build the removed native/host umbrella", () => {
    const qtStep = build.steps.find((step) => step.id === "editor_qt");
    expect(qtStep).toBeDefined();
    expect(qtStep.run).toContain("qtwebsockets");
    expect(qtStep.run).toContain("QT_PREFIX=");
    // The build job does not build the removed native/host umbrella.
    expect(build.steps.some((step) => (step.run ?? "").includes("cmake -S native/host"))).toBe(false);
  });

  it("builds and tests each affected flat native domain module as its own project, in every sanitizer leg", () => {
    const select = workflow.jobs["host-select"].steps.find((step) => step.id === "select");
    expect(select.run).toContain("node scripts/test-affected-native.mjs --components --json --base HEAD^1");
    expect(select.run).toContain(
      'IN("account", "core", "net", "qt-bridge", "app-host", "datastore", "server-session", "media-store", "documents", "rows", "runs", "protocol", "providers", "secrets", "settings")',
    );

    const host = workflow.jobs.host;
    expect(host.needs).toEqual(["changes", "ci-image", "ts-dist", "host-select"]);
    expect(host.strategy.matrix.group).toBe("${{ fromJSON(needs.host-select.outputs.groups) }}");
    expect(host.strategy.matrix.leg).toContain('"name":"Release"');
    expect(host.strategy.matrix.leg).toContain('"name":"ASan and UBSan"');
    expect(host.strategy.matrix.leg).toContain('"name":"TSan"');
    expect(host.strategy.matrix.leg).toContain("'full-matrix'");
    const step = (name) => host.steps.find((s) => s.name === name);
    const buildTestLint = step("Configure, build, test, and lint components").run;
    expect(buildTestLint).toContain('cmake -S "native/$COMPONENT" -B "native/$COMPONENT/build"');
    expect(buildTestLint).toContain('ctest --test-dir "native/$COMPONENT/build" --output-on-failure --no-tests=error');
    expect(buildTestLint).toContain('lint_paths=("native/$COMPONENT/")');
    expect(buildTestLint).toContain('if [[ "$COMPONENT" == "protocol" ]]; then');
    expect(buildTestLint).toContain("native/protocol/src/validation.cpp");
    expect(buildTestLint).toContain("native/protocol/src/refs.cpp");
    expect(buildTestLint).toContain("native/protocol/src/rules.cpp");
    expect(buildTestLint).toContain("native/protocol/tests/");
    expect(buildTestLint).toContain('--paths "${lint_paths[@]}"');
    expect(step("Pinned native dependencies").uses).toBe("./.github/actions/graph-runner-deps");
  });
});
