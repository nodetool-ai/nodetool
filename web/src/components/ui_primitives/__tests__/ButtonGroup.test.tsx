import React from "react";
import { render, screen } from "@testing-library/react";
import { ButtonGroup } from "../ButtonGroup";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { Button } from "@mui/material";

describe("ButtonGroup", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>{component}</ThemeProvider>
    );
  };

  it("renders children buttons", () => {
    renderWithTheme(
      <ButtonGroup>
        <Button>Left</Button>
        <Button>Right</Button>
      </ButtonGroup>
    );
    expect(screen.getByText("Left")).toBeInTheDocument();
    expect(screen.getByText("Right")).toBeInTheDocument();
  });

  it("renders in compact mode", () => {
    renderWithTheme(
      <ButtonGroup compact>
        <Button>A</Button>
        <Button>B</Button>
      </ButtonGroup>
    );
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(screen.getByText("B")).toBeInTheDocument();
  });

  it("renders vertical orientation", () => {
    renderWithTheme(
      <ButtonGroup orientation="vertical">
        <Button>Top</Button>
        <Button>Bottom</Button>
      </ButtonGroup>
    );
    const group = screen.getByRole("group");
    expect(group).toBeInTheDocument();
    expect(group).toHaveClass("nt-button-group", "nt-button-group--vertical");
  });

  it("renders full width", () => {
    renderWithTheme(
      <ButtonGroup fullWidth>
        <Button>Full</Button>
      </ButtonGroup>
    );
    const group = screen.getByRole("group");
    expect(group).toBeInTheDocument();
    expect(group).toHaveClass("nt-button-group", "nt-button-group--full-width");
  });
});
