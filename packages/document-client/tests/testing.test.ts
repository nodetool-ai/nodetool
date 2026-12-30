import { describe, expect, it, vi } from "vitest";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY } from "@nodetool-ai/protocol";
import { runDocumentBackendConformanceSuite } from "../src/testing.js";

describe("portable backend suite", () => {
  it("fails a backend that accepts stale writes and tears down its fixture", async () => {
    const cleanup = vi.fn(async () => {});
    const unused = async (): Promise<never> => {
      throw new Error("Unexpected backend operation");
    };
    const applyOp = vi.fn(async () => ({
      id: "document",
      kind: "workflow" as const,
      revision: 1,
      baseRevision: 0,
      updatedAt: "first",
      history: EMPTY_DOCUMENT_HISTORY_SUMMARY,
      replayed: false
    }));
    const cases = new Map<string, () => Promise<void>>();
    runDocumentBackendConformanceSuite(
      "stale writes",
      async () => ({
        userId: "owner",
        projectId: "project",
        backend: {
          getSnapshot: unused,
          getDeltasSince: unused,
          applyOp,
          applyBatch: unused,
          commitPatch: unused,
          undo: unused,
          redo: unused,
          checkpoint: unused,
          emitUiHint: unused
        },
        seedWorkflow: async () => ({ id: "document", name: "test", updatedAt: "first" }),
        seedJsScript: unused,
        saveWorkflowLegacy: unused,
        cleanup
      }),
      {
        describe: (_name, register) => register(),
        it: (name, check) => cases.set(name, check),
        expect
      }
    );
    const staleWrite = [...cases.entries()].find(([name]) => name.includes("rejects stale"))?.[1];
    if (!staleWrite) {
      throw new Error("The shared suite must cover stale writes");
    }
    await expect(staleWrite()).rejects.toThrow(/instead of rejecting/);
    expect(applyOp).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
