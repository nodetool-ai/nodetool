import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToolbarIconButton } from "../ToolbarIconButton";

import { SaveIcon } from "@nodetool-ai/ui/icons";

describe("ToolbarIconButton", () => {
  const mockOnClick = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders with icon and tooltip", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByTestId("SaveIcon")).toBeInTheDocument();
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("calls onClick when clicked", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    fireEvent.click(screen.getByRole("button"));
    expect(mockOnClick).toHaveBeenCalledTimes(1);
  });

  it("applies nodrag class by default", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
          nodrag={false}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).not.toHaveClass("nodrag");
  });

  it("applies active class when active is true", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
          active={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("active");
  });

  it("reports an on/off toggle with aria-pressed", () => {
    const { rerender } = render(
      <ThemeRoot>
        <ToolbarIconButton icon={<SaveIcon />} tooltip="Wrap" active={false} />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "false");

    rerender(
      <ThemeRoot>
        <ToolbarIconButton icon={<SaveIcon />} tooltip="Wrap" active />
      </ThemeRoot>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");
  });

  it("leaves aria-pressed off a plain command or a button that opens something", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton icon={<SaveIcon />} tooltip="Save" />
        <ToolbarIconButton icon={<SaveIcon />} tooltip="More" active aria-expanded />
      </ThemeRoot>
    );
    for (const button of screen.getAllByRole("button")) {
      expect(button).not.toHaveAttribute("aria-pressed");
    }
  });

  it("is disabled when disabled prop is true", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
          disabled={true}
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toBeDisabled();
  });

  it("applies custom className", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          onClick={mockOnClick}
          className="custom-class"
        />
      </ThemeRoot>
    );

    expect(screen.getByRole("button")).toHaveClass("custom-class");
  });

  it("keeps its name when a shortcut tooltip opens", async () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          shortcut={["Ctrl", "S"]}
          delay={0}
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button"));
    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });
  it("shows its tooltip on hover while disabled", async () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton icon={<SaveIcon />} tooltip="Save" delay={0} disabled />
      </ThemeRoot>
    );

    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toBeDisabled();
    fireEvent.mouseOver(button.parentElement as HTMLElement);
    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent("Save"));
  });

  it("shows disabledReason instead of the tooltip while disabled", async () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          delay={0}
          disabled
          disabledReason="No unsaved changes"
        />
      </ThemeRoot>
    );

    const button = screen.getByRole("button", { name: "Save" });
    fireEvent.mouseOver(button.parentElement as HTMLElement);
    await waitFor(() =>
      expect(screen.getByRole("tooltip")).toHaveTextContent("No unsaved changes")
    );
  });

  it("ignores disabledReason while enabled", async () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          delay={0}
          disabledReason="No unsaved changes"
        />
      </ThemeRoot>
    );

    fireEvent.mouseOver(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("tooltip")).toHaveTextContent("Save"));
  });
  it("shows the button spinner in place of the icon while loading", () => {
    render(
      <ThemeRoot>
        <ToolbarIconButton
          icon={<SaveIcon />}
          tooltip="Save"
          loading
          onClick={mockOnClick}
        />
      </ThemeRoot>
    );

    const button = screen.getByRole("button", { name: "Save" });
    expect(screen.queryByTestId("SaveIcon")).not.toBeInTheDocument();
    expect(button).toContainElement(screen.getByRole("progressbar"));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });
});
