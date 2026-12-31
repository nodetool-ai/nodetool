import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import { mockCoarsePointer } from "../../../test-utils/matchMedia";
import "@testing-library/jest-dom";

import { NodePickerDialog } from "../NodePickerDialog";

const renderDialog = () =>
  render(
    <ThemeRoot>
      <NodePickerDialog open onSelect={jest.fn()} onClose={jest.fn()} />
    </ThemeRoot>
  );

describe("NodePickerDialog search focus", () => {
  const original = window.matchMedia;

  afterEach(() => {
    window.matchMedia = original;
  });

  it("focuses the search field on a fine pointer", () => {
    mockCoarsePointer(false);
    renderDialog();
    expect(screen.getByPlaceholderText("Search nodes")).toHaveFocus();
  });

  it("leaves the search field unfocused on a coarse pointer", () => {
    mockCoarsePointer(true);
    renderDialog();
    expect(screen.getByPlaceholderText("Search nodes")).not.toHaveFocus();
  });
});
