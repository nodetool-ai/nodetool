import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { NavButton } from "../NavButton";

// Mock icon
const MockIcon = () => <span data-testid="mock-icon" />;

describe("NavButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const defaultProps = {
    icon: <MockIcon />,
    onClick: mockOnClick
  };

  it("renders with icon only", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("renders with label", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} label="Back to Dashboard" />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    expect(button).toBeInTheDocument();
    expect(button).toHaveTextContent("Back to Dashboard");
  });

  it("renders as IconButton when no label is provided", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    expect(button).toBeInTheDocument();
    expect(screen.getByTestId("mock-icon")).toBeInTheDocument();
  });

  it("has aria-label for accessibility when rendered as IconButton (no label)", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltip="Go Back" />
      </ThemeRoot>
    );
    // When rendered as IconButton (no label), aria-label is present
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Go Back");
  });

  it("has aria-label matching tooltip prop for IconButton variant", () => {
    const tooltipText = "Navigate to Home";
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltip={tooltipText} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", tooltipText);
  });

  it("uses label as visible text for Button variant (no aria-label needed)", () => {
    const labelText = "Go to Dashboard";
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} label={labelText} />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    // Button with visible text doesn't need aria-label
    // The visible text serves as the accessible name
    expect(button).toHaveTextContent(labelText);
    expect(button.getAttribute("aria-label")).toBeNull();
  });

  it("uses tooltip as aria-label for IconButton variant (when no label provided)", () => {
    const tooltipText = "Navigate Home";
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltip={tooltipText} />
      </ThemeRoot>
    );
    // Only IconButton variant gets aria-label
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", tooltipText);
  });

  it("calls onClick handler when clicked", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    fireEvent.click(button);

    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} disabled={true} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("does not call onClick when disabled", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} disabled={true} />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    fireEvent.click(button);

    expect(mockOnClick).not.toHaveBeenCalled();
  });

  it("renders with active state", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} active={true} />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    expect(button).toHaveClass("active");
  });

  it("renders with different nav sizes", () => {
    const { rerender } = render(
      <ThemeRoot>
        <NavButton {...defaultProps} navSize="small" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <NavButton {...defaultProps} navSize="medium" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <NavButton {...defaultProps} navSize="large" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} className="custom-class" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveClass("custom-class");
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} nodrag={false} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("renders with custom color prop", () => {
    render(
      <ThemeRoot>
        <NavButton {...defaultProps} color="primary" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("renders with different tooltip placements", () => {
    const { rerender } = render(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltipPlacement="top" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltipPlacement="bottom" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltipPlacement="left" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <NavButton {...defaultProps} tooltipPlacement="right" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });
});
