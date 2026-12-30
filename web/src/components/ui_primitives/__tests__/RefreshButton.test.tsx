import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { RefreshButton } from "../RefreshButton";

describe("RefreshButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with refresh icon by default", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByTestId("RefreshIcon")).toBeInTheDocument();
  });

  it("renders with restart icon when iconVariant is reset", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} iconVariant="reset" />
      </ThemeRoot>
    );

    expect(screen.getByTestId("RestartAltIcon")).toBeInTheDocument();
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("shows loading spinner when isLoading is true", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} isLoading={true} />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByTestId("RefreshIcon")).not.toBeInTheDocument();
  });

  it("is disabled when isLoading is true", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} isLoading={true} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} disabled={true} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("applies loading class when isLoading is true", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} isLoading={true} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("loading");
  });

  it("is keyboard accessible (tabIndex=0) by default", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "0");
  });

  it("accepts custom tabIndex", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} tabIndex={-1} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "-1");
  });

  it("has accessible label from tooltip", () => {
    render(
      <ThemeRoot>
        <RefreshButton onClick={mockOnClick} tooltip="Refresh Data" />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Refresh Data");
  });
});
