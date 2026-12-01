import { useCodeGenDialogStore } from "../CodeGenDialogStore";

beforeEach(() => useCodeGenDialogStore.setState({ request: null }));

describe("CodeGenDialogStore", () => {
  it("holds the request, including its discard plan, while open", () => {
    const request = {
      nodeId: "code-1",
      discard: { nodeIds: ["code-1"], edgeIds: ["e1"], restoreEdges: [] }
    };
    useCodeGenDialogStore.getState().openCodeGenDialog(request);
    expect(useCodeGenDialogStore.getState().request).toBe(request);
  });

  it("replaces an open request with a newer one", () => {
    const { openCodeGenDialog } = useCodeGenDialogStore.getState();
    openCodeGenDialog({ nodeId: "a" });
    openCodeGenDialog({ nodeId: "b" });
    expect(useCodeGenDialogStore.getState().request?.nodeId).toBe("b");
  });

  it("clears the request on close", () => {
    useCodeGenDialogStore.getState().openCodeGenDialog({ nodeId: "a" });
    useCodeGenDialogStore.getState().closeCodeGenDialog();
    expect(useCodeGenDialogStore.getState().request).toBeNull();
  });
});
