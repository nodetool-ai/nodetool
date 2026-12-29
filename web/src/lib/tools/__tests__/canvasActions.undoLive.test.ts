/**
 * @jest-environment node
 *
 * Regression test for ASTRA-DOC-WEB-44: `ui_undo` inspects live history when
 * a workflow has an attached `WorkflowLiveSession` instead of the cleared
 * temporal `pastStates` stack.
 */
import { workflowDocumentRevision } from "@nodetool-ai/protocol";
import { FrontendToolRegistry } from "../frontendTools";
import { makeFrontendToolState } from "../../../test-utils/frontendToolState";
import "../builtin/canvasActions";

describe("ui_undo live session history (ASTRA-DOC-WEB-44)", () => {
  it("uses liveHistory.undoDepth and store.undo() when liveSession is attached", async () => {
    const undo = jest.fn();
    const temporalUndo = jest.fn();
    const nodes = [{ id: "n1", type: "nodetool.text.Text", data: {}, position: { x: 0, y: 0 } }];
    const edges: never[] = [];
    const store = {
      getState: () => ({
        nodes,
        edges,
        liveSession: { isDisposed: () => false },
        liveHistory: {
          canUndo: true,
          canRedo: false,
          undoLabel: "Edit",
          redoLabel: "",
          undoDepth: 2,
          redoDepth: 0
        },
        canUndo: () => true,
        undo
      }),
      temporal: {
        getState: () => ({
          pastStates: [],
          undo: temporalUndo
        })
      }
    };
    const state = makeFrontendToolState({
      currentWorkflowId: "wf-live",
      getNodeStore: jest.fn().mockReturnValue(store)
    });

    const rev = workflowDocumentRevision("wf-live", nodes as never, edges);
    const result = await FrontendToolRegistry.call(
      "ui_undo",
      { based_on_revision: rev, steps: 2 },
      "undo-live-1",
      { getState: () => state }
    );

    expect(result).toEqual({
      ok: true,
      undone: 2,
      document_revision: rev
    });
    expect(undo).toHaveBeenCalledTimes(2);
    expect(temporalUndo).not.toHaveBeenCalled();
  });
});
