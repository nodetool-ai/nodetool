import { ThemeRoot } from "@nodetool-ai/ui";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CloseButton } from "../CloseButton";
import { TOOLTIP_ENTER_DELAY } from "../../../config/constants";

describe("CloseButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with close icon by default", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByTestId("CloseOutlinedIcon")).toBeInTheDocument();
  });

  it("renders with clear icon when iconVariant is 'clear'", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} iconVariant="clear" />
      </ThemeRoot>
    );

    expect(screen.getByTestId("ClearIcon")).toBeInTheDocument();
    expect(screen.queryByTestId("CloseOutlinedIcon")).not.toBeInTheDocument();
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("stops event propagation on click", () => {
    const parentOnClick = jest.fn();
    render(
      <ThemeRoot>
        <div onClick={parentOnClick}>
          <CloseButton onClick={mockOnClick} />
        </div>
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
    expect(parentOnClick).not.toHaveBeenCalled();
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} disabled={true} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("does not call onClick when disabled", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} disabled={true} />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).not.toHaveBeenCalled();
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("applies close-button class", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("close-button");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} nodrag={false} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} className="custom-class" />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("custom-class");
  });

  it("has accessible label from tooltip (aria-label)", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} tooltip="Close Dialog" />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Close Dialog");
  });

  it("uses default tooltip when not provided", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Close");
  });

  it("has keyboard accessibility (tabIndex=0) by default", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "0");
  });

  it("accepts custom tabIndex", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} tabIndex={-1} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveAttribute("tabIndex", "-1");
  });

  it("renders with small buttonSize by default", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass(
      "nt-action-icon-btn",
      "nt-action-icon-btn--size-small"
    );
  });

  it("renders with medium buttonSize", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} buttonSize="medium" />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass(
      "nt-action-icon-btn",
      "nt-action-icon-btn--size-medium"
    );
  });

  it("renders with large buttonSize", () => {
    render(
      <ThemeRoot>
        <CloseButton onClick={mockOnClick} buttonSize="large" />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass(
      "nt-action-icon-btn",
      "nt-action-icon-btn--size-large"
    );
  });

  describe("tooltips", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      cleanup();
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    });

    it("shows the default tooltip on hover", async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(
        <ThemeRoot>
          <CloseButton onClick={mockOnClick} />
        </ThemeRoot>
      );

      await user.hover(screen.getByRole("button"));
      await act(async () => {
        jest.advanceTimersByTime(TOOLTIP_ENTER_DELAY);
      });
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip).toBeVisible();
      expect(tooltip).toHaveTextContent(/^Close$/);
    });

    it("renders custom tooltip text", async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(
        <ThemeRoot>
          <CloseButton onClick={mockOnClick} tooltip="Cancel" />
        </ThemeRoot>
      );

      await user.hover(screen.getByRole("button"));
      await act(async () => {
        jest.advanceTimersByTime(TOOLTIP_ENTER_DELAY);
      });
      const tooltip = screen.getByRole("tooltip");
      expect(tooltip).toBeVisible();
      expect(tooltip).toHaveTextContent(/^Cancel$/);
    });
  });
});
