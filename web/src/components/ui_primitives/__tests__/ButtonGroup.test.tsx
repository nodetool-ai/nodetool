import React from "react";
import { render, screen } from "@testing-library/react";
import { ButtonGroup } from "../ButtonGroup";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { EditorButton } from "../index";

describe("ButtonGroup", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  it("renders children buttons", () => {
    renderWithTheme(
      <ButtonGroup>
        <EditorButton>Left</EditorButton>
        <EditorButton>Right</EditorButton>
      </ButtonGroup>
    );
    expect(screen.getByText("Left")).toBeInTheDocument();
    expect(screen.getByText("Right")).toBeInTheDocument();
  });

  it("renders in compact mode", () => {
    renderWithTheme(
      <ButtonGroup compact>
        <EditorButton>A</EditorButton>
        <EditorButton>B</EditorButton>
      </ButtonGroup>
    );
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(screen.getByText("B")).toBeInTheDocument();
  });

  it("renders vertical orientation", () => {
    renderWithTheme(
      <ButtonGroup orientation="vertical">
        <EditorButton>Top</EditorButton>
        <EditorButton>Bottom</EditorButton>
      </ButtonGroup>
    );
    const group = screen.getByRole("group");
    expect(group).toBeInTheDocument();
    expect(group).toHaveClass("nt-button-group", "nt-button-group--vertical");
  });

  it("renders full width", () => {
    renderWithTheme(
      <ButtonGroup fullWidth>
        <EditorButton>Full</EditorButton>
      </ButtonGroup>
    );
    const group = screen.getByRole("group");
    expect(group).toBeInTheDocument();
    expect(group).toHaveClass("nt-button-group", "nt-button-group--full-width");
  });
});
