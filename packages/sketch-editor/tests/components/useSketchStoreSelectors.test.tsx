/**
 * @vitest-environment jsdom
 *
 * Tests for useResolvedToolSettings().
 */
import { act, renderHook } from "../render.js";
import { useSketchStore } from "../instance.js";
import { useResolvedToolSettings } from "../../src/components/hooks/useSketchStoreSelectors.js";

describe("useResolvedToolSettings", () => {
  beforeEach(() => {
    act(() => {
      useSketchStore.getState().resetDocument();
    });
  });

  it("includes move settings and reflects move auto-select overrides", () => {
    act(() => {
      useSketchStore.getState().setMoveSettings({ autoSelect: false });
    });

    const { result } = renderHook(() => useResolvedToolSettings());

    expect(result.current.move).toEqual(
      expect.objectContaining({ autoSelect: false })
    );
  });
});
