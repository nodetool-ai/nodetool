/** Behavioral tests for the daemon, workspace and browser document backends. */
import {
  deriveDeterministicDocumentId,
  type LiveDocumentKind,
  type NodeTypeContract
} from "@nodetool-ai/protocol";
import {
  DocumentConflictError,
  DocumentValidationError,
  type DocumentBackend
} from "./index.js";

export interface DocumentBackendConformanceFixture {
  readonly backend: DocumentBackend;
  readonly userId: string;
  /**
   * Optional second user with editor collaborator access on seeded workflows
   * for multi-user `allowCrossUserUndo` conformance (omitted on single-user
   * local daemon).
   */
  readonly collaboratorUserId?: string;
  readonly projectId: string;
  /**
   * Optional deterministic clock advance (milliseconds) for 500 ms `groupId`
   * coalescing tests. When omitted, the suite falls back to real wall-clock
   * delays.
   */
  advanceClock?(ms: number): void;
  /** Seed a fresh empty workflow owned by `userId`. */
  seedWorkflow(args?: {
    readonly id?: string;
    readonly name?: string;
    readonly withCollaborator?: boolean;
  }): Promise<{
    readonly id: string;
    readonly name: string;
    readonly updatedAt: string;
  }>;
  /**
   * Optional: seed a `nodetool_assets` row, mutate library metadata
   * (`favorite`, `parent_id`, `content_hash`), and return before/after
   * `revision` values to assert the D1 §1 zero-revision-bump invariant.
   */
  verifyAssetMetadataZeroRevisionBump?(): Promise<{
    readonly beforeRevision: number;
    readonly afterRevision: number;
  }>;
  /** Apply a legacy write through the host's non-live save path. */
  saveWorkflowLegacy(args: {
    readonly id: string;
    readonly name: string;
    readonly baseUpdatedAt: string;
  }): Promise<void>;
  /**
   * Optional: inspect persistence row counts for `document_revision_deltas` and
   * `document_undo_entries` to verify atomic batch rollback leaves both tables
   * unchanged.
   */
  inspectPersistenceCounts?(args: {
    readonly kind: LiveDocumentKind;
    readonly id: string;
  }): Promise<{
    readonly revisionDeltaCount: number;
    readonly undoEntryCount: number;
  }>;
  /**
   * Optional: inspect `ui_hint` events emitted by `emitUiHint`.
   */
  getEmittedUiHints?(): readonly {
    readonly id: string;
    readonly hintType: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly writerInstance?: string;
  }[];
  /** Seed a fresh JS script with no input ports. */
  seedJsScript(): Promise<{ readonly id: string }>;
  /** Tear down database connections, temp directories, or spawned processes. */
  cleanup(): Promise<void>;
}

export type DocumentBackendConformanceFactory =
  () => Promise<DocumentBackendConformanceFixture>;

/**
 * Canonical `NodeTypeContract` map covering all 6 graph-mutating metadata
 * families exercised by `runDocumentBackendConformanceSuite` (D4 §1, Q5).
 */
export const CONFORMANCE_NODE_TYPE_CONTRACTS: Readonly<
  Record<string, NodeTypeContract>
> = {
  "nodetool.text.Text": {
    properties: [
      { name: "text", type: { type: "str" }, default: "default-text" },
      { name: "hidden_opt", type: { type: "str" }, default: "h1" }
    ],
    outputs: [{ name: "output", type: { type: "str" } }],
    inline_fields: ["text"],
    input_fields: [],
    static_input_names: ["text", "hidden_opt"],
    static_output_names: ["output"]
  },
  "nodetool.text.Concat": {
    properties: [
      { name: "a", type: { type: "str" }, default: "" },
      { name: "items", type: { type: "list", type_args: [{ type: "str" }] } },
      { name: "any_items", type: { type: "list", type_args: [{ type: "any" }] } }
    ],
    outputs: [{ name: "output", type: { type: "str" } }],
    inline_fields: ["a"],
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true,
    allowed_dynamic_slot_types: ["str", "int", "list[str]"],
    static_input_names: ["a", "items", "any_items"],
    static_output_names: ["output"]
  },
  "nodetool.control.Reroute": {
    properties: [{ name: "input_value", type: { type: "any" }, default: null }],
    outputs: [{ name: "output", type: { type: "any" } }]
  },
  "nodetool.code.Code": {
    properties: [{ name: "code", type: { type: "str" }, default: "" }],
    outputs: [],
    supports_dynamic_inputs: true,
    supports_dynamic_outputs: true
  },
  "nodetool.workflows.base_node.Group": {
    properties: [{ name: "headline", type: { type: "str" }, default: "Group" }],
    outputs: []
  }
};

