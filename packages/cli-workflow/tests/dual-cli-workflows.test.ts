import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DUAL_CLI_WORKFLOW_CASES } from "./dual-cli-workflows/cases.js";
import {
  type CliRunResult,
  type DualCliCase,
  readWorkspaceFiles,
  resolveNativeCliPaths,
  runWithCppCli,
  runWithNodeCli,
  stopTestDaemon
} from "./dual-cli-workflows/harness.js";

const nativePaths = resolveNativeCliPaths();
const requireNative = process.env["NODETOOL_REQUIRE_NATIVE_CLI"] === "1";

function assertCaseResult(result: CliRunResult, testCase: DualCliCase): void {
  expect(result.exitCode, `[${result.runtime}] stderr:\n${result.stderr}`).toBe(
    testCase.expectedExitCode
  );
  expect(result.status, `[${result.runtime}] stderr:\n${result.stderr}`).toBe(
    testCase.expectedStatus
  );
  expect(result.outputs, `[${result.runtime}] outputs`).toEqual(testCase.expectedOutputs);

  if (testCase.expectedErrorIncludes) {
    expect(result.error, `[${result.runtime}] error`).toContain(testCase.expectedErrorIncludes);
  } else {
    expect(result.error, `[${result.runtime}] unexpected error`).toBeNull();
  }

  if (testCase.expectedWorkspaceFiles) {
    expect(
      readWorkspaceFiles(result.workspaceDir, testCase.expectedWorkspaceFiles),
      `[${result.runtime}] workspace files`
    ).toEqual(testCase.expectedWorkspaceFiles);
  }
}

describe("Dual CLI workflow suite (Node.js + C++ runtime)", () => {
  let rootDir: string;

  beforeAll(() => {
    rootDir = mkdtempSync(join(tmpdir(), "nodetool-dual-cli-"));
  });

  afterAll(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  if (requireNative && !nativePaths) {
    it("requires a built nodetool-graph-runner binary when NODETOOL_REQUIRE_NATIVE_CLI=1", () => {
      throw new Error(
        "NODETOOL_REQUIRE_NATIVE_CLI=1 is set, but nodetool-graph-runner or its guest bundle was not found."
      );
    });
  }

  for (const [index, testCase] of DUAL_CLI_WORKFLOW_CASES.entries()) {
    it.concurrent(
      testCase.name,
      async () => {
        const slug = `${String(index).padStart(2, "0")}-${testCase.name.replace(/[^a-z0-9]+/gi, "-")}`;
        const nodeDir = join(rootDir, `${slug}-node`);
        const cppDir = join(rootDir, `${slug}-cpp`);

        if (!nativePaths) {
          const nodeResult = await runWithNodeCli(testCase, nodeDir);
          assertCaseResult(nodeResult, testCase);
          return;
        }

        const [nodeResult, cppResult] = await Promise.all([
          runWithNodeCli(testCase, nodeDir),
          runWithCppCli(testCase, cppDir, nativePaths)
        ]);

        assertCaseResult(nodeResult, testCase);
        assertCaseResult(cppResult, testCase);

        expect(cppResult.exitCode).toBe(nodeResult.exitCode);
        expect(cppResult.status).toBe(nodeResult.status);
        expect(cppResult.outputs).toEqual(nodeResult.outputs);
        if (testCase.expectedErrorIncludes) {
          expect(cppResult.error).toBe(nodeResult.error);
        }
      },
      90_000
    );
  }

  it.skipIf(!nativePaths?.daemon)(
    "C++ CLI matches Node.js CLI when running with nodetool-daemon enabled",
    async () => {
      const paths = nativePaths;
      if (!paths?.daemon) {
        return;
      }
      const templateCase = DUAL_CLI_WORKFLOW_CASES[1]!;
      const nodeDir = join(rootDir, "daemon-parity-node");
      const cppDir = join(rootDir, "daemon-parity-cpp");

      try {
        const [nodeResult, cppResult] = await Promise.all([
          runWithNodeCli(templateCase, nodeDir),
          runWithCppCli(templateCase, cppDir, paths, { useDaemon: true })
        ]);
        assertCaseResult(nodeResult, templateCase);
        assertCaseResult(cppResult, templateCase);
        expect(cppResult.outputs).toEqual(nodeResult.outputs);
      } finally {
        await stopTestDaemon(paths.daemon, cppDir);
      }
    },
    90_000
  );

  it.skipIf(!nativePaths?.daemon || !nativePaths?.sidecar)(
    "C++ CLI runs nodetool.agents.Agent in daemon mode via provider sidecar",
    async () => {
      const paths = nativePaths;
      if (!paths?.daemon || !paths.sidecar) {
        return;
      }
      const agentCase: DualCliCase = {
        name: "agent node via provider bridge",
        graph: {
          nodes: [
            {
              id: "agent1",
              type: "nodetool.agents.Agent",
              data: {
                audio: [],
                cost_cap_usd: 5,
                history: [],
                image: [],
                max_tokens: 1024,
                max_turns: 5,
                model: {
                  id: "fake-model-v1",
                  name: "Fake LLM",
                  provider: "fake",
                  type: "language_model"
                },
                prompt: "Hello from daemon mode",
                system: "You are a friendly assistant",
                thread_id: "",
                timeout_s: 60,
                tools: []
              },
              dynamic_outputs: {},
              dynamic_properties: {},
              ui_properties: { bypassed: false }
            },
            {
              id: "out",
              type: "nodetool.workflows.base_node.Preview",
              data: { name: "text", value: null },
              dynamic_outputs: {},
              dynamic_properties: {},
              ui_properties: { bypassed: false }
            }
          ],
          edges: [
            {
              id: "e1",
              source: "agent1",
              sourceHandle: "text",
              target: "out",
              targetHandle: "value"
            }
          ]
        },
        expectedStatus: "completed",
        expectedExitCode: 0,
        expectedOutputs: { Preview: ["Hello, this is a fake response!"] }
      };
      const nodeDir = join(rootDir, "daemon-agent-node");
      const cppDir = join(rootDir, "daemon-agent-cpp");

      try {
        const [nodeResult, cppResult] = await Promise.all([
          runWithNodeCli(agentCase, nodeDir),
          runWithCppCli(agentCase, cppDir, paths, { useDaemon: true })
        ]);
        assertCaseResult(nodeResult, agentCase);
        assertCaseResult(cppResult, agentCase);
        expect(cppResult.outputs).toEqual(nodeResult.outputs);
      } finally {
        await stopTestDaemon(paths.daemon, cppDir);
      }
    },
    90_000
  );
});
