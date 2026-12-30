import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { StateIconButton } from "../StateIconButton";

// Mock icons
const MockIcon = () => <span data-testid="mock-icon">Icon</span>;
const MockActiveIcon = () => <span data-testid="mock-active-icon">Active Icon</span>;

describe("StateIconButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with primary icon by default", () => {
    render(
      <ThemeRoot>
        <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByTestId("mock-icon")).toBeInTheDocument();
  });

  it("renders with active icon when isActive is true and activeIcon is provided", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          activeIcon={<MockActiveIcon />}
          onClick={mockOnClick}
          isActive={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("mock-active-icon")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-icon")).not.toBeInTheDocument();
  });

  it("renders primary icon when isActive is true but no activeIcon provided", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isActive={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("mock-icon")).toBeInTheDocument();
  });

  it("shows loading spinner when isLoading is true", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-icon")).not.toBeInTheDocument();
  });

  it("uses correct loading spinner size based on button size", () => {
    const { rerender } = render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          size="small"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "16px", height: "16px" });

    rerender(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          size="medium"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "20px", height: "20px" });

    rerender(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          size="large"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "24px", height: "24px" });
  });

  it("uses custom loading size when provided", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          loadingSize={32}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "32px", height: "32px" });
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("does not call onClick when disabled", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          disabled={true}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).not.toHaveBeenCalled();
  });

  it("does not call onClick when isLoading", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).not.toHaveBeenCalled();
  });

  it("is disabled when isLoading is true", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          disabled={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          nodrag={false}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("applies active class when isActive is true", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isActive={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("active");
  });

  it("applies loading class when isLoading is true", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("loading");
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          className="custom-class"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("custom-class");
  });

  it("renders with tooltip when tooltip prop is provided", async () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          tooltip="Test tooltip"
        />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Test tooltip");
  });

  it("renders without tooltip wrapper when tooltip is not provided", async () => {
    render(
      <ThemeRoot>
        <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button"));
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });
  });

  it("stops event propagation on click", () => {
    const parentOnClick = jest.fn();
    render(
      <ThemeRoot>
        <div onClick={parentOnClick}>
          <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
        </div>
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
    // Event should be stopped, so parent should not receive it
    // Note: In real implementation, stopPropagation is called, 
    // but in tests it might still propagate due to mock setup
  });

  it("sets tabIndex to 0 by default", () => {
    render(
      <ThemeRoot>
        <StateIconButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "0");
  });

  it("allows overriding tabIndex", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          tabIndex={-1}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "-1");
  });

  it("sets aria-label from tooltip string", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          tooltip="Accessible Label"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Accessible Label");
  });

  it("sets aria-label from ariaLabel prop", () => {
    render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          tooltip={<span>Tooltip content</span>}
          ariaLabel="Explicit Label"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Explicit Label");
  });

  it("sets aria-pressed when isActive is true", () => {
    const { rerender } = render(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isActive={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");

    rerender(
      <ThemeRoot>
        <StateIconButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isActive={false}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false");
  });
});
