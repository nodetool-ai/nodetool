import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  applyWorkflowDelta,
  createWorkflowHandle,
  evaluateWorkflowBatch,
  evaluateWorkflowOp,
  loadWasmWorkflowCore,
  loadWorkflowCore,
  type DocumentCoreCallResult,
  type WorkflowCoreModule,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const WORKFLOW_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_workflow_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(WORKFLOW_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type WorkflowCliCommand =
  | { action: "init"; initialJson: string }
  | {
      action: "applyOp";
      opJson: string;
      idSeed: string;
      batchOpIndex: number;
      contractsJson: string;
    }
  | {
      action: "applyBatch";
      opsJson: string;
      idSeed: string;
      contractsJson: string;
    }
  | { action: "applyDelta"; deltaJson: string }
  | { action: "getSnapshot"; indent: number }
  | { action: "analyzeCode"; code: string }
  | { action: "dispose" }
  | { action: "setLocale"; locale: string };

interface CliResult {
  status: number;
  json?: string;
  disposed?: boolean;
  applied?: string;
}

function sha256MintOracle(idSeed: string, batchOpIndex: number, mintOrdinal: number): string {
  return createHash("sha256")
    .update(`${idSeed}:${batchOpIndex}:${mintOrdinal}`)
    .digest("hex")
    .slice(0, 32);
}

function runStaticWorkflowCli(commands: readonly WorkflowCliCommand[]): CliResult[] {
  const stdout = execFileSync(WORKFLOW_CLI_PATH, [], {
    input: JSON.stringify(commands),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnWorkflowModule(
  core: WorkflowCoreModule,
  commands: readonly WorkflowCliCommand[]
): CliResult[] {
  const handle = core.createWorkflowHandle();
  const results: CliResult[] = [];
  try {
    for (const cmd of commands) {
      if (cmd.action === "setLocale") {
        results.push({ status: NT_DOC_STATUS.OK, applied: "js" });
        continue;
      }
      if (cmd.action === "dispose") {
        handle.dispose();
        results.push({
          status: NT_DOC_STATUS.OK,
          json: '{"ok":true}',
          disposed: handle.isDisposed(),
        });
        continue;
      }
      let res: DocumentCoreCallResult;
      switch (cmd.action) {
        case "init":
          res = handle.getSnapshot(0);
          break;
        case "applyOp":
          res = handle.applyOp(cmd.opJson, cmd.idSeed, cmd.batchOpIndex, cmd.contractsJson);
          break;
        case "applyBatch":
          res = handle.applyBatch(cmd.opsJson, cmd.idSeed, cmd.contractsJson);
          break;
        case "applyDelta":
          res = handle.applyDelta(cmd.deltaJson);
          break;
        case "getSnapshot":
          res = handle.getSnapshot(cmd.indent);
          break;
        case "analyzeCode":
          res = handle.analyzeCode(cmd.code);
          break;
      }
      results.push({ status: res.status, json: res.json });
    }
  } finally {
    handle.dispose();
  }
  return results;
}

const FULL_CONTRACTS = JSON.stringify({
  "nodetool.text.Text": {
    properties: [
      { name: "text", type: { type: "str" }, default: "default-text" },
      { name: "hidden_opt", type: { type: "str" }, default: "h1" },
    ],
    outputs: [{ name: "output", type: { type: "str" } }],
    inline_fields: ["text"],
    input_fields: [],
    static_input_names: ["text", "hidden_opt"],
    static_output_names: ["output"],
  },
  "nodetool.text.Concat": {
    properties: [
      { name: "a", type: { type: "str" }, default: "" },
      { name: "items", type: { type: "list", type_args: [{ type: "str" }] } },
      { name: "any_items", type: { type: "list", type_args: [{ type: "any" }] } },
    ],
    outputs: [{ name: "output", type: { type: "str" } }],
    inline_fields: ["a"],
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
    allowed_dynamic_slot_types: ["str", "int", "list[str]"],
    static_input_names: ["a", "items", "any_items"],
    static_output_names: ["output"],
  },
  "nodetool.control.Loop": {
    properties: [
      { name: "initial", type: { type: "any" } },
      { name: "next", type: { type: "any" } },
      { name: "condition", type: { type: "bool" } },
    ],
    outputs: [{ name: "value", type: { type: "any" } }],
    loop_feedback_ports: ["next", "condition"],
  },
  "nodetool.control.Reroute": {
    properties: [{ name: "input_value", type: { type: "any" }, default: null }],
    outputs: [{ name: "output", type: { type: "any" } }],
  },
  "nodetool.code.Code": {
    properties: [{ name: "code", type: { type: "str" }, default: "" }],
    outputs: [],
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
  },
  "nodetool.workflows.base_node.Group": {
    properties: [{ name: "headline", type: { type: "str" }, default: "Group" }],
    outputs: [],
  },
  "nodetool.workflows.base_node.Comment": {
    properties: [{ name: "comment", type: { type: "str" }, default: "" }],
    outputs: [],
  },
  "nodetool.workflows.subgraph.Subgraph": {
    properties: [],
    outputs: [],
  },
  "nodetool.workflows.workflow_node.Workflow": {
    properties: [],
    outputs: [],
  },
  "nodetool.input.StringInput": {
    properties: [{ name: "name", type: { type: "str" }, default: "in" }],
    outputs: [{ name: "output", type: { type: "str" } }],
  },
});

describe("Workflow core three-target equivalence (static C++20 vs N-API vs WASM)", () => {
  it("produces byte-identical outcomes across ALL 34 canonical workflow ops, idSeed determinism, NodeTypeContract families, batch rollback, and de_DE.UTF-8 locale", async () => {
    const wasmCore = await loadWasmWorkflowCore();
    expect(wasmCore.backend).toBe("wasm");

    const seed = "0123456789abcdef0123456789abcdef";
    const mintedNodeId = sha256MintOracle(seed, 2, 0);
    const mintedEdgeId = sha256MintOracle(seed, 5, 0);
    const mintedRerouteId = sha256MintOracle(seed, 14, 0);
    const mintedUpstreamEdgeId = sha256MintOracle(seed, 14, 1);
    const mintedGroupId = sha256MintOracle(seed, 18, 0);
    const mintedLinkId = sha256MintOracle(seed, 22, 0);
    const mintedLinkNodesId = sha256MintOracle(seed, 23, 0);

    const opCmd = (
      op: Record<string, unknown>,
      batchOpIndex: number,
      contractsJson = FULL_CONTRACTS
    ): WorkflowCliCommand => ({
      action: "applyOp",
      opJson: JSON.stringify(op),
      idSeed: seed,
      batchOpIndex,
      contractsJson,
    });

    const commands: WorkflowCliCommand[] = [
      // Activate comma-decimal locale in static C++20 CLI
      { action: "setLocale", locale: "de_DE.UTF-8" },

      // 0: Refusal when NodeTypeContract is omitted (BAD_REQUEST / missing_node_type_contract)
      opCmd({ op: "addNode", node: { id: "missing_c", type: "nodetool.text.Text" } }, 0, "{}"),

      // 1: addNode with explicit ID + float coordinates under de_DE.UTF-8
      opCmd(
        {
          op: "addNode",
          node: {
            id: "n1",
            type: "nodetool.text.Text",
            ui_properties: { position: { x: 1.5, y: 1e-6 } },
          },
        },
        1
      ),

      // 2: addNode with omitted ID -> deterministic idSeed minting
      opCmd(
        {
          op: "addNode",
          node: {
            type: "nodetool.text.Concat",
            ui_properties: { position: { x: 250.25, y: 1e21 } },
          },
        },
        2
      ),

      // 3: addNode n3 + comment + subgraph + workflow_node + code node + loop
      opCmd(
        {
          op: "addNode",
          node: { id: "n3", type: "nodetool.text.Text", ui_properties: { position: { x: 40, y: 180 } } },
        },
        3
      ),
      opCmd(
        {
          op: "addNode",
          node: { id: "cmt1", type: "nodetool.workflows.base_node.Comment", ui_properties: { position: { x: 400, y: 20 } } },
        },
        4
      ),

      // 5: addEdge with deterministic ID + duplicate idempotent no-op + exposeConnectedInput + declareDynamicInput
      opCmd(
        {
          op: "addEdge",
          edge: { source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "a" },
        },
        5
      ),
      // 6: Exact duplicate edge -> idempotent changed:false
      opCmd(
        {
          op: "addEdge",
          edge: { source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "a" },
        },
        6
      ),
      // 7: setProperty on connected scalar input 'a' (must preserve node.data.a!)
      opCmd({ op: "setProperty", id: mintedNodeId, name: "a", value: "kept-inline" }, 7),
      // 8: Scalar replacement on 'a' (replaces mintedEdgeId while preserving data.a)
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_scalar_new", source: "n3", sourceHandle: "output", target: mintedNodeId, targetHandle: "a" },
        },
        8
      ),
      // 9-10: Concrete list[str] collects multiple edges; list[any] replaces
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_list_1", source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "items" },
        },
        9
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_list_2", source: "n3", sourceHandle: "output", target: mintedNodeId, targetHandle: "items" },
        },
        10
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_any_1", source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "any_items" },
        },
        11
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_any_2", source: "n3", sourceHandle: "output", target: mintedNodeId, targetHandle: "any_items" },
        },
        12
      ),
      // 13: exposeConnectedInput (hidden_opt on n1) + auto declareDynamicInput (extra_dyn on mintedNodeId)
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_exp", source: "n3", sourceHandle: "output", target: "n1", targetHandle: "hidden_opt" },
        },
        13
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_autodyn", source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "extra_dyn" },
        },
        13
      ),

      // 14: insertReroute (deterministic reroute + upstreamEdge IDs)
      opCmd({ op: "insertReroute", id: "e_scalar_new", position: { x: 145.5, y: 95.25 } }, 14),
      // 15: insertReroute with explicit caller overrides
      opCmd(
        {
          op: "insertReroute",
          id: "e_list_1",
          position: { x: 120, y: 50 },
          rerouteId: "custom_rr",
          upstreamEdgeId: "custom_up_e",
        },
        15
      ),
      // 16: reconnectEdge + removeEdge
      opCmd(
        {
          op: "reconnectEdge",
          id: "e_any_2",
          connection: { source: "n1", sourceHandle: "output", target: mintedNodeId, targetHandle: "any_items" },
        },
        16
      ),
      opCmd({ op: "removeEdge", id: "e_any_2" }, 17),

      // 18: groupNodes (deterministic idMap.group) + renameNode (group & regular) + setGroupColor + setComment + setCommentColor
      opCmd(
        {
          op: "groupNodes",
          ids: ["n1", "n3"],
          title: "Frame A",
          sizes: { n1: { width: 220, height: 110 } },
        },
        18
      ),
      opCmd({ op: "renameNode", id: mintedGroupId, title: "Frame Renamed" }, 19),
      opCmd({ op: "renameNode", id: "n1", title: "Node One" }, 19),
      opCmd({ op: "setGroupColor", id: mintedGroupId, value: "#1A2B3C" }, 19),
      opCmd({ op: "setComment", id: "cmt1", value: "Markdown note" }, 19),
      opCmd({ op: "setComment", id: "cmt1", value: { root: { children: [] } } }, 19),
      opCmd({ op: "setCommentColor", id: "cmt1", value: "#ff00aa" }, 19),
      opCmd({ op: "setCommentColor", id: "cmt1", value: null }, 19),

      // 20: moveNodes (relative and absolute) + setDisabled (group expansion) + detachNodes + ungroupNodes
      opCmd({ op: "moveNodes", positions: { n1: { x: 50, y: 60 } }, space: "relative" }, 20),
      opCmd({ op: "moveNodes", positions: { n1: { x: 100, y: 120 } }, space: "absolute" }, 20),
      opCmd({ op: "setDisabled", ids: [mintedGroupId], disabled: true }, 20),
      opCmd({ op: "detachNodes", ids: ["n3"] }, 20),
      opCmd({ op: "ungroupNodes", ids: [mintedGroupId] }, 21),

      // 22-24: addLink + linkNodes + removeLink (including 12-char hex prefix)
      opCmd({ op: "addLink", link: { source: "n1", target: "n3", label: "rel", kind: "ref" } }, 22),
      opCmd({ op: "linkNodes", ids: ["n3", mintedNodeId], label: "auto", kind: "note" }, 23),
      opCmd({ op: "removeLink", id: mintedLinkId.slice(0, 12) }, 24),
      opCmd({ op: "removeLink", id: mintedLinkNodesId }, 24),

      // 25: Dynamic input & output ops (allowed_dynamic_slot_types, static collision, rename, setDynamicInputType, remove)
      opCmd(
        { op: "addDynamicInput", id: mintedNodeId, name: "dyn_a", type: { type: "int" }, value: 42 },
        25
      ),
      // Disallowed slot type refused
      opCmd(
        { op: "addDynamicInput", id: mintedNodeId, name: "dyn_bad", type: { type: "float" } },
        25
      ),
      // Static collision refused
      opCmd({ op: "addDynamicInput", id: mintedNodeId, name: "a", type: { type: "str" } }, 25),
      opCmd({ op: "setDynamicInputType", id: mintedNodeId, name: "dyn_a", type: { type: "str" } }, 25),
      opCmd({ op: "renameDynamicInput", id: mintedNodeId, name: "dyn_a", newName: "dyn_b" }, 25),
      opCmd({ op: "removeDynamicInput", id: mintedNodeId, name: "dyn_b" }, 25),
      opCmd({ op: "addDynamicOutput", id: mintedNodeId, name: "out_x", type: { type: "str" } }, 25),
      opCmd({ op: "renameDynamicOutput", id: mintedNodeId, name: "out_x", newName: "out_y" }, 25),
      opCmd({ op: "removeDynamicOutput", id: mintedNodeId, name: "out_y" }, 25),

      // 26: removeProperty + setNodeField
      opCmd({ op: "removeProperty", id: "n1", name: "hidden_opt", storage: "data" }, 26),
      opCmd(
        { op: "setNodeField", id: "n1", field: "ui_properties", value: { title: "Via Field", position: { x: 12, y: 34 } } },
        26
      ),

      // 27: paste with deterministic IDs and explicit overrides
      opCmd(
        {
          op: "paste",
          fragment: {
            nodes: [
              { id: "p_a", type: "nodetool.text.Text", ui_properties: { position: { x: 10, y: 10 } } },
              { id: "p_b", type: "nodetool.text.Text", ui_properties: { position: { x: 90, y: 10 } } },
            ],
            edges: [
              { id: "p_e1", source: "p_a", sourceHandle: "output", target: "p_b", targetHandle: "text" },
            ],
            links: [{ id: "p_l1", source: "p_a", target: "p_b", label: "pasted", kind: null }],
          },
          offset: { x: 50, y: 25 },
          nodeIdOverrides: { p_a: "pasted_override_a" },
        },
        27
      ),

      // 28: setChildGraph + setChildSnapshot + removeStaleChildEdges
      opCmd(
        {
          op: "addNode",
          node: { id: "sub1", type: "nodetool.workflows.subgraph.Subgraph" },
        },
        28
      ),
      opCmd(
        {
          op: "setChildGraph",
          id: "sub1",
          graph: {
            nodes: [
              { id: "ci1", type: "nodetool.input.StringInput", data: { name: "in_one", value: "v" } },
              { id: "co1", type: "nodetool.output.Output", data: { name: "out_one" } },
            ],
            edges: [],
          },
        },
        28
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_sub_in", source: "n1", sourceHandle: "output", target: "sub1", targetHandle: "in_one" },
        },
        28
      ),
      // Updating child graph removes 'in_one' -> removeStaleChildEdges prunes e_sub_in!
      opCmd(
        {
          op: "setChildGraph",
          id: "sub1",
          graph: {
            nodes: [
              { id: "ci2", type: "nodetool.input.StringInput", data: { name: "in_two", value: "v2" } },
            ],
            edges: [],
          },
        },
        28
      ),
      opCmd(
        {
          op: "addNode",
          node: { id: "wf_node1", type: "nodetool.workflows.workflow_node.Workflow" },
        },
        29
      ),
      opCmd(
        {
          op: "setChildSnapshot",
          id: "wf_node1",
          snapshot: {
            id: "child_wf",
            graph: {
              nodes: [{ id: "w_in", type: "nodetool.input.StringInput", data: { name: "wf_arg" } }],
              edges: [],
            },
          },
        },
        29
      ),

      // 30: patchChatData on Code node triggers code_inference
      opCmd(
        {
          op: "addNode",
          node: { id: "code1", type: "nodetool.code.Code", data: { code: "return { out1: inputs.alpha };" } },
        },
        30
      ),
      opCmd(
        {
          op: "addEdge",
          edge: { id: "e_code_out1", source: "code1", sourceHandle: "out1", target: "n3", targetHandle: "text" },
        },
        30
      ),
      opCmd(
        {
          op: "patchChatData",
          id: "code1",
          data: {
            properties: { code: "return { out2: inputs.beta };" },
            title: "Inferred Code",
            customOverlayKey: 123,
          },
        },
        30
      ),

      // 31: setWorkflowMeta
      opCmd(
        {
          op: "setWorkflowMeta",
          name: "Phase 1 Workflow",
          description: "Headless verified",
          tags: ["v1", "core"],
          settings: { autoLayout: true },
          access: "public",
        },
        31
      ),

      // 32: removeNodes (cascadeChildren: true vs false)
      opCmd({ op: "groupNodes", ids: ["n1", "n3"], id: "grp_rm", title: "Temp" }, 32),
      opCmd({ op: "removeNodes", ids: ["grp_rm"], cascadeChildren: false }, 32),
      opCmd({ op: "removeNodes", ids: ["cmt1"], cascadeChildren: true }, 32),

      // 33: applyBatch (atomic success + atomic rollback with failedIndex)
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setWorkflowMeta", name: "Batched Name" },
          { op: "addNode", node: { type: "nodetool.text.Text", ui_properties: { position: { x: 5, y: 6 } } } },
        ]),
        idSeed: seed,
        contractsJson: FULL_CONTRACTS,
      },
      {
        action: "applyBatch",
        opsJson: JSON.stringify([
          { op: "setWorkflowMeta", name: "Should Rollback" },
          { op: "removeEdge", id: "does_not_exist" },
        ]),
        idSeed: seed,
        contractsJson: FULL_CONTRACTS,
      },

      // 34: replaceGraph
      opCmd(
        {
          op: "replaceGraph",
          graph: {
            nodes: [{ id: "final_n", type: "nodetool.text.Text", data: { text: "replaced" } }],
            edges: [],
          },
        },
        34
      ),

      { action: "getSnapshot", indent: 0 },
      { action: "getSnapshot", indent: 2 },
      { action: "dispose" },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmResults = runCommandsOnWorkflowModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(WORKFLOW_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadWorkflowCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");

      const cppResults = runStaticWorkflowCli(commands);
      const napiResults = runCommandsOnWorkflowModule(napiCore, commands);

      expect(cppResults[0]?.applied).toBe("de_DE.UTF-8");

      for (let i = 1; i < commands.length; i++) {
        expect(napiResults[i], `N-API vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
        expect(wasmResults[i], `WASM vs C++ mismatch at command #${i}`).toEqual(cppResults[i]);
      }
    }

    // Spot-check critical invariants on the verified shared outputs
    const missingContractOut = JSON.parse(wasmResults[1]!.json!) as {
      ok: boolean;
      error: { code: string };
    };
    expect(missingContractOut.ok).toBe(false);
    expect(missingContractOut.error.code).toBe("missing_node_type_contract");

    // Verify deterministic minted IDs matched SHA-256 oracle
    const addN2Out = JSON.parse(wasmResults[3]!.json!) as { idMap: Record<string, string> };
    expect(addN2Out.idMap.node).toBe(mintedNodeId);

    const addE1Out = JSON.parse(wasmResults[6]!.json!) as { idMap: Record<string, string> };
    expect(addE1Out.idMap.edge).toBe(mintedEdgeId);

    const dupEdgeOut = JSON.parse(wasmResults[7]!.json!) as { ok: boolean; changed: boolean };
    expect(dupEdgeOut.ok).toBe(true);
    expect(dupEdgeOut.changed).toBe(false);

    const rerouteOut = JSON.parse(wasmResults[16]!.json!) as { idMap: Record<string, string> };
    expect(rerouteOut.idMap).toEqual({
      reroute: mintedRerouteId,
      upstreamEdge: mintedUpstreamEdgeId,
    });

    // Verify stale child edge was pruned on setChildGraph
    const setChild2Idx = commands.findIndex(
      (c) => c.action === "applyOp" && c.opJson.includes('"in_two"')
    );
    const setChild2Out = JSON.parse(wasmResults[setChild2Idx]!.json!) as {
      ok: boolean;
      document: { graph: { edges: Array<{ id: string }> } };
    };
    expect(setChild2Out.ok).toBe(true);
    expect(setChild2Out.document.graph.edges.some((e) => e.id === "e_sub_in")).toBe(false);

    // Verify patchChatData retained connected 'out1', added 'out2', preserved 'alpha', added 'beta'
    const patchCodeIdx = commands.findIndex(
      (c) => c.action === "applyOp" && c.opJson.includes('"patchChatData"')
    );
    const patchCodeOut = JSON.parse(wasmResults[patchCodeIdx]!.json!) as {
      ok: boolean;
      document: {
        graph: {
          nodes: Array<{
            id: string;
            dynamic_properties: Record<string, unknown>;
            dynamic_outputs: Record<string, unknown>;
          }>;
        };
      };
    };
    const codeNode = patchCodeOut.document.graph.nodes.find((n) => n.id === "code1");
    expect(codeNode?.dynamic_properties).toMatchObject({ alpha: "", beta: "" });
    expect(Object.keys(codeNode?.dynamic_outputs ?? {}).sort()).toEqual(["out1", "out2"]);

    // Verify failing batch reported failedIndex === 1
    const failBatchIdx = commands.findIndex(
      (c) => c.action === "applyBatch" && c.opsJson.includes("does_not_exist")
    );
    const failBatchOut = JSON.parse(wasmResults[failBatchIdx]!.json!) as {
      ok: boolean;
      error: { failedIndex: number };
    };
    expect(failBatchOut.ok).toBe(false);
    expect(failBatchOut.error.failedIndex).toBe(1);

    // Verify post-dispose status
    expect(wasmResults[commands.length - 1]!.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
  });

  it("supports undo/redo round-trips via inverseDelta/applyDelta and stateless helpers identically across N-API and WASM", async () => {
    const seed = "fedcba9876543210fedcba9876543210";
    let napiMod: WorkflowCoreModule | null = null;
    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      napiMod = await loadWorkflowCore({ napiPath: NAPI_ADDON_PATH });
    }
    const wasmMod = await loadWorkflowCore({ preferBackend: "wasm" });

    const initial = JSON.stringify({
      name: "Initial",
      graph: { nodes: [], edges: [] },
    });
    const batchOps = JSON.stringify([
      {
        op: "addNode",
        node: { id: "a", type: "nodetool.text.Text", ui_properties: { position: { x: 10, y: 20 } } },
      },
      {
        op: "addNode",
        node: { id: "b", type: "nodetool.text.Text", ui_properties: { position: { x: 200, y: 20 } } },
      },
      { op: "groupNodes", ids: ["a", "b"], title: "AB" },
      { op: "setWorkflowMeta", name: "Grouped", tags: ["t1"] },
    ]);

    const wasmBatch = wasmMod.evaluateWorkflowBatch(initial, batchOps, seed, FULL_CONTRACTS);
    if (napiMod !== null) {
      const napiBatch = napiMod.evaluateWorkflowBatch(initial, batchOps, seed, FULL_CONTRACTS);
      expect(napiBatch).toEqual(wasmBatch);
    }

    const parsedBatch = JSON.parse(wasmBatch.json) as {
      ok: boolean;
      document: unknown;
      delta: unknown;
      inverseDelta: unknown;
    };
    expect(parsedBatch.ok).toBe(true);

    // Apply forward delta to initial doc -> matches batch document byte-for-byte
    const afterDocStr = JSON.stringify(parsedBatch.document);
    const fwdWasm = wasmMod.applyWorkflowDelta(initial, JSON.stringify(parsedBatch.delta));
    if (napiMod !== null) {
      const fwdNapi = napiMod.applyWorkflowDelta(initial, JSON.stringify(parsedBatch.delta));
      expect(fwdNapi).toEqual(fwdWasm);
    }
    expect(JSON.stringify(JSON.parse(fwdWasm.json).document)).toBe(afterDocStr);

    // Apply inverse delta to after doc -> restores initial doc byte-for-byte
    const undoWasm = wasmMod.applyWorkflowDelta(afterDocStr, JSON.stringify(parsedBatch.inverseDelta));
    if (napiMod !== null) {
      const undoNapi = napiMod.applyWorkflowDelta(afterDocStr, JSON.stringify(parsedBatch.inverseDelta));
      expect(undoNapi).toEqual(undoWasm);
    }
    expect(JSON.parse(undoWasm.json).document).toEqual(JSON.parse(initial));

    // Top-level convenience wrappers work cleanly via WASM fallback
    const h = await createWorkflowHandle(initial, { preferBackend: "wasm" });
    try {
      const r1 = await evaluateWorkflowOp(
        initial,
        JSON.stringify({ op: "setWorkflowMeta", name: "Renamed" }),
        seed,
        0,
        FULL_CONTRACTS,
        { preferBackend: "wasm" }
      );
      expect(r1.status).toBe(NT_DOC_STATUS.OK);
      const r2 = await evaluateWorkflowBatch(initial, batchOps, seed, FULL_CONTRACTS, {
        preferBackend: "wasm",
      });
      expect(r2).toEqual(wasmBatch);
      const r3 = await applyWorkflowDelta(initial, JSON.stringify(parsedBatch.delta), {
        preferBackend: "wasm",
      });
      expect(r3).toEqual(fwdWasm);
      expect(h.isDisposed()).toBe(false);
    } finally {
      h.dispose();
      expect(h.isDisposed()).toBe(true);
    }
  });
});
