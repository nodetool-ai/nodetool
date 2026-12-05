import { renderHook } from "@testing-library/react";
import { mockCoarsePointer } from "../../test-utils/matchMedia";
import { useAutoFocusEnabled } from "../useAutoFocusEnabled";

describe("useAutoFocusEnabled", () => {
  const original = window.matchMedia;

  afterEach(() => {
    window.matchMedia = original;
  });

  it("allows auto-focus on a fine pointer", () => {
    mockCoarsePointer(false);
    const { result } = renderHook(() => useAutoFocusEnabled());
    expect(result.current).toBe(true);
  });

  it("suppresses auto-focus on a coarse pointer", () => {
    mockCoarsePointer(true);
    const { result } = renderHook(() => useAutoFocusEnabled());
    expect(result.current).toBe(false);
  });
});
