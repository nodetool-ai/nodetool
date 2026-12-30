import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { DialogActionButtons } from "../DialogActionButtons";

describe("DialogActionButtons", () => {
  const mockOnConfirm = jest.fn();
  const mockOnCancel = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders confirm and cancel buttons with default text", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
        />
      </ThemeRoot>
    );

    expect(screen.getByText("Confirm")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
  });

  it("renders with custom button text", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
          confirmText="Save"
          cancelText="Discard"
        />
      </ThemeRoot>
    );

    expect(screen.getByText("Save")).toBeInTheDocument();
    expect(screen.getByText("Discard")).toBeInTheDocument();
  });

  it("calls onConfirm when confirm button is clicked", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("Confirm"));
    expect(mockOnConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel when cancel button is clicked", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("Cancel"));
    expect(mockOnCancel).toHaveBeenCalledTimes(1);
  });

  it("shows the button spinner beside the confirm label when isLoading is true", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
          isLoading={true}
        />
      </ThemeRoot>
    );

    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect(confirm).toContainElement(screen.getByRole("progressbar"));
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute("aria-busy", "true");
  });

  it("disables buttons when isLoading is true", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
          isLoading={true}
        />
      </ThemeRoot>
    );

    const cancelButton = screen.getByText("Cancel");
    expect(cancelButton.closest("button")).toBeDisabled();
  });

  it("disables confirm button when confirmDisabled is true", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
          confirmDisabled={true}
        />
      </ThemeRoot>
    );

    const confirmButton = screen.getByText("Confirm");
    expect(confirmButton.closest("button")).toBeDisabled();
  });

  it("applies destructive styling when destructive prop is true", () => {
    render(
      <ThemeRoot>
        <DialogActionButtons
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
          destructive={true}
          confirmText="Delete"
        />
      </ThemeRoot>
    );

    const confirmButton = screen.getByText("Delete");
    expect(confirmButton.closest("button")).toHaveClass("button-confirm");
  });
});
