import { renderHook } from "@testing-library/react";
import { asMock, stub } from "../../../test-utils/doubles";
import { Connection, Edge } from "@xyflow/react";
import { useConnectionEvents } from "../useConnectionEvents";
import { useNodeStoreRef } from "../../../contexts/NodeContext";

jest.mock("../../../contexts/NodeContext");

/**
 * A connection dragged before it reaches a handle has no source or target yet.
 * The type says both are strings, so the helper owns the one assertion.
 */
const unfinishedConnection = (
  source: string | null,
  target: string | null
): Connection =>
  // SAFETY: models a connection still being dragged; the validity check must
  // accept it, which is what these tests prove.
  ({ source, target }) as Connection;

describe("useConnectionEvents", () => {
  const mockEdges = stub<Edge[]>([
    { id: "edge-1", source: "node-1", target: "node-2" },
    { id: "edge-2", source: "node-2", target: "node-3" }
  ]);

  const mockedUseNodeStoreRef = asMock(useNodeStoreRef);

  beforeEach(() => {
    jest.clearAllMocks();
    mockedUseNodeStoreRef.mockReturnValue({
      getState: () => ({ edges: mockEdges, nodes: [] })
    });
  });

  it("returns isConnectionValid function", () => {
    const { result } = renderHook(() => useConnectionEvents());
    expect(result.current.isConnectionValid).toBeDefined();
  });

  describe("isConnectionValid", () => {
    it("returns true for null source or target", () => {
      const { result } = renderHook(() => useConnectionEvents());

      expect(result.current.isConnectionValid(unfinishedConnection(null, "node-1"))).toBe(true);
      expect(result.current.isConnectionValid(unfinishedConnection("node-1", null))).toBe(true);
      expect(result.current.isConnectionValid(unfinishedConnection(null, null))).toBe(true);
    });

    it("returns true when connection would not create a cycle", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "node-1", target: "node-4" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(true);
    });

    it("validates connections correctly with existing edges", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "node-3", target: "node-1" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(false);
    });

    it("handles direct self-reference", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "node-1", target: "node-1" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(false);
    });

    it("handles indirect cycle through multiple nodes", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "node-3", target: "node-2" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(false);
    });

    it("allows new connection from existing source to new target", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "node-1", target: "new-node" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(true);
    });

    it("allows new connection from new source to existing target", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "new-node", target: "node-2" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(true);
    });

    it("allows connection between unrelated nodes", () => {
      const { result } = renderHook(() => useConnectionEvents());

      const connection = stub<Connection>({ source: "unrelated-1", target: "unrelated-2" });
      const isValid = result.current.isConnectionValid(connection);

      expect(isValid).toBe(true);
    });
  });
  it("allows the edge that closes a loop on a Loop node's next input", () => {
    const loopEdges = stub<Edge[]>([
      { id: "e1", source: "loop", target: "step", targetHandle: "input" }
    ]);
    mockedUseNodeStoreRef.mockReturnValue({
      getState: () => ({
        edges: loopEdges,
        nodes: [
          { id: "loop", type: "nodetool.control.Loop" },
          { id: "step", type: "test.Step" }
        ]
      })
    });
    const { result } = renderHook(() => useConnectionEvents());
    const back = stub<Connection>({ source: "step", target: "loop", targetHandle: "next" });
    const forward = stub<Connection>({ source: "step", target: "loop", targetHandle: "initial" });
    expect(result.current.isConnectionValid(back)).toBe(true);
    expect(result.current.isConnectionValid(forward)).toBe(false);
  });
});
