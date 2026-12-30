import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { ExpandCollapseButton } from "../ExpandCollapseButton";

describe("ExpandCollapseButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with expand-more icon by default", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={false}
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("ExpandMoreIcon")).toBeInTheDocument();
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={false}
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("applies expanded class when expanded is true", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={true}
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("expanded");
  });

  it("renders chevron-right icon when collapsed and iconVariant is chevron", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={false}
          iconVariant="chevron"
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("ChevronRightIcon")).toBeInTheDocument();
  });

  it("renders expand-more icon when expanded and iconVariant is chevron", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={true}
          iconVariant="chevron"
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("ExpandMoreIcon")).toBeInTheDocument();
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={false}
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <ExpandCollapseButton
          expanded={false}
          onClick={mockOnClick}
          disabled={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });
});
