import { render, screen } from "@testing-library/react";
import { mockCoarsePointer } from "../../../test-utils/matchMedia";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";

import mockTheme from "../../../__mocks__/themeMock";
import { NodePickerDialog } from "../NodePickerDialog";

const renderDialog = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <NodePickerDialog open onSelect={jest.fn()} onClose={jest.fn()} />
    </ThemeProvider>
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
