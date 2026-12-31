/**
 * Leg selection for the quality gate. A leg left off here never runs in CI,
 * so each rule is pinned against a synthetic package graph.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { readFileSync } from "node:fs";

import { computeAffected } from "../../packages/cli-harness/src/affected/affected.ts";
import * as changedFiles from "../../packages/cli-harness/src/harness/changed-files.ts";
import * as registry from "../../packages/cli-harness/src/harness/registry.ts";
import {
  NODE_CATALOG_MANIFESTS,
  NODE_CATALOG_PACKAGES,
  QUEUE_ONLY_LEGS,
  buildCiPlan,
  deferToQueue,
  fullCiPlan,
  harnessGateNeeded,
  harnessGateNeedsGameWorker,
  lockfileWorkspaces,
  shardOf
} from "../ci-plan.mjs";
import { MOBILE_DEPS } from "../test-affected.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const PACKAGES = [
  { name: "@nodetool-ai/protocol", dir: "packages/protocol", internalDeps: [] },
  { name: "@nodetool-ai/storage", dir: "packages/storage", internalDeps: [] },
  {
    name: "@nodetool-ai/node-sdk",
    dir: "packages/node-sdk",
    internalDeps: ["@nodetool-ai/protocol"],
    ownedPaths: ["packages/sandbox-packs"]
  },
  {
    name: "@nodetool-ai/base-nodes",
    dir: "packages/base-nodes",
    internalDeps: ["@nodetool-ai/protocol"]
  },
  {
    name: "@nodetool-ai/image-nodes",
    dir: "packages/image-nodes",
    internalDeps: ["@nodetool-ai/protocol"]
  },
  {
    name: "@nodetool-ai/workflow-runner",
    dir: "packages/workflow-runner",
    internalDeps: ["@nodetool-ai/base-nodes"]
  },
  {
    name: "@nodetool-ai/websocket",
    dir: "packages/websocket",
    internalDeps: ["@nodetool-ai/storage"]
  },
  {
    name: "@nodetool-ai/agents",
    dir: "packages/agents",
    internalDeps: ["@nodetool-ai/protocol"],
    ownedPaths: ["packages/system-skills"]
  },
  { name: "@nodetool-ai/runtime", dir: "packages/runtime", internalDeps: ["@nodetool-ai/protocol"] },
  {
    name: "@nodetool-ai/cli-server",
    dir: "packages/cli-server",
    internalDeps: ["@nodetool-ai/websocket"]
  },
  {
    name: "@nodetool-ai/reliability-harness",
    dir: "reliability/harness",
    internalDeps: ["@nodetool-ai/cli-server"]
  },
  {
    name: "nodetool",
    dir: "web",
    internalDeps: ["@nodetool-ai/protocol", "@nodetool-ai/workflow-runner"]
  },
  {
    name: "nodetool-electron",
    dir: "electron",
    internalDeps: ["@nodetool-ai/websocket"]
  },
  { name: "mobile", dir: "mobile", internalDeps: MOBILE_DEPS }
];

const gateNeeded = (files) => harnessGateNeeded(files, registry, changedFiles);
const gateGameWorker = (files) => harnessGateNeedsGameWorker(files, registry);
const plan = (files) => buildCiPlan(files, PACKAGES, computeAffected, gateNeeded, null, gateGameWorker);

describe("buildCiPlan", () => {
  it("runs only web's related tests for a web/src-only change", () => {
    expect(plan(["web/src/components/Foo.tsx"])).toEqual({
      ...fullCiPlan(),
      full: false,
      web: "related",
      electron: false,
      mobile: false,
      packages_websocket: false,
      packages_agents: false,
      packages_nodes: false,
      packages_core: false,
      packages_cli: false,
      packages_engine: false,
      packages_game: false,
      integration: false,
      workflow_runner_e2e: false,
      tsc6: false,
      docker: false,
      blender: false,
      node_catalog: false,
      // The registry maps web/src only to the expensive `debug` selfcheck,
      // which the gate skips without --expensive.
      harness_gate: false,
      harness_gate_game_worker: false,
      turbo_affected: true
    });
  });

  it("splits the former core shard into core, cli and engine", () => {
    expect(shardOf("@nodetool-ai/storage", "packages/storage")).toBe("test-packages-core");
    expect(shardOf("@nodetool-ai/cli", "packages/cli")).toBe("test-packages-cli");
    expect(shardOf("@nodetool-ai/cli-server", "packages/cli-server")).toBe("test-packages-cli");
    expect(shardOf("@nodetool-ai/reliability-harness", "reliability/harness")).toBe("test-packages-cli");
    expect(shardOf("@nodetool-ai/cli-game", "packages/cli-game")).toBe("test-packages-game");
    expect(shardOf("@nodetool-ai/client", "packages/client")).toBe("test-packages-core");
    expect(shardOf("@nodetool-ai/runtime", "packages/runtime")).toBe("test-packages-engine");
    expect(shardOf("@nodetool-ai/runtime-core", "packages/runtime-core")).toBe("test-packages-core");

    const cli = plan(["packages/cli-server/src/index.ts"]);
    expect([cli.packages_cli, cli.packages_core, cli.packages_engine]).toEqual([true, false, false]);
    const engine = plan(["packages/runtime/src/index.ts"]);
    expect([engine.packages_cli, engine.packages_core, engine.packages_engine]).toEqual([false, false, true]);
    // The reliability harness depends on cli-server, which depends on websocket.
    const upstream = plan(["packages/storage/src/index.ts"]);
    expect([upstream.packages_cli, upstream.packages_core, upstream.packages_engine]).toEqual([true, true, false]);
  });

  it("runs the macOS node catalog check only when the diff reaches a generator input", () => {
    expect(NODE_CATALOG_PACKAGES.has("@nodetool-ai/image-nodes")).toBe(true);
    expect(NODE_CATALOG_PACKAGES.has("@nodetool-ai/cli-server")).toBe(false);
    expect(NODE_CATALOG_MANIFESTS.has("packages/cli-server/package.json")).toBe(true);
    expect(NODE_CATALOG_MANIFESTS.has("packages/cli/package.json")).toBe(true);

    // A pack the generator imports, and a package that pack depends on.
    expect(plan(["packages/image-nodes/src/index.ts"]).node_catalog).toBe(true);
    expect(plan(["packages/protocol/src/index.ts"]).node_catalog).toBe(true);
    expect(plan(["packages/node-sdk/src/index.ts"]).node_catalog).toBe(true);
    // A command feature is read through its manifest only.
    expect(plan(["packages/cli-server/src/index.ts"]).node_catalog).toBe(false);
    expect(plan(["packages/cli-server/package.json"]).node_catalog).toBe(true);
    // The generator itself, which PATH_CHECKS keeps out of the global set.
    const generator = plan(["scripts/node-catalog/tiers.mjs"]);
    expect(generator.full).toBe(false);
    expect(generator.node_catalog).toBe(true);
    // Nothing the generator loads.
    for (const file of ["web/src/components/Foo.tsx", "electron/src/main.ts", "packages/websocket/src/server.ts", "packages/storage/src/index.ts"]) {
      expect(plan([file]).node_catalog, file).toBe(false);
    }
    expect(fullCiPlan().node_catalog).toBe(true);
    expect(plan(["package-lock.json"]).node_catalog).toBe(true);
  });

  it("keeps the fail-safe plans in the workflows in step with fullCiPlan", () => {
    const { turbo_affected: _, ...legs } = fullCiPlan();
    for (const [file, count] of [[".github/workflows/test.yml", 1], [".github/workflows/quality-checks.yml", 1]]) {
      const source = readFileSync(resolve(REPO_ROOT, file), "utf8");
      const fallbacks = [...source.matchAll(/'(?:plan=)?(\{"full":true,[^']+\})'/g)].map(([, json]) => JSON.parse(json));
      expect(fallbacks, file).toHaveLength(count);
      for (const fallback of fallbacks) {
        expect(fallback, file).toEqual(legs);
      }
    }
  });

  it("runs the Blender render suites only when blender-nodes itself changes", () => {
    expect(plan(["packages/blender-nodes/src/run-job.ts"]).blender).toBe(true);
    expect(plan(["packages/blender-nodes/blender_ops/render.py"]).blender).toBe(true);
    expect(plan(["packages/image-nodes/src/index.ts"]).blender).toBe(false);
    expect(plan(["packages/protocol/src/index.ts"]).blender).toBe(false);
    expect(fullCiPlan().blender).toBe(true);
  });

  it("runs web's whole suite when its test setup changes", () => {
    expect(plan(["web/src/setupTests.ts"]).web).toBe("full");
    expect(plan(["web/src/__mocks__/emptyModule.ts"]).web).toBe("full");
    expect(plan(["web/jest.config.ts"]).web).toBe("full");
  });

  it("runs electron alone for an electron-only change", () => {
    const p = plan(["electron/src/main.ts"]);
    expect(p.electron).toBe(true);
    expect(p.web).toBe("none");
    expect(p.mobile).toBe(false);
    expect(p.packages_core || p.packages_nodes || p.integration).toBe(false);
  });

  it("selects the backend shard and dependents of a changed package", () => {
    const p = plan(["packages/storage/src/index.ts"]);
    expect(p.packages_core).toBe(true);
    expect(p.packages_websocket).toBe(true);
    expect(p.electron).toBe(true);
    expect(p.web).toBe("none");
    expect(p.packages_nodes).toBe(false);
  });

  it("puts *-nodes and workflow-runner in the nodes shard", () => {
    const p = plan(["packages/base-nodes/src/index.ts"]);
    expect(p.packages_nodes).toBe(true);
    expect(p.packages_core).toBe(false);
    expect(p.integration).toBe(true);
    expect(p.workflow_runner_e2e).toBe(true);
    expect(p.web).toBe("full");

    const leaf = plan(["packages/image-nodes/src/index.ts"]);
    expect(leaf.packages_nodes).toBe(true);
    expect(leaf.integration).toBe(false);
    expect(leaf.web).toBe("none");
  });

  it("runs mobile when a package it compiles from source changes", () => {
    expect(plan(["packages/protocol/src/index.ts"]).mobile).toBe(true);
  });

  it("runs the TypeScript 6 build only for manifest and tsconfig changes", () => {
    expect(plan(["packages/storage/src/index.ts"]).tsc6).toBe(false);
    expect(plan(["packages/storage/package.json"]).tsc6).toBe(true);
    expect(plan(["packages/storage/tsconfig.build.json"]).tsc6).toBe(true);
  });

  it("runs the docker leg only when the image's own inputs change", () => {
    expect(plan(["packages/image-nodes/src/index.ts"]).docker).toBe(false);
    expect(plan(["Dockerfile"])).toEqual({ ...fullCiPlan(), harness_gate: gateNeeded(["Dockerfile"]) });
    expect(plan(["scripts/docker-smoke.mjs"]).docker).toBe(true);
  });

  it("runs the docker leg for the manifests and build scripts the Dockerfile copies", () => {
    for (const file of [
      "package.json",
      "package-lock.json",
      "packages/storage/package.json",
      "reliability/harness/package.json",
      "web/package.json",
      "electron/scripts/rebuild-native.mjs",
      "tsconfig.build.json",
      "turbo.json",
      "scripts/bundle-backend.mjs",
      "scripts/backend-server-build-options.mjs",
      "scripts/verify-backend-bundle.mjs"
    ]) {
      expect(plan([file]).docker).toBe(true);
    }
    expect(plan(["packages/storage/src/package.json"]).docker).toBe(false);
  });

  it("runs everything for a root config change", () => {
    expect(plan(["package-lock.json"])).toEqual(fullCiPlan());
    expect(plan(["turbo.json"]).full).toBe(true);
  });

  it("runs everything when the gate's own definition changes", () => {
    for (const file of [
      ".github/workflows/quality-checks.yml",
      ".github/workflows/test.yml",
      ".github/actions/setup-build/action.yml",
      "scripts/ci-plan.mjs"
    ]) {
      expect(plan([file]).full).toBe(true);
    }
  });

  it("runs a full plan without --affected, which would select no task", () => {
    expect(plan(["scripts/run-vitest.mjs"])).toEqual({ ...fullCiPlan(), docker: false });
    expect(fullCiPlan().turbo_affected).toBe(false);
  });

  it("runs the owner's shards without --affected for a path outside its directory", () => {
    const p = plan(["packages/system-skills/api-agents/SKILL.md"]);
    expect(p.full).toBe(false);
    expect(p.packages_agents).toBe(true);
    expect(p.packages_core).toBe(false);
    expect(p.turbo_affected).toBe(false);
  });

  it("drops --affected for Markdown in an owned path, which DOC_ONLY reads as prose", () => {
    for (const file of [
      "packages/sandbox-packs/sandbox-aws/SKILL.md",
      "packages/sandbox-packs/README.md"
    ]) {
      const p = plan([file]);
      expect(p.full).toBe(false);
      // node-sdk owns the packs and runs in the engine shard.
      expect(p.packages_engine).toBe(true);
      expect(p.turbo_affected).toBe(false);
    }
  });

  it("keeps --affected when every changed file sits in a workspace directory", () => {
    expect(plan(["packages/agents/src/index.ts"]).turbo_affected).toBe(true);
    expect(plan(["packages/agents/src/index.ts", "docs/index.md"]).turbo_affected).toBe(true);
  });

  it("skips typecheck for a native-only diff", () => {
    for (const file of [
      "native/timeline/src/edit/Timeline.cpp",
      "native/timeline-player/src/Player.cpp",
      "native/node-editor/src/ui/EditorWindow.cpp"
    ]) {
      const p = plan([file]);
      expect(p.full, file).toBe(false);
      expect(p.typecheck, file).toBe(false);
    }
    // No selfcheck covers the player, and C++ is not gate-relevant code.
    expect(plan(["native/timeline-player/src/Player.cpp"]).harness_gate).toBe(false);
    // The native UI design check covers the timeline sources.
    expect(plan(["native/timeline/src/edit/Timeline.cpp"]).harness_gate).toBe(true);
  });

  it("keeps the harness gate for native code a selfcheck covers", () => {
    const p = plan(["native/graph-runner/guest/host/agents.mjs"]);
    expect(p.typecheck).toBe(false);
    expect(p.harness_gate).toBe(true);
  });

  it("leaves lint-only and tooling-only files to the lint leg and the harness gate", () => {
    for (const file of [
      ".oxlintrc.anti-slop-enforced.json",
      ".agents/skills/finetune-chat-model/scripts/compare.py",
      "scripts/finetune/train.py"
    ]) {
      const p = plan([file]);
      expect(p.full, file).toBe(false);
      expect(p.typecheck, file).toBe(false);
    }
    for (const file of ["scripts/crap-score.mjs", "scripts/__tests__/crap-score.test.mjs"]) {
      const p = plan([file]);
      expect(p.full, file).toBe(false);
      expect(p.typecheck, file).toBe(false);
      // `repo-scripts` runs `npm run test:scripts`.
      expect(p.harness_gate, file).toBe(true);
    }
  });

  it("keeps typecheck for a script outside TYPECHECK_FREE", () => {
    expect(plan(["scripts/validate-examples.mjs"]).typecheck).toBe(true);
    expect(plan(["packages/storage/src/index.ts"]).typecheck).toBe(true);
    expect(fullCiPlan().typecheck).toBe(true);
  });

  it("builds the native game worker for the harness gate only when a selected selfcheck spawns it", () => {
    // The game editor selects `game-flow`, and the 3D editor selects
    // `capability-suites` through the model3d surface. Both run agent and game
    // runtime suites that spawn native/game/build/game-worker.
    for (const file of [
      "web/src/components/game/shell/GameEditorShell.tsx",
      "packages/model3d-editor/src/Model3DEditor.tsx",
      "web/src/editor_host/model3d/Model3DControls.tsx"
    ]) {
      const p = plan([file]);
      expect(p.harness_gate, file).toBe(true);
      expect(p.harness_gate_game_worker, file).toBe(true);
    }
    // `repo-scripts` runs `npm run test:scripts`, which needs no worker.
    const scriptsOnly = plan(["scripts/crap-score.mjs"]);
    expect(scriptsOnly.harness_gate).toBe(true);
    expect(scriptsOnly.harness_gate_game_worker).toBe(false);
    // Prose selects no selfcheck.
    expect(plan(["docs/index.md"]).harness_gate_game_worker).toBe(false);
    // A global gate file selects every selfcheck, the game suites among them.
    expect(gateGameWorker(["package-lock.json"])).toBe(true);
    // Without a predicate the gate leg always builds it.
    expect(buildCiPlan(["web/src/a.ts"], PACKAGES, computeAffected).harness_gate_game_worker).toBe(true);
  });

  it("runs the harness gate whenever it would run a check or fail", () => {
    // A global gate file selects every selfcheck.
    expect(plan(["package-lock.json"]).harness_gate).toBe(true);
    // The gate compares the capability table with the base.
    expect(gateNeeded(["packages/cli-harness/src/harness/capability-table.ts"])).toBe(true);
    // A code file no surface claims fails the gate.
    expect(gateNeeded(["unclaimed-dir/tool.mjs"])).toBe(true);
    // A cheap selfcheck covers the workflow-execution surface.
    expect(gateNeeded(["packages/kernel/src/index.ts"])).toBe(true);
    // Prose selects nothing.
    expect(gateNeeded(["docs/index.md"])).toBe(false);
    // Without a predicate the gate always runs.
    expect(buildCiPlan(["web/src/a.ts"], PACKAGES, computeAffected).harness_gate).toBe(true);
  });

  it("scopes a lockfile change to the workspaces whose tree it reaches", () => {
    const lock = (versions) => ({
      lockfileVersion: 3,
      packages: {
        "": { name: "root", workspaces: ["packages/storage", "packages/websocket", "web"], devDependencies: { vitest: "^5" } },
        "node_modules/vitest": { version: versions.vitest ?? "5.1.0" },
        "packages/storage": { name: "@nodetool-ai/storage", dependencies: { sharp: "^1" } },
        "packages/websocket": { name: "@nodetool-ai/websocket", dependencies: { "@nodetool-ai/storage": "*", fastify: "^5" } },
        web: { name: "nodetool", dependencies: { react: "^19" } },
        "node_modules/@nodetool-ai/storage": { resolved: "packages/storage", link: true },
        "node_modules/sharp": { version: versions.sharp ?? "1.0.0", dependencies: { "detect-libc": "^2" } },
        "node_modules/detect-libc": { version: versions.libc ?? "2.0.0" },
        "packages/websocket/node_modules/fastify": { version: versions.fastify ?? "5.0.0" },
        "node_modules/react": { version: "19.0.0" }
      }
    });
    const dirs = ["packages/storage", "packages/websocket", "web"];
    // A transitive dependency of storage only, not websocket through the link.
    expect(lockfileWorkspaces(lock({}), lock({ libc: "2.0.1" }), dirs)).toEqual(["packages/storage"]);
    // A nested install resolves for its own workspace.
    expect(lockfileWorkspaces(lock({}), lock({ fastify: "5.0.1" }), dirs)).toEqual(["packages/websocket"]);
    // The root's dev tools run every suite.
    expect(lockfileWorkspaces(lock({}), lock({ vitest: "5.2.0" }), dirs)).toBeNull();
    expect(lockfileWorkspaces(null, lock({}), dirs)).toBeNull();
    // An entry no tree reaches selects nothing.
    const extra = lock({});
    extra.packages["node_modules/unused"] = { version: "1.0.0" };
    expect(lockfileWorkspaces(lock({}), extra, dirs)).toEqual([]);

    const scoped = buildCiPlan(
      ["package-lock.json", "packages/storage/package.json"],
      PACKAGES,
      computeAffected,
      gateNeeded,
      ["packages/storage"]
    );
    expect(scoped.full).toBe(false);
    expect(scoped.packages_core).toBe(true);
    expect(scoped.packages_websocket).toBe(true);
    expect(scoped.packages_nodes).toBe(false);
    expect(scoped.turbo_affected).toBe(false);
    // The image and the TypeScript 6 build read the lockfile itself.
    expect(scoped.docker).toBe(true);
    expect(scoped.tsc6).toBe(true);
    // Without a scope the lockfile runs everything.
    expect(plan(["package-lock.json"]).full).toBe(true);
    expect(buildCiPlan(["package-lock.json"], PACKAGES, computeAffected, gateNeeded, null).full).toBe(true);
  });

  it("selects nothing for documentation outside every workspace", () => {
    const { turbo_affected: _, ...legs } = plan(["docs/index.md", "AGENTS.md"]);
    expect(Object.values(legs).filter((v) => v === true || v === "full" || v === "related")).toEqual([]);
  });
});

describe("ci-plan run", () => {
  it.each([
    {
      name: "runs both full app suites for a global change with a supplied base",
      files: ["scripts/graph-resource-fixtures.mjs"],
      expectedArgs: [
        ["test", "--workspace=electron"],
        ["--prefix", "mobile", "test"]
      ]
    },
    {
      name: "runs only related electron tests for an electron-only change",
      files: ["electron/src/main.ts"],
      expectedArgs: [
        [
          "test", "--workspace=electron", "--", "--findRelatedTests",
          resolve(REPO_ROOT, "electron/src/main.ts"), "--passWithNoTests"
        ]
      ]
    },
    {
      name: "runs only related mobile tests for a mobile-only change",
      files: ["mobile/src/App.tsx"],
      expectedArgs: [
        [
          "--prefix", "mobile", "test", "--", "--findRelatedTests",
          resolve(REPO_ROOT, "mobile/src/App.tsx"), "--passWithNoTests"
        ]
      ]
    },
    {
      name: "skips both apps for a web-only change",
      files: ["web/src/components/Foo.tsx"],
      expectedArgs: []
    }
  ])("$name", async ({ files, expectedArgs }) => {
    const originalArgv = process.argv;
    const base = "515bd2803fd393127783ba356c6c69b4c956febe";
    const execFileSync = vi.fn((_command, args) =>
      args[0] === "diff" ? `${files.join("\n")}\n` : ""
    );
    const spawnSync = vi.fn(() => ({ status: 0 }));
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.doMock("node:child_process", () => ({ execFileSync, spawnSync }));
    vi.resetModules();
    process.argv = [
      process.execPath,
      fileURLToPath(new URL("../ci-plan.mjs", import.meta.url)),
      "run", "electron", "mobile", "--base", base
    ];
    try {
      await import("../ci-plan.mjs");
      expect(execFileSync).toHaveBeenCalledWith(
        "git", ["diff", "--name-only", "--no-renames", base, "HEAD"], expect.any(Object)
      );
      expect(spawnSync.mock.calls.map(([command, args]) => [command, args])).toEqual(
        expectedArgs.map((args) => ["npm", args])
      );
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      process.argv = originalArgv;
      vi.doUnmock("node:child_process");
      vi.restoreAllMocks();
      vi.resetModules();
    }
  });
});

describe("ci-plan run with test arguments", () => {
  it.each([
    {
      name: "appends them to a related-tests step, which already has a separator",
      files: ["web/src/components/Foo.tsx"],
      expected: [
        "test", "--workspace=web", "--", "--findRelatedTests",
        resolve(REPO_ROOT, "web/src/components/Foo.tsx"), "--passWithNoTests", "--shard=2/3"
      ]
    },
    {
      name: "adds the separator a full-suite step lacks",
      files: ["packages/protocol/src/index.ts"],
      expected: ["test", "--workspace=web", "--", "--shard=2/3"]
    }
  ])("$name", async ({ files, expected }) => {
    const originalArgv = process.argv;
    const base = "515bd2803fd393127783ba356c6c69b4c956febe";
    const execFileSync = vi.fn((_command, args) => (args[0] === "diff" ? `${files.join("\n")}\n` : ""));
    const spawnSync = vi.fn(() => ({ status: 0 }));
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.doMock("node:child_process", () => ({ execFileSync, spawnSync }));
    vi.resetModules();
    process.argv = [
      process.execPath,
      fileURLToPath(new URL("../ci-plan.mjs", import.meta.url)),
      "run", "web", "--base", base, "--", "--shard=2/3"
    ];
    try {
      await import("../ci-plan.mjs");
      expect(spawnSync.mock.calls.map(([command, args]) => [command, args])).toEqual([["npm", expected]]);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      process.argv = originalArgv;
      vi.doUnmock("node:child_process");
      vi.restoreAllMocks();
      vi.resetModules();
    }
  });
});

describe("deferToQueue", () => {
  it("turns off only the queue-only legs and names the ones it turned off", () => {
    const full = fullCiPlan();
    const deferred = deferToQueue(full);
    expect(deferred.deferred_to_queue).toEqual(QUEUE_ONLY_LEGS);
    for (const leg of QUEUE_ONLY_LEGS) {
      expect(full[leg], leg).toBe(true);
      expect(deferred[leg], leg).toBe(false);
    }
    const { deferred_to_queue: _, ...rest } = deferred;
    for (const [leg, value] of Object.entries(rest)) {
      if (!QUEUE_ONLY_LEGS.includes(leg)) expect(value, leg).toEqual(full[leg]);
    }
  });

  it("keeps every required test leg on the pull request", () => {
    for (const leg of ["web", "electron", "mobile", "packages_websocket", "packages_agents", "packages_nodes", "packages_core", "packages_cli", "packages_engine", "packages_game", "blender"]) {
      expect(QUEUE_ONLY_LEGS).not.toContain(leg);
    }
  });

  it("lists only legs the diff did not already leave off", () => {
    const p = plan(["packages/image-nodes/src/index.ts"]);
    expect(p.node_catalog).toBe(true);
    expect(p.integration).toBe(false);
    expect(deferToQueue(p).deferred_to_queue).toEqual(["node_catalog"]);
    expect(deferToQueue(plan(["web/src/components/Foo.tsx"])).deferred_to_queue).toEqual([]);
  });

  it("loads the harness registry from source under plain Node", () => {
    // The `changes` job runs the planner with no install: Node strips the
    // registry's types, and the planner's resolve hook maps its `.js`
    // imports to the `.ts` sources. A registry Node cannot strip fails here
    // instead of turning every CI run into a full one.
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
    const out = execFileSync(process.execPath, ["scripts/ci-plan.mjs", "plan", "--base", head, "--head", head], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: "" }
    });
    const planned = JSON.parse(out.slice(out.indexOf("{")));
    expect(planned.full).toBe(false);
    expect(planned.harness_gate).toBe(false);
    expect(planned.typecheck).toBe(false);
  });

  it("is applied by the plan command only with --defer-to-queue", async () => {
    const originalArgv = process.argv;
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const [flag, expected] of [[[], fullCiPlan()], [["--defer-to-queue"], deferToQueue(fullCiPlan())]]) {
        vi.resetModules();
        process.argv = [process.execPath, fileURLToPath(new URL("../ci-plan.mjs", import.meta.url)), "plan", ...flag];
        await import("../ci-plan.mjs");
        expect(JSON.parse(log.mock.calls.at(-1)[0])).toEqual(expected);
        expect(exit).toHaveBeenLastCalledWith(0);
      }
    } finally {
      process.argv = originalArgv;
      vi.restoreAllMocks();
      vi.resetModules();
    }
  });
});
