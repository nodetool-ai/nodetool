import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import { ActionButtonGroup } from "../ActionButtonGroup";

describe("ActionButtonGroup", () => {
  it("renders children", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup>
          <button>Button 1</button>
          <button>Button 2</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    expect(screen.getByText("Button 1")).toBeInTheDocument();
    expect(screen.getByText("Button 2")).toBeInTheDocument();
    // Verify it's wrapped in a div with action-button-group class
    const group = container.querySelector('.action-button-group');
    expect(group).toBeInTheDocument();
  });

  it("filters out falsy children", () => {
    const showSecondButton = false;
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup>
          <button>Button 1</button>
          {showSecondButton && <button>Button 2</button>}
          {null}
          {undefined}
          <button>Button 3</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    expect(screen.getByText("Button 1")).toBeInTheDocument();
    expect(screen.queryByText("Button 2")).not.toBeInTheDocument();
    expect(screen.getByText("Button 3")).toBeInTheDocument();
    
    const group = container.querySelector('.action-button-group');
    expect(group?.children).toHaveLength(2); // Only 2 actual buttons
  });

  it("applies nodrag class by default", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup>
          <button>Button</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    expect(group).toHaveClass("nodrag");
  });

  it("does not apply nodrag class when nodrag is false", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup nodrag={false}>
          <button>Button</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    expect(group).not.toHaveClass("nodrag");
  });

  it("applies custom className", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup className="custom-class">
          <button>Button</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    expect(group).toHaveClass("custom-class");
  });

  it("renders without dividers by default", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup>
          <button>Button 1</button>
          <button>Button 2</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    // Should only have 2 children (the buttons)
    expect(group?.children).toHaveLength(2);
  });

  it("renders with dividers when divider is true", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup divider={true}>
          <button>Button 1</button>
          <button>Button 2</button>
          <button>Button 3</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    // Should have 5 children (3 buttons + 2 dividers)
    expect(group?.children).toHaveLength(5);
  });

  it("does not add dividers when there is only one child", () => {
    const { container } = render(
      <ThemeRoot>
        <ActionButtonGroup divider={true}>
          <button>Button 1</button>
        </ActionButtonGroup>
      </ThemeRoot>
    );

    const group = container.querySelector('.action-button-group');
    // Should only have 1 child (the button)
    expect(group?.children).toHaveLength(1);
  });
});
