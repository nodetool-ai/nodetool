import React from "react";
import { render, screen } from "@testing-library/react";
import { FlexColumn } from "../FlexColumn";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import { firstElement } from "../../../test-utils/doubles";

describe("FlexColumn", () => {
  const renderWithTheme = (component: React.ReactElement) => {
    return render(
      <ThemeProvider theme={mockTheme}>
        {component}
      </ThemeProvider>
    );
  };

  it("renders children correctly", () => {
    renderWithTheme(
      <FlexColumn>
        <div>Child 1</div>
        <div>Child 2</div>
      </FlexColumn>
    );
    
    expect(screen.getByText("Child 1")).toBeInTheDocument();
    expect(screen.getByText("Child 2")).toBeInTheDocument();
  });

  it("applies gap spacing", () => {
    const { container } = renderWithTheme(
      <FlexColumn gap={2}>
        <div>Child</div>
      </FlexColumn>
    );
    
    const flexColumn = firstElement(container);
    expect(flexColumn).toHaveClass("nt-flex-column", "nt-gap-md");
  });

  it("applies full width when specified", () => {
    const { container } = renderWithTheme(
      <FlexColumn fullWidth>
        <div>Child</div>
      </FlexColumn>
    );
    
    const flexColumn = firstElement(container);
    expect(flexColumn).toHaveClass("nt-flex-column", "nt-full-width");
  });

  it("applies custom alignment", () => {
    const { container } = renderWithTheme(
      <FlexColumn align="center" justify="space-between">
        <div>Child</div>
      </FlexColumn>
    );
    
    const flexColumn = firstElement(container);
    expect(flexColumn).toHaveClass("nt-align-center", "nt-justify-between");
  });

  it("applies custom sx props", () => {
    const { container } = renderWithTheme(
      <FlexColumn sx={{ backgroundColor: "red" }}>
        <div>Child</div>
      </FlexColumn>
    );

    const flexColumn = firstElement(container);
    expect(flexColumn).toBeInTheDocument();
    expect(flexColumn).toHaveClass("nt-flex-column");
    expect(flexColumn.className).toMatch(/\bnt-sx-/);
    expect(flexColumn).toHaveStyle({ backgroundColor: "rgb(255, 0, 0)" });
  });

  it("enables wrapping when specified", () => {
    const { container } = renderWithTheme(
      <FlexColumn wrap>
        <div>Child</div>
      </FlexColumn>
    );
    
    const flexColumn = firstElement(container);
    expect(flexColumn).toHaveClass("nt-flex-wrap");
  });
});
