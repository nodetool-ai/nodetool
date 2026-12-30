import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { Dialog } from "../Dialog";

describe("Dialog", () => {
  const mockOnClose = jest.fn();
  const mockOnConfirm = jest.fn();
  const mockOnCancel = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders when open is true", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose} title="Test Dialog">
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("does not render when open is false", () => {
    render(
      <ThemeRoot>
        <Dialog open={false} onClose={mockOnClose} title="Test Dialog">
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders title when provided", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose} title="My Dialog Title">
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(document.querySelector(".nt-dialog__title")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "My Dialog Title" })).toBeInTheDocument();
  });

  it("does not render title when not provided", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose}>
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(document.querySelector(".nt-dialog__title")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("renders content from content prop", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          content={<div>Content from prop</div>}
        />
      </ThemeRoot>
    );

    expect(screen.getByText("Content from prop")).toBeInTheDocument();
  });

  it("renders content from children", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose} title="Test">
          <div>Content from children</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByText("Content from children")).toBeInTheDocument();
  });

  it("prefers content prop over children", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          content={<div>Content prop</div>}
        >
          <div>Children content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByText("Content prop")).toBeInTheDocument();
    expect(screen.queryByText("Children content")).not.toBeInTheDocument();
  });

  it("shows action buttons when onConfirm is provided", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          onConfirm={mockOnConfirm}
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
  });

  it("shows action buttons when showActions is true", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          showActions={true}
          onConfirm={mockOnConfirm}
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument();
  });

  it("does not show action buttons by default", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose} title="Test">
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(
      screen.queryByRole("button", { name: "Confirm" })
    ).not.toBeInTheDocument();
  });

  it("calls onConfirm when confirm button is clicked", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          onConfirm={mockOnConfirm}
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("Confirm"));
    expect(mockOnConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel when cancel button is clicked", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          onConfirm={mockOnConfirm}
          onCancel={mockOnCancel}
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("Cancel"));
    expect(mockOnCancel).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when cancel is clicked and onCancel is not provided", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          onConfirm={mockOnConfirm}
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    fireEvent.click(screen.getByText("Cancel"));
    expect(mockOnClose).toHaveBeenCalledWith({}, "escapeKeyDown");
  });

  it("passes custom confirm and cancel text to action buttons", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          onConfirm={mockOnConfirm}
          confirmText="Save Changes"
          cancelText="Discard"
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(screen.getByText("Save Changes")).toBeInTheDocument();
    expect(screen.getByText("Discard")).toBeInTheDocument();
  });

  it("applies dialog class name", () => {
    render(
      <ThemeRoot>
        <Dialog open={true} onClose={mockOnClose} title="Test">
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(document.querySelector(".nt-dialog")).toHaveClass("dialog");
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          className="custom-class"
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    expect(document.querySelector(".nt-dialog")).toHaveClass(
      "dialog",
      "custom-class"
    );
  });

  it("applies fullWidth and maxWidth sizing classes", () => {
    render(
      <ThemeRoot>
        <Dialog
          open={true}
          onClose={mockOnClose}
          title="Test"
          fullWidth={true}
          maxWidth="md"
        >
          <div>Test content</div>
        </Dialog>
      </ThemeRoot>
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveClass("nt-dialog__popup--full-width");
    expect(dialog).toHaveClass("nt-dialog__popup--max-md");
  });
});
