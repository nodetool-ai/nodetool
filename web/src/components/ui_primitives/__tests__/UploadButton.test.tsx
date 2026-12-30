import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent } from "@testing-library/react";
import { UploadButton } from "../UploadButton";
import { queryInput } from "../../../test-utils/doubles";

describe("UploadButton", () => {
  const mockOnFileSelect = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with default tooltip", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("renders with custom tooltip", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} tooltip="Upload Files" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("has aria-label for accessibility", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} tooltip="Upload Document" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Upload Document");
  });

  it("has aria-label matching tooltip prop", () => {
    const tooltipText = "Select files to upload";
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} tooltip={tooltipText} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", tooltipText);
  });

  it("uses default aria-label when tooltip is not provided", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-label", "Upload");
  });

  it("renders as IconButton when no label is provided", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    expect(button).toBeInTheDocument();
    // Icon button doesn't have text content
    expect(button.textContent).toBe("");
  });

  it("renders as Button with label when label is provided", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} label="Upload Files" />
      </ThemeRoot>
    );
    const button = screen.getByRole("button");
    expect(button).toBeInTheDocument();
    expect(button).toHaveTextContent("Upload Files");
  });

  it("calls onClick handler when clicked", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} />
      </ThemeRoot>
    );

    const button = screen.getByRole("button");
    fireEvent.click(button);

    // Should create file input and click it
    const input = queryInput(document, 'input[type="file"]');
    expect(input).toBeInTheDocument();
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} disabled={true} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("renders with different icon variants", () => {
    const { rerender } = render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} iconVariant="upload" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} iconVariant="file" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();

    rerender(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} iconVariant="cloud" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} className="custom-class" />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveClass("custom-class");
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} nodrag={false} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("sets multiple attribute on file input when multiple is true", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} multiple={true} />
      </ThemeRoot>
    );
    const input = document.querySelector('input[type="file"]');
    expect(input).toHaveAttribute("multiple");
  });

  it("sets accept attribute on file input", () => {
    render(
      <ThemeRoot>
        <UploadButton onFileSelect={mockOnFileSelect} accept="image/*" />
      </ThemeRoot>
    );
    const input = document.querySelector('input[type="file"]');
    expect(input).toHaveAttribute("accept", "image/*");
  });
});
