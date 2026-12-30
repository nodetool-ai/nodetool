import { ThemeRoot } from "@nodetool-ai/ui";
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { ListGroup, ListItemRow } from "../ListGroup";

const renderRow = (props: React.ComponentProps<typeof ListItemRow>) =>
  render(
    <ThemeRoot>
      <ListGroup>
        <ListItemRow {...props} />
      </ListGroup>
    </ThemeRoot>
  );

describe("ListItemRow", () => {
  it("disables the button of a clickable row", () => {
    renderRow({ primary: "Paste", onClick: jest.fn(), disabled: true });
    const button = screen.getByRole("button", { name: "Paste" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("tabindex", "-1");
  });

  it("applies buttonClassName to the clickable row button", () => {
    renderRow({ primary: "Fit", onClick: jest.fn(), buttonClassName: "custom-row-btn" });
    expect(screen.getByRole("button", { name: "Fit" })).toHaveClass("custom-row-btn");
  });
});
