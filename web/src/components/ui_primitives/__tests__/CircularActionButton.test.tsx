import { ThemeRoot } from "@nodetool-ai/ui";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CircularActionButton } from "../CircularActionButton";

const actionButtonsCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/styles/actionButtons.css"),
  "utf8"
);
const uiTokensCss = readFileSync(
  resolve(__dirname, "../../../../../packages/ui/src/tokens.css"),
  "utf8"
);

const cssRuleBody = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

// Mock icons
const MockIcon = () => <span data-testid="mock-icon">Icon</span>;

describe("CircularActionButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with icon by default", () => {
    render(
      <ThemeRoot>
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByTestId("mock-icon")).toBeInTheDocument();
  });

  it("shows loading spinner when isLoading is true", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-icon")).not.toBeInTheDocument();
  });

  it("uses default size of 32px", () => {
    render(
      <ThemeRoot>
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    expect(button).toHaveStyle({ width: "32px" });
    expect(button).toHaveStyle({ height: "32px" });
  });

  it("uses custom size when provided", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          size={48}
        />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    expect(button).toHaveStyle({ width: "48px" });
    expect(button).toHaveStyle({ height: "48px" });
  });

  it("calculates loading size correctly based on button size", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          size={32}
        />
      </ThemeRoot>
    );

    // Loading size should be size - 16 = 16
    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "16px", height: "16px" });
  });

  it("uses custom loading size when provided", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
          loadingSize={24}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("progressbar")).toHaveStyle({ width: "24px", height: "24px" });
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("does not call onClick when disabled", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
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
        <CircularActionButton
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
        <CircularActionButton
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
        <CircularActionButton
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
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          nodrag={false}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("applies disabled class when disabled", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          disabled={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("disabled");
  });

  it("applies disabled class when isLoading", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isLoading={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("disabled");
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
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
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          tooltip="Test tooltip"
        />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Test tooltip");
  });

  it("sets aria-label from ariaLabel prop", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          ariaLabel="Explicit Label"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Explicit Label");
  });

  it("renders without tooltip wrapper when tooltip is not provided", async () => {
    render(
      <ThemeRoot>
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button"));
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    });
  });

  it("applies position styles", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          position="fixed"
          top="20px"
          left="50%"
          transform="translateX(-50%)"
          zIndex={1000}
        />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    expect(button).toHaveStyle({ position: "fixed" });
    expect(button).toHaveStyle({ top: "20px" });
    expect(button).toHaveStyle({ left: "50%" });
    expect(button).toHaveStyle({ transform: "translateX(-50%)" });
    expect(button).toHaveStyle({ zIndex: "1000" });
  });

  it("controls visibility with isVisible prop", () => {
    const { rerender } = render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isVisible={true}
        />
      </ThemeRoot>
    );

    let button = screen.getByRole("button");
    expect(button).toHaveStyle({ opacity: "1" });
    expect(button).toHaveStyle({ pointerEvents: "auto" });

    rerender(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          isVisible={false}
        />
      </ThemeRoot>
    );

    button = screen.getByRole("button");
    expect(button).toHaveStyle({ opacity: "0" });
    expect(button).toHaveStyle({ pointerEvents: "none" });
  });

  it("uses custom opacity when provided", () => {
    render(
      <ThemeRoot>
        <CircularActionButton
          icon={<MockIcon />}
          onClick={mockOnClick}
          opacity={0.7}
        />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    expect(button).toHaveStyle({ opacity: "0.7" });
  });

  it("applies borderRadius of 50% for circular shape", () => {
    render(
      <ThemeRoot>
        <CircularActionButton icon={<MockIcon />} onClick={mockOnClick} />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    expect(button).toHaveClass("nt-circular-action-btn");
    expect(cssRuleBody(actionButtonsCss, ".nt-circular-action-btn")).toContain(
      "border-radius: var(--nt-radius-circle)"
    );
    expect(uiTokensCss).toContain("--nt-radius-circle: 50%;");
  });
});
