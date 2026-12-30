import type { MockedFunction } from "vitest";
import {
  applySelectionFinalization
} from "../../../src/components/tools/selectionFinalization.js";
import type { Selection } from "../../../src/components/types/selection.js";

vi.mock("@nodetool-ai/image-editor/raster.js", () => ({
  combineSelections: vi.fn(
    (
      _base: Selection | null,
      overlay: Selection,
      _op: string
    ): Selection | null => overlay
  )
}));

vi.mock("../../../src/components/selection/index.js", () => ({
  trimSelectionMask: vi.fn(
    (sel: Selection | null): Selection | null => sel
  )
}));

vi.mock("../../../src/components/tools/modifierIntent.js", () => ({
  selectionCombineModeFromSnapshot: vi.fn(() => "replace")
}));

import { combineSelections } from "@nodetool-ai/image-editor/raster.js";
import { trimSelectionMask } from "../../../src/components/selection/index.js";
import { selectionCombineModeFromSnapshot } from "../../../src/components/tools/modifierIntent.js";

const mockedTrimSelectionMask = trimSelectionMask as MockedFunction<
  typeof trimSelectionMask
>;
const mockedCombineSelections = combineSelections as MockedFunction<
  typeof combineSelections
>;
const mockedSelectionCombineModeFromSnapshot =
  selectionCombineModeFromSnapshot as MockedFunction<
    typeof selectionCombineModeFromSnapshot
  >;

function makeSelection(width = 2, height = 2): Selection {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height).fill(255)
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedTrimSelectionMask.mockImplementation((sel) => sel);
  mockedCombineSelections.mockImplementation((_base, overlay) => overlay);
  mockedSelectionCombineModeFromSnapshot.mockReturnValue("replace");
});

describe("applySelectionFinalization", () => {
  it("commits a selection and returns true for a non-empty overlay", () => {
    const overlay = makeSelection();
    const onSelectionChange = vi.fn();
    const drawSelectionOverlay = vi.fn();

    const result = applySelectionFinalization({
      overlay,
      modifiers: null,
      currentSelection: null,
      onSelectionChange,
      drawSelectionOverlay
    });

    expect(result).toBe(true);
    expect(onSelectionChange).toHaveBeenCalledWith(overlay);
    expect(drawSelectionOverlay).toHaveBeenCalled();
  });

  it("returns false and redraws when the overlay trims to null", () => {
    mockedTrimSelectionMask.mockReturnValue(null);

    const onSelectionChange = vi.fn();
    const drawSelectionOverlay = vi.fn();

    const result = applySelectionFinalization({
      overlay: makeSelection(),
      modifiers: null,
      currentSelection: null,
      onSelectionChange,
      drawSelectionOverlay
    });

    expect(result).toBe(false);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(drawSelectionOverlay).toHaveBeenCalled();
  });

  it("passes current selection to combineSelections in add mode", () => {
    mockedSelectionCombineModeFromSnapshot.mockReturnValue("add");

    const existing = makeSelection(4, 4);
    const overlay = makeSelection();
    const onSelectionChange = vi.fn();

    applySelectionFinalization({
      overlay,
      modifiers: { shift: true, alt: false },
      currentSelection: existing,
      onSelectionChange,
      drawSelectionOverlay: vi.fn()
    });

    expect(mockedCombineSelections).toHaveBeenCalledWith(existing, overlay, "add");
  });

  it("passes null base in replace mode regardless of currentSelection", () => {
    mockedSelectionCombineModeFromSnapshot.mockReturnValue("replace");

    const existing = makeSelection(4, 4);
    const overlay = makeSelection();
    const onSelectionChange = vi.fn();

    applySelectionFinalization({
      overlay,
      modifiers: null,
      currentSelection: existing,
      onSelectionChange,
      drawSelectionOverlay: vi.fn()
    });

    expect(mockedCombineSelections).toHaveBeenCalledWith(null, overlay, "replace");
  });

  it("delegates to runtime.applySelectionOverlay when provided", () => {
    const runtimeResult = makeSelection(8, 8);
    const runtime = {
      applySelectionOverlay: vi.fn(() => runtimeResult)
    };
    const overlay = makeSelection();
    const onSelectionChange = vi.fn();

    applySelectionFinalization({
      overlay,
      modifiers: null,
      runtime,
      currentSelection: null,
      onSelectionChange,
      drawSelectionOverlay: vi.fn()
    });

    expect(runtime.applySelectionOverlay).toHaveBeenCalledWith(
      overlay,
      "replace"
    );
    expect(onSelectionChange).toHaveBeenCalledWith(runtimeResult);
  });
});
