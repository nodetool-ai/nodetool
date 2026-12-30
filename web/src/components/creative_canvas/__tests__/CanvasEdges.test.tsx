import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";

import { CanvasEdgesLayer } from "../CanvasEdges";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import { computeLaterResults } from "../edgeLayout";
import type { CanvasRelationship, NoteItem } from "../types";
import mockTheme from "../../../__mocks__/themeMock";

const makeNote = (id: string, x: number, y: number): NoteItem => ({
  id,
  type: "note",
  x,
  y,
  width: 180,
  height: 90,
  content: id,
  createdBy: "user"
});

const makeSlot = (
  items: readonly NoteItem[],
  selectedIds: readonly string[] = []
): StageSlotContext =>
  ({
    camera: { x: 0, y: 0, zoom: 1 },
    size: { width: 1000, height: 700 },
    selectedIds,
    itemsById: new Map(),
    absoluteRects: new Map(
      items.map((item) => [
        item.id,
        { x: item.x, y: item.y, width: item.width, height: item.height }
      ])
    )
  }) as unknown as StageSlotContext;

describe("CanvasEdgesLayer", () => {
  it("ASTRA-26: exposes focusable, named keyboard controls for annotation selection and label editing", () => {
    const n1 = makeNote("n1", 40, 100);
    const n2 = makeNote("n2", 420, 100);
    const rel: CanvasRelationship = {
      id: "rel-a11y",
      source: "n1",
      target: "n2",
      type: "annotation"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("edge-a11y"),
      items: [n1, n2],
      relationships: [rel]
    });
    const onSelectEdge = jest.fn();

    const { rerender } = render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasEdgesLayer
            slot={makeSlot([n1, n2])}
            relationships={store.getState().relationships}
            selectedEdgeIds={[]}
            laterResults={new Set()}
            onSelectEdge={onSelectEdge}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    const edgeButton = screen.getByRole("button", {
      name: /Annotation arrow 3, unlabeled/
    });
    expect(edgeButton).toHaveAttribute(
      "data-stage-interactive",
      "drag select keys"
    );
    expect(edgeButton).toHaveAttribute("aria-pressed", "false");

    // Space selects the annotation edge.
    edgeButton.focus();
    fireEvent.keyDown(edgeButton, { key: " " });
    expect(onSelectEdge).toHaveBeenCalledWith("rel-a11y");

    // Delete/Backspace bubbles cleanly out of the button so canvas Delete shortcut runs.
    const parentKeyDown = jest.fn();
    edgeButton.parentElement!.addEventListener("keydown", parentKeyDown);
    fireEvent.keyDown(edgeButton, { key: "Delete" });
    expect(parentKeyDown).toHaveBeenCalledTimes(1);
    edgeButton.parentElement!.removeEventListener("keydown", parentKeyDown);

    // F2 selects and opens inline label editing.
    fireEvent.keyDown(edgeButton, { key: "F2" });
    const input = screen.getByLabelText("Annotation arrow label");
    expect(input).toBeInTheDocument();

    // Escape cancels without mutating the relationship.
    fireEvent.change(input, { target: { value: "Discard me" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(store.getState().relationships[0].label).toBeUndefined();

    // Enter on the button opens label editing; Enter in input commits.
    const reopenedBtn = screen.getByRole("button", {
      name: /Annotation arrow 3, unlabeled/
    });
    fireEvent.keyDown(reopenedBtn, { key: "Enter" });
    const input2 = screen.getByLabelText("Annotation arrow label");
    fireEvent.change(input2, { target: { value: "Match rim light" } });
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(store.getState().relationships[0].label).toBe("Match rim light");

    // Re-rendering with updated store relationship updates the accessible name.
    rerender(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasEdgesLayer
            slot={makeSlot([n1, n2])}
            relationships={store.getState().relationships}
            selectedEdgeIds={["rel-a11y"]}
            laterResults={new Set()}
            onSelectEdge={onSelectEdge}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    const labeledButton = screen.getByRole("button", {
      name: /Annotation arrow 3: Match rim light/
    });
    expect(labeledButton).toHaveAttribute("aria-pressed", "true");
  });

  it("ASTRA-31: renders derived_from relationships using shared laterResults visibility", () => {
    const src = makeNote("src", 40, 100);
    const res1 = makeNote("res-1", 340, 60);
    const res2 = makeNote("res-2", 340, 220);
    const relationships: CanvasRelationship[] = [
      {
        id: "der-1",
        source: "src",
        target: "res-1",
        type: "derived_from",
        label: "Take A"
      },
      {
        id: "der-2",
        source: "src",
        target: "res-2",
        type: "derived_from",
        label: "Take B"
      }
    ];
    const store = createCreativeCanvasStore({
      ...emptyDocument("edge-derived"),
      items: [src, res1, res2],
      relationships
    });
    const laterResults = computeLaterResults(
      [{ slotIds: ["res-1", "res-2"] }],
      new Set(["src", "res-1", "res-2"])
    );

    const { container, rerender } = render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasEdgesLayer
            slot={makeSlot([src, res1, res2], [])}
            relationships={relationships}
            selectedEdgeIds={[]}
            laterResults={laterResults}
            onSelectEdge={jest.fn()}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    expect(container.querySelector('[data-edge-id="der-1"]')).not.toBeNull();
    expect(container.querySelector('[data-edge-id="der-2"]')).toBeNull();
    expect(screen.queryByText("Take A")).toBeNull();

    // Selecting res-2 reveals der-2 and its label.
    rerender(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasEdgesLayer
            slot={makeSlot([src, res1, res2], ["res-2"])}
            relationships={relationships}
            selectedEdgeIds={[]}
            laterResults={laterResults}
            onSelectEdge={jest.fn()}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    expect(container.querySelector('[data-edge-id="der-2"]')).not.toBeNull();
    expect(screen.getByText("Take B")).toBeInTheDocument();
  });
});