interface WorkflowDocSnapshot {
  readonly id?: string;
  readonly name?: string;
  readonly description?: string;
  readonly graph: {
    readonly nodes: ReadonlyArray<{
      readonly id: string;
      readonly type: string;
      readonly parent_id?: string;
      readonly data?: Readonly<Record<string, unknown>>;
      readonly ui_properties?: Readonly<Record<string, unknown>>;
      readonly dynamic_properties?: Readonly<Record<string, unknown>>;
      readonly dynamic_outputs?: Readonly<Record<string, unknown>>;
    }>;
    readonly edges: ReadonlyArray<{
      readonly id: string;
      readonly source: string;
      readonly sourceHandle?: string;
      readonly target: string;
      readonly targetHandle?: string;
    }>;
    readonly links?: ReadonlyArray<{
      readonly id: string;
      readonly source: string;
      readonly target: string;
      readonly label?: string | null;
      readonly kind?: string | null;
    }>;
  };
}

function hexId(index: number): string {
  return index.toString(16).padStart(32, "0");
}

async function advanceTime(
  fixture: DocumentBackendConformanceFixture,
  ms: number
): Promise<void> {
  if (fixture.advanceClock) {
    fixture.advanceClock(ms);
  } else {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}

/** The suite can run with Vitest or another runner that provides these matchers. */
export interface DocumentBackendConformanceRunner {
  describe(name: string, register: () => void): void;
  it(name: string, check: () => Promise<void>, timeoutMs: number): void;
  readonly expect: {
    (actual: unknown): {
      toBe(expected: unknown): void;
      toBeDefined(): void;
      toHaveLength(length: number): void;
      toEqual(expected: unknown): void;
      toContainEqual(expected: unknown): void;
      toMatchObject(expected: Readonly<Record<string, unknown>>): void;
      rejects: {
        toSatisfy(check: (error: unknown) => boolean): PromiseLike<void>;
        toBeInstanceOf(expected: typeof DocumentValidationError): PromiseLike<void>;
      };
    };
    objectContaining(expected: Readonly<Record<string, unknown>>): unknown;
  };
}

/** Register the portable backend cases. Each test owns and disposes its own fixture. */
export function runDocumentBackendConformanceSuite(
  label: string,
  createFixture: DocumentBackendConformanceFactory,
  runner: DocumentBackendConformanceRunner
): void {
  const { describe, expect } = runner;
  const it = (name: string, check: (fixture: DocumentBackendConformanceFixture) => Promise<void>): void => {
    runner.it(name, async () => {
      const fixture = await createFixture();
      try {
        await check(fixture);
      } finally {
        await fixture.cleanup();
      }
    }, 30_000);
  };
  describe(`DocumentBackend conformance: ${label}`, () => {
    // ── 1. Monotonic revisions & zero-bump asset metadata invariant ────────

    describe("monotonic revision progression and asset metadata invariant", () => {
      it("increments revision monotonically on applyOp, applyBatch, undo, redo, and saveLegacy", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Monotonic Rev" });

        const snap0 = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap0.revision).toBe(0);
        expect(snap0.history.canUndo).toBe(false);
        expect(snap0.history.canRedo).toBe(false);

        // rev 0 -> 1 via applyOp
        const o1 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: {
              id: "n1",
              type: "nodetool.text.Text",
              ui_properties: { position: { x: 10, y: 20 } }
            }
          },
          expectedRevision: 0,
          mutationId: hexId(1),
          label: "Add text node",
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(o1.baseRevision).toBe(0);
        expect(o1.revision).toBe(1);
        expect(o1.replayed).toBe(false);

        // rev 1 -> 2 via applyBatch
        const o2 = await fixture.backend.applyBatch({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          ops: [
            {
              op: "addNode",
              node: {
                id: "n2",
                type: "nodetool.text.Text",
                ui_properties: { position: { x: 200, y: 20 } }
              }
            },
            { op: "setWorkflowMeta", name: "Batched Title" }
          ],
          expectedRevision: 1,
          mutationId: hexId(2),
          label: "Add second node and rename",
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(o2.baseRevision).toBe(1);
        expect(o2.revision).toBe(2);

        // rev 2 -> 3 via undo
        const o3 = await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 2,
          mutationId: hexId(3)
        });
        expect(o3.baseRevision).toBe(2);
        expect(o3.revision).toBe(3);

        // rev 3 -> 4 via redo
        const o4 = await fixture.backend.redo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 3,
          mutationId: hexId(4)
        });
        expect(o4.baseRevision).toBe(3);
        expect(o4.revision).toBe(4);

        const snap4 = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap4.revision).toBe(4);
        expect(snap4.document.name).toBe("Batched Title");
        expect(snap4.document.graph.nodes).toHaveLength(2);

        // rev 4 -> 5 via saveLegacy
        await fixture.saveWorkflowLegacy({
          id: seeded.id,
          name: "Legacy Saved",
          baseUpdatedAt: snap4.updatedAt
        });

        const snap5 = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap5.revision).toBe(5);
        expect(snap5.document.name).toBe("Legacy Saved");
      });

      it("never increments nodetool_assets.revision on library metadata updates", async (fixture) => {
        if (!fixture.verifyAssetMetadataZeroRevisionBump) {
          return;
        }
        const { beforeRevision, afterRevision } =
          await fixture.verifyAssetMetadataZeroRevisionBump();
        expect(afterRevision).toBe(beforeRevision);
      });
    });

    // ── 2. Optimistic concurrency (expectedRevision CAS) ───────────────────

    describe("optimistic concurrency (expectedRevision CAS)", () => {
      it("rejects stale expectedRevision with revision_conflict and exact currentRevision", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "CAS Test" });

        await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Rev 1" },
          expectedRevision: 0,
          mutationId: hexId(10)
        });

        // Stale applyOp (expected 0, actual 1)
        await expect(
          fixture.backend.applyOp({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            op: { op: "setWorkflowMeta", name: "Stale Op" },
            expectedRevision: 0,
            mutationId: hexId(11)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "revision_conflict" &&
            err.currentRevision === 1
        );

        // Stale applyBatch (expected 0, actual 1)
        await expect(
          fixture.backend.applyBatch({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            ops: [{ op: "setWorkflowMeta", name: "Stale Batch" }],
            expectedRevision: 0,
            mutationId: hexId(12)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "revision_conflict" &&
            err.currentRevision === 1
        );

        // Stale undo (expected 0, actual 1)
        await expect(
          fixture.backend.undo({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            expectedRevision: 0,
            mutationId: hexId(13)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "revision_conflict" &&
            err.currentRevision === 1
        );
      });
    });

    // ── 3. Idempotent mutationId replay & mutation_id_reused ───────────────

    describe("idempotent mutationId replay and payload mismatch refusal", () => {
      it("replays full outcome (replayed: true, baseRevision, delta, history, idMap) and refuses mutation_id_reused", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Idempotency" });
        const seed = hexId(20);

        const first = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: {
              type: "nodetool.text.Text",
              ui_properties: { position: { x: 10, y: 20 } }
            }
          },
          expectedRevision: 0,
          mutationId: hexId(21),
          idSeed: seed,
          label: "Add minted node",
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(first.replayed).toBe(false);
        expect(first.baseRevision).toBe(0);
        expect(first.revision).toBe(1);
        expect(first.idMap).toEqual({
          node: deriveDeterministicDocumentId(seed, 0, 0)
        });
        expect(first.delta).toBeDefined();

        // Identical retry -> replayed: true with full restored envelope, no rev bump
        const replay = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: {
              type: "nodetool.text.Text",
              ui_properties: { position: { x: 10, y: 20 } }
            }
          },
          expectedRevision: 0,
          mutationId: hexId(21),
          idSeed: seed,
          label: "Add minted node",
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(replay.replayed).toBe(true);
        expect(replay.baseRevision).toBe(first.baseRevision);
        expect(replay.revision).toBe(first.revision);
        expect(replay.delta).toEqual(first.delta);
        expect(replay.history).toEqual(first.history);
        expect(replay.idMap).toEqual(first.idMap);

        const afterReplay = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(afterReplay.revision).toBe(1);
        expect(afterReplay.document.graph.nodes).toHaveLength(1);
        expect(afterReplay.history.undoDepth).toBe(1);

        // Reusing mutationId with different payload -> mutation_id_reused
        await expect(
          fixture.backend.applyOp({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            op: { op: "setWorkflowMeta", name: "Different payload!" },
            expectedRevision: 1,
            mutationId: hexId(21),
            idSeed: seed,
            label: "Add minted node"
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "mutation_id_reused"
        );
      });
    });

    // ── 4. Atomic batch rollback (failedIndex) ─────────────────────────────

    describe("atomic batch rollback", () => {
      it("rolls back completely on failedIndex leaving revision, deltas, and undo entries unchanged", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Before Batch" });

        await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: { id: "keep_n1", type: "nodetool.text.Text" }
          },
          expectedRevision: 0,
          mutationId: hexId(30),
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        const countsBefore = await fixture.inspectPersistenceCounts?.({
          kind: "workflow",
          id: seeded.id
        });

        await expect(
          fixture.backend.applyBatch({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            ops: [
              { op: "setWorkflowMeta", name: "Must Be Rolled Back" },
              { op: "removeEdge", id: "nonexistent_edge_id" }
            ],
            expectedRevision: 1,
            mutationId: hexId(31),
            nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentValidationError && err.failedIndex === 1
        );

        const snapAfter = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snapAfter.revision).toBe(1);
        expect(snapAfter.document.name).toBe("Before Batch");
        expect(snapAfter.document.graph.nodes.map((n) => n.id)).toEqual([
          "keep_n1"
        ]);
        expect(snapAfter.history.undoDepth).toBe(1);

        if (countsBefore && fixture.inspectPersistenceCounts) {
          const countsAfter = await fixture.inspectPersistenceCounts({
            kind: "workflow",
            id: seeded.id
          });
          expect(countsAfter).toEqual(countsBefore);
        }
      });
    });

    // ── 5. Deterministic idSeed, NodeTypeContract, and Code port inference ─

    describe("deterministic idSeed minting, NodeTypeContract enforcement, and Code port inference", () => {
      it("mints deterministic IDs for addNode, groupNodes, insertReroute, and paste", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Deterministic IDs" });

        // 1. addNode with omitted ID
        const seedAdd = hexId(40);
        const oAdd1 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: {
              type: "nodetool.text.Text",
              ui_properties: { position: { x: 10, y: 10 } }
            }
          },
          expectedRevision: 0,
          mutationId: hexId(41),
          idSeed: seedAdd,
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        const mintedNode1 = deriveDeterministicDocumentId(seedAdd, 0, 0);
        expect(oAdd1.idMap).toEqual({ node: mintedNode1 });

        // Add second node + edge so we can test groupNodes and insertReroute
        await fixture.backend.applyBatch({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          ops: [
            {
              op: "addNode",
              node: {
                id: "n_target",
                type: "nodetool.text.Concat",
                ui_properties: { position: { x: 250, y: 10 } }
              }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_main",
                source: mintedNode1,
                sourceHandle: "output",
                target: "n_target",
                targetHandle: "a"
              }
            }
          ],
          expectedRevision: 1,
          mutationId: hexId(42),
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        // 2. groupNodes deterministic idMap.group
        const seedGroup = hexId(43);
        const oGroup = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "groupNodes",
            ids: [mintedNode1, "n_target"],
            title: "Group 1"
          },
          expectedRevision: 2,
          mutationId: hexId(44),
          idSeed: seedGroup,
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(oGroup.idMap).toEqual({
          group: deriveDeterministicDocumentId(seedGroup, 0, 0)
        });

        // 3. insertReroute deterministic reroute + upstreamEdge IDs
        const seedReroute = hexId(45);
        const oReroute = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "insertReroute",
            id: "e_main",
            position: { x: 130, y: 10 }
          },
          expectedRevision: 3,
          mutationId: hexId(46),
          idSeed: seedReroute,
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(oReroute.idMap).toEqual({
          reroute: deriveDeterministicDocumentId(seedReroute, 0, 0),
          upstreamEdge: deriveDeterministicDocumentId(seedReroute, 0, 1)
        });

        // 4. paste deterministic node + edge IDs
        const seedPaste = hexId(47);
        const oPaste = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "paste",
            fragment: {
              nodes: [
                {
                  id: "src_a",
                  type: "nodetool.text.Text",
                  ui_properties: { position: { x: 0, y: 0 } }
                },
                {
                  id: "src_b",
                  type: "nodetool.text.Text",
                  ui_properties: { position: { x: 120, y: 0 } }
                }
              ],
              edges: [
                {
                  id: "src_e",
                  source: "src_a",
                  sourceHandle: "output",
                  target: "src_b",
                  targetHandle: "text"
                }
              ]
            },
            offset: { x: 40, y: 40 }
          },
          expectedRevision: 4,
          mutationId: hexId(48),
          idSeed: seedPaste,
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });
        expect(oPaste.idMap).toEqual({
          "node:src_a": deriveDeterministicDocumentId(seedPaste, 0, 0),
          "node:src_b": deriveDeterministicDocumentId(seedPaste, 0, 1),
          "edge:src_e": deriveDeterministicDocumentId(seedPaste, 0, 2)
        });
      });

      it("enforces NodeTypeContract defaults, collectsEdges, dynamic slot types, and refuses missing_node_type_contract", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Contracts" });

        // Missing contract -> BAD_REQUEST with conflictCode === "missing_node_type_contract"
        await expect(
          fixture.backend.applyOp({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            op: {
              op: "addNode",
              node: { id: "no_contract", type: "nodetool.text.Text" }
            },
            expectedRevision: 0,
            mutationId: hexId(50)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentValidationError &&
            err.conflictCode === "missing_node_type_contract"
        );

        // With contract: defaults seeded + concrete list[str] collects edges while scalar replaces
        await fixture.backend.applyBatch({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          ops: [
            {
              op: "addNode",
              node: { id: "t1", type: "nodetool.text.Text" }
            },
            {
              op: "addNode",
              node: { id: "t2", type: "nodetool.text.Text" }
            },
            {
              op: "addNode",
              node: { id: "cat", type: "nodetool.text.Concat" }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_scalar_1",
                source: "t1",
                sourceHandle: "output",
                target: "cat",
                targetHandle: "a"
              }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_scalar_2",
                source: "t2",
                sourceHandle: "output",
                target: "cat",
                targetHandle: "a"
              }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_list_1",
                source: "t1",
                sourceHandle: "output",
                target: "cat",
                targetHandle: "items"
              }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_list_2",
                source: "t2",
                sourceHandle: "output",
                target: "cat",
                targetHandle: "items"
              }
            }
          ],
          expectedRevision: 0,
          mutationId: hexId(51),
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        const snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        const t1 = snap.document.graph.nodes.find((n) => n.id === "t1");
        expect(t1?.data?.["text"]).toBe("default-text");

        const edgeIds = snap.document.graph.edges.map((e) => e.id).sort();
        // e_scalar_1 was replaced by e_scalar_2; both list[str] edges were collected
        expect(edgeIds).toEqual(["e_list_1", "e_list_2", "e_scalar_2"]);

        // Disallowed dynamic slot type is refused by contract
        await expect(
          fixture.backend.applyOp({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            op: {
              op: "addDynamicInput",
              id: "cat",
              name: "bad_dyn",
              type: { type: "float" }
            },
            expectedRevision: 1,
            mutationId: hexId(52),
            nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
          })
        ).rejects.toBeInstanceOf(DocumentValidationError);
      });

      it("infers Code node dynamic ports while preserving connected outgoing handles", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Code Inference" });

        // Add Code node + downstream Text node + connect code1:out1 -> sink:text
        await fixture.backend.applyBatch({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          ops: [
            {
              op: "addNode",
              node: {
                id: "code1",
                type: "nodetool.code.Code",
                data: { code: "return { out1: inputs.alpha };" }
              }
            },
            {
              op: "addNode",
              node: { id: "sink", type: "nodetool.text.Text" }
            },
            {
              op: "addEdge",
              edge: {
                id: "e_code_out1",
                source: "code1",
                sourceHandle: "out1",
                target: "sink",
                targetHandle: "text"
              }
            }
          ],
          expectedRevision: 0,
          mutationId: hexId(60),
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        // Update code via setProperty("code") to reference inputs.beta and return out2
        await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "setProperty",
            id: "code1",
            name: "code",
            value: "return { out2: inputs.beta };"
          },
          expectedRevision: 1,
          mutationId: hexId(61),
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        const snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        const codeNode = snap.document.graph.nodes.find((n) => n.id === "code1");
        expect(codeNode?.dynamic_properties).toMatchObject({
          alpha: "",
          beta: ""
        });
        // Connected outgoing handle `out1` MUST remain preserved alongside inferred `out2`
        expect(Object.keys(codeNode?.dynamic_outputs ?? {}).sort()).toEqual([
          "out1",
          "out2"
        ]);
        expect(
          snap.document.graph.edges.some((e) => e.id === "e_code_out1")
        ).toBe(true);
      });
    });

    // ── 6. Undo/redo, getDeltasSince contiguity, coalescing, CAS & cross-user undo ─

    describe("undo/redo, getDeltasSince contiguity, groupId coalescing, CAS, and cross-user undo", () => {
      it("maintains contiguous getDeltasSince across applyOp -> undo -> redo -> applyOp", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Delta Contiguity" });

        // rev 0 -> 1: applyOp (add n1)
        await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: {
            op: "addNode",
            node: { id: "n1", type: "nodetool.text.Text" }
          },
          expectedRevision: 0,
          mutationId: hexId(70),
          label: "Add n1",
          nodeTypeContracts: CONFORMANCE_NODE_TYPE_CONTRACTS
        });

        // rev 1 -> 2: undo (removes n1)
        const u1 = await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 1,
          mutationId: hexId(71)
        });
        expect(u1.revision).toBe(2);
        expect(u1.history.canUndo).toBe(false);
        expect(u1.history.canRedo).toBe(true);

        // rev 2 -> 3: redo (restores n1)
        const r1 = await fixture.backend.redo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 2,
          mutationId: hexId(72)
        });
        expect(r1.revision).toBe(3);
        expect(r1.history.canUndo).toBe(true);
        expect(r1.history.canRedo).toBe(false);

        // rev 3 -> 4: applyOp (rename workflow)
        await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "After Cycle" },
          expectedRevision: 3,
          mutationId: hexId(73),
          label: "Rename"
        });

        const catchUp = await fixture.backend.getDeltasSince({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          fromRevision: 0
        });
        expect(catchUp.fullReloadRequired).toBe(false);
        expect(catchUp.currentRevision).toBe(4);
        expect(
          catchUp.deltas.map((d) => [d.baseRevision, d.revision, d.transitionType])
        ).toEqual([
          [0, 1, "apply"],
          [1, 2, "undo"],
          [2, 3, "redo"],
          [3, 4, "apply"]
        ]);
        for (const entry of catchUp.deltas) {
          expect(entry.delta?.kind).toBe("workflow");
        }

        const snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.document.name).toBe("After Cycle");
        expect(snap.document.graph.nodes.map((n) => n.id)).toEqual(["n1"]);
      });

      it("coalesces same groupId within 500ms into one undo step and separates edits past 500ms", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Initial" });

        // Edit 1 at t=0
        const o1 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Step A" },
          expectedRevision: 0,
          mutationId: hexId(80),
          groupId: "title-burst",
          editingInstance: "tab-1",
          label: "Rename"
        });
        expect(o1.history.undoDepth).toBe(1);

        // Edit 2 at t=+150ms (<= 500ms) -> coalesced into same undo entry
        await advanceTime(fixture, 150);
        const o2 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Step AB" },
          expectedRevision: 1,
          mutationId: hexId(81),
          groupId: "title-burst",
          editingInstance: "tab-1",
          label: "Rename"
        });
        expect(o2.revision).toBe(2);
        expect(o2.history.undoDepth).toBe(1);

        // Edit 3 at t=+600ms (> 500ms) -> creates distinct second undo entry
        await advanceTime(fixture, 600);
        const o3 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Step ABC" },
          expectedRevision: 2,
          mutationId: hexId(82),
          groupId: "title-burst",
          editingInstance: "tab-1",
          label: "Rename again"
        });
        expect(o3.revision).toBe(3);
        expect(o3.history.undoDepth).toBe(2);

        // First undo reverts edit 3 -> "Step AB"
        await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 3,
          mutationId: hexId(83)
        });
        let snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.document.name).toBe("Step AB");

        // Second undo reverts the entire coalesced burst -> "Initial"
        await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 4,
          mutationId: hexId(84)
        });
        snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.document.name).toBe("Initial");

        // Redo restores the full coalesced burst -> "Step AB"
        await fixture.backend.redo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 5,
          mutationId: hexId(85)
        });
        snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.document.name).toBe("Step AB");
      });

      it("enforces targetSeq and targetMutationId CAS guards (undo_target_changed)", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "Target CAS" });

        const o1 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "First" },
          expectedRevision: 0,
          mutationId: hexId(90)
        });
        const o2 = await fixture.backend.applyOp({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Second" },
          expectedRevision: 1,
          mutationId: hexId(91)
        });
        expect(o2.history.topUndoSeq).toBeDefined();
        expect(o2.history.topUndoMutationId).toBe(hexId(91));

        // Wrong targetSeq -> undo_target_changed
        await expect(
          fixture.backend.undo({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            expectedRevision: 2,
            mutationId: hexId(92),
            targetSeq: o1.history.topUndoSeq
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "undo_target_changed"
        );

        // Wrong targetMutationId -> undo_target_changed
        await expect(
          fixture.backend.undo({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            expectedRevision: 2,
            mutationId: hexId(93),
            targetMutationId: hexId(90)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "undo_target_changed"
        );

        // Matching targetSeq + targetMutationId -> succeeds
        const u1 = await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 2,
          mutationId: hexId(94),
          targetSeq: o2.history.topUndoSeq,
          targetMutationId: o2.history.topUndoMutationId
        });
        expect(u1.revision).toBe(3);

        // Wrong redo targetMutationId -> undo_target_changed
        await expect(
          fixture.backend.redo({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            expectedRevision: 3,
            mutationId: hexId(95),
            targetMutationId: hexId(90)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "undo_target_changed"
        );

        // Matching redo targetSeq + targetMutationId -> succeeds
        const r1 = await fixture.backend.redo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 3,
          mutationId: hexId(96),
          targetSeq: u1.history.topRedoSeq,
          targetMutationId: u1.history.topRedoMutationId
        });
        expect(r1.revision).toBe(4);
      });

      it("requires allowCrossUserUndo confirmation when undoing another collaborator's edit", async (fixture) => {
        if (!fixture.collaboratorUserId) {
          return;
        }
        const seeded = await fixture.seedWorkflow({
          name: "Cross-User Undo",
          withCollaborator: true
        });

        await fixture.backend.applyOp({
          userId: fixture.collaboratorUserId,
          kind: "workflow",
          id: seeded.id,
          op: { op: "setWorkflowMeta", name: "Collaborator Edit" },
          expectedRevision: 0,
          mutationId: hexId(100),
          label: "Collaborator rename"
        });

        await expect(
          fixture.backend.undo({
            userId: fixture.userId,
            kind: "workflow",
            id: seeded.id,
            expectedRevision: 1,
            mutationId: hexId(101)
          })
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof DocumentConflictError &&
            err.conflictCode === "cross_user_undo_confirmation_required"
        );

        const confirmed = await fixture.backend.undo({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          expectedRevision: 1,
          mutationId: hexId(102),
          allowCrossUserUndo: true
        });
        expect(confirmed.revision).toBe(2);

        const snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.document.name).toBe("Cross-User Undo");
      });
    });

    it("reopens a JS script with its edited code and ordered input ports after checkpoint", async (fixture) => {
      const { id } = await fixture.seedJsScript();
      const ref = { kind: "jsscript" as const, id, userId: fixture.userId };
      await fixture.backend.applyOp({
        ...ref,
        expectedRevision: 0,
        mutationId: hexId(110),
        op: { op: "setCode", code: "return 1" }
      });
      const result = await fixture.backend.applyBatch({
        ...ref,
        expectedRevision: 1,
        mutationId: hexId(111),
        ops: [
          { op: "patchCodeRange", startOffset: 7, endOffset: 8, insertText: "2" },
          { op: "upsertInputPort", port: { name: "b", type: "str" } },
          { op: "upsertInputPort", port: { name: "a", type: "int" }, index: 0 }
        ]
      });
      expect(result.revision).toBe(2);
      const checkpoint = await fixture.backend.checkpoint({
        ...ref, expectedRevision: 2, saveType: "checkpoint", name: "Edited"
      });
      expect(checkpoint.revision).toBe(2);
      const snapshot = await fixture.backend.getSnapshot(ref);
      expect(snapshot.revision).toBe(2);
      expect(snapshot.document).toMatchObject({
        code: "return 2",
        inputs: [{ name: "a", type: "int" }, { name: "b", type: "str" }]
      });
    });

    // ── 7. Write-free emitUiHint ───────────────────────────────────────────

    describe("write-free emitUiHint", () => {
      it("broadcasts uiHint without incrementing revision or writing delta/undo rows", async (fixture) => {
        const seeded = await fixture.seedWorkflow({ name: "UI Hint" });
        const countsBefore = await fixture.inspectPersistenceCounts?.({
          kind: "workflow",
          id: seeded.id
        });

        await fixture.backend.emitUiHint({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id,
          hintType: "focus_nodes",
          payload: { nodeIds: ["n1", "n2"] },
          editingInstance: "mcp-agent"
        });

        const snap = await fixture.backend.getSnapshot<WorkflowDocSnapshot>({
          userId: fixture.userId,
          kind: "workflow",
          id: seeded.id
        });
        expect(snap.revision).toBe(0);
        expect(snap.history.undoDepth).toBe(0);

        if (countsBefore && fixture.inspectPersistenceCounts) {
          const countsAfter = await fixture.inspectPersistenceCounts({
            kind: "workflow",
            id: seeded.id
          });
          expect(countsAfter).toEqual(countsBefore);
        }

        if (fixture.getEmittedUiHints) {
          const hints = fixture.getEmittedUiHints();
          expect(hints).toContainEqual(
            expect.objectContaining({
              id: seeded.id,
              hintType: "focus_nodes",
              payload: { nodeIds: ["n1", "n2"] },
              writerInstance: "mcp-agent"
            })
          );
        }
      });
    });
  });
}
